import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { digestSnapshot, previewText } from '../dist/agents/sessionDigest.js';
import { AgentGateway } from '../dist/agents/agentGateway.js';
import { SessionSurvey } from '../dist/attention/sessionSurvey.js';
import { createRelayServer } from '../dist/server/createRelayServer.js';

const now = Date.UTC(2026, 11, 21, 12), hour = 3600_000;
const session = (id, state, age = 0) => ({ id, title: id, directory: '/synthetic/project', state, updatedAt: new Date(now - age).toISOString() });
const deferred = () => Promise.withResolvers();
function fixture(t, sources, codex = {}) {
  let clock = now;
  const gateway = new AgentGateway(Object.entries(sources).map(([id, source]) => ({
    snapshot: () => ({ id, state: 'connected', ...source.status }),
    sessionApi: source.list && { listSessions: async (...args) => ({ sessions: await source.list(...args) }) },
    stop: async () => {},
  })));
  const store = { listThreads: async () => [], withThreadDigests: async rows => rows, ...codex };
  const survey = new SessionSurvey(gateway, store, () => clock, 30);
  t.after(() => survey.stop());
  return { survey, gateway, setAge: age => { clock = now + age; } };
}

test('preview removes code fences, unfinished fences, Markdown and redundant whitespace', () => {
  assert.equal(previewText('# **Title**\n- `inline()`\n1. [read me](https://example.invalid/a(b))\n\n```js\nprivate\n```\n  Next\tline'), 'Title inline() read me Next line');
  assert.equal(previewText('Before```unfinished\nprivate'), 'Before');
  assert.equal(previewText('```js\nprivate\n``` \n'), undefined);
  assert.equal(previewText('  '), undefined);
});

test('preview redacts paths, email and test credentials before applying an 80 code-point limit', () => {
  const secret = `sk-${'x'.repeat(24)}`;
  assert.equal(previewText(`Open /home/example-person/private/file and a@example.invalid with ${secret}`), 'Open <路径> and <邮箱> with <密钥>');
  assert.equal(previewText(`检查 /tmp/synthetic.txt 和 C:\\Users\\example-person\\private`), '检查 <路径> 和 <路径>');
  const eighty = '中😀'.repeat(40);
  assert.equal(previewText(eighty), eighty);
  assert.equal(previewText(`${eighty}多`), `${'中😀'.repeat(39)}中…`);
  assert.equal(previewText(`${'中'.repeat(74)} ${secret}`), `${'中'.repeat(74)} <密钥>`);
});

test('snapshot digest prioritizes pending input, running evidence and failure before assistant text', () => {
  const messages = [
    { role: 'assistant', kind: 'agent_message', phase: 'final_answer', text: '**Final answer**' },
    { role: 'assistant', kind: 'agent_message', phase: 'commentary', text: 'Later progress' },
    { role: 'assistant', kind: 'function_call', text: 'tool input' },
  ];
  const base = { agentId: 'claude', session: session('one'), status: 'idle', permissions: [], questions: [], messages };
  assert.deepEqual(digestSnapshot(base), { state: 'idle', preview: 'Final answer' });
  assert.deepEqual(digestSnapshot({ ...base, messages: messages.slice(1) }), { state: 'idle', preview: 'Later progress' });
  const failed = { ...base, lastTurn: { status: 'failed', reason: { message: 'Synthetic error' } } };
  assert.deepEqual(digestSnapshot(failed), { state: 'failed', preview: 'Synthetic error' });
  assert.deepEqual(digestSnapshot({ ...failed, activeTurnId: 'turn' }), { state: 'running', preview: 'Later progress' });
  const asked = { role: 'user', kind: 'user_message', text: 'Next task' };
  assert.deepEqual(digestSnapshot({ ...base, status: 'running', messages: [...messages, asked] }), { state: 'running', preview: undefined });
  assert.deepEqual(digestSnapshot({ ...failed, status: 'running', questions: [{ status: 'pending', questions: [{ question: '**Which file?**' }] }] }),
    { state: 'waiting', preview: 'Which file?' });
  assert.deepEqual(digestSnapshot({ ...base, permissions: [{ status: 'pending', resources: [], detail: '{"command":"echo sample"}' }] }),
    { state: 'waiting', preview: 'echo sample' });
  assert.deepEqual(digestSnapshot({ ...base, permissions: [{ status: 'pending', resources: [], detail: '{"command":"rm *.log && echo *a* / b"}' }] }),
    { state: 'waiting', preview: 'rm *.log && echo *a* / b' });
});

test('survey serves stale pages immediately, shares refreshes, and uses the longer CC Desk TTL', async t => {
  let claude = 0, ccdesk = 0;
  const refresh = deferred();
  const f = fixture(t, {
    claude: { list: () => ++claude === 1 ? [session('old', 'running')] : refresh.promise },
    ccdesk: { list: () => { ccdesk++; return [session('cc', 'waiting')]; } },
  });
  const ids = async () => (await f.survey.list()).map(row => row.sessionId);
  assert.deepEqual(await ids(), ['cc', 'old']);
  f.setAge(10_000);
  assert.deepEqual(await Promise.all([ids(), ids(), ids()]), Array.from({ length: 3 }, () => ['cc', 'old']));
  assert.deepEqual([claude, ccdesk], [2, 1]);
  refresh.resolve([session('new', 'waiting')]); await tick();
  assert.deepEqual(await ids(), ['cc', 'new']);
  f.setAge(20_000); await ids();
  assert.deepEqual([claude, ccdesk], [3, 2]);
});

test('survey waits only for cold sources, retains failed pages for 60 seconds, and stops all refreshes on close', async t => {
  const slow = deferred();
  let calls = 0, slowCalls = 0;
  const f = fixture(t, {
    deepseek: { async list(search, cursor, range) {
      assert.deepEqual([search, cursor, range], [undefined, undefined, 'recent']);
      if (++calls > 1) throw new Error('synthetic unavailable');
      return [session('active', 'running')];
    } },
    opencode: { list: () => { slowCalls++; return slow.promise; } },
    disabled: { status: { enabled: false }, list: () => assert.fail('disabled') },
    disconnected: { status: { state: 'failed' }, list: () => assert.fail('disconnected') },
    noApi: {},
  });
  const ids = async () => (await f.survey.list()).map(row => row.sessionId);
  assert.deepEqual(await Promise.all([ids(), ids()]), [['active'], ['active']]);
  assert.equal(slowCalls, 1);
  f.setAge(59_999); assert.deepEqual(await ids(), ['active']);
  assert.equal(calls, 2);
  f.setAge(60_000); assert.deepEqual(await ids(), []);
  assert.equal(calls, 3);
  f.survey.stop(); slow.reject(new Error('synthetic late failure')); await tick();
  assert.deepEqual(await ids(), []);
  assert.deepEqual([calls, slowCalls], [3, 1]);
});

test('survey filters unknown state, uses an inclusive 12-hour boundary, and sorts capped groups together', async t => {
  const rows = [session('inclusive', 'idle', 12 * hour), session('old', 'failed', 12 * hour + 1), session('unknown')];
  const source = { list: () => rows };
  const { survey } = fixture(t, { claude: source }, {
    listThreads: async () => [{ id: 'thread', threadName: 'Synthetic thread', cwd: null, state: 'waiting', updatedAt: new Date(now - hour).toISOString() }],
  });
  let result = await survey.list();
  assert.deepEqual(result.map(row => row.key), ['desktop:thread', 'agent:claude:inclusive']);
  assert.equal(result[0].agentId, 'codex');
  const many = [...Array.from({ length: 15 }, (_, i) => session(`active-${i}`, i % 2 ? 'running' : 'waiting', hour + i)),
    ...Array.from({ length: 10 }, (_, i) => session(`done-${i}`, i % 2 ? 'idle' : 'failed', i * 3 * 60_000))];
  const capped = fixture(t, { claude: { list: () => many } });
  result = await capped.survey.list();
  assert.equal(result.length, 20);
  assert.deepEqual(result.map(row => row.sessionId), [...many.slice(15, 23), ...many.slice(0, 12)].map(row => row.id));
  const oldActive = fixture(t, { claude: { list: () => [session('old-active', 'running', 24 * hour)] } });
  assert.equal((await oldActive.survey.list())[0].sessionId, 'old-active');
});

test('home survey HTTP is authenticated and leaves notification items empty for desktop-started work', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mobicodex-survey-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = '11111111-1111-4111-8111-111111111111';
  await fs.mkdir(path.join(root, 'sessions'));
  const rollout = [
    { type: 'session_meta', payload: { id, cwd: '/synthetic/project', source: 'vscode' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'synthetic-turn' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Synthetic desktop output' } },
  ];
  await fs.writeFile(path.join(root, 'sessions', `rollout-${id}.jsonl`), rollout.map(row => JSON.stringify(row)).join('\n') + '\n');
  const { gateway } = fixture(t, { claude: { list: () => [session('computer-work', 'running')] } });
  const app = await createRelayServer({ logger: false, config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'synthetic-survey', codexHome: root, defaultCwd: root },
    services: { agentGateway: gateway, desktopControl: { stop: async () => {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} } } });
  t.after(() => app.close());
  const url = '/api/attention/sessions', headers = { authorization: 'Bearer synthetic-survey' };
  assert.equal((await app.inject({ url })).statusCode, 401);
  const response = await app.inject({ url, headers });
  assert.equal(response.statusCode, 200);
  const sessions = new Map(response.json().sessions.map(row => [row.key, row]));
  assert.equal(sessions.size, 2);
  assert.equal(sessions.get('agent:claude:computer-work').state, 'running');
  assert.deepEqual(sessions.get(`desktop:${id}`), { key: `desktop:${id}`, agentId: 'codex', sessionId: id, title: 'Untitled',
    directory: '/synthetic/project', state: 'running', preview: 'Synthetic desktop output', updatedAt: sessions.get(`desktop:${id}`).updatedAt });
  assert.deepEqual((await app.inject({ url: '/api/attention', headers })).json(), { items: [] });
});
