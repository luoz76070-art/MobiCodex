import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseManagedConfig } from '../dist/gateway/config.js';
import { createRelayServer } from '../dist/server/createRelayServer.js';
import { discussionSession } from '../dist/workItems/discussion.js';
import { WorkItemStore } from '../dist/workItems/store.js';

const mutation = expectedRevision => ({ mutationId: randomUUID(), expectedRevision });
async function fixture(t, { enabled = true, directory = 'discuss' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'discussion-')), dir = path.join(root, directory), watched = [];
  const app = await createRelayServer({ logger: false, config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'admin-fixture', codexHome: path.join(root, 'empty'), defaultCwd: root, ...(enabled ? { discussDir: dir } : {}) },
    services: { store: { close() {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} },
      desktopControl: { stop: async () => {}, messageQueue: { stop: async () => {}, revoke: async () => {} } },
      agentGateway: { stop: async () => {}, sessions: agentId => ({ watchSession: async sessionId => { watched.push(`${agentId}/${sessionId}`); return () => {}; } }) } } });
  t.after(async () => { app.server.closeAllConnections(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });
  const request = (method, url, payload, token = 'admin-fixture') => app.inject({ method, url, ...(payload !== undefined ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });
  const { code } = (await request('POST', '/api/pairing')).json();
  const device = (await app.inject({ method: 'POST', url: '/api/pairing/consume', payload: { code, name: 'fixture' } })).json();
  const uid = randomUUID();
  await request('POST', '/api/work-items', { uid, ...mutation(0), kind: 'task', title: '测试事项', detail: '分享内容', assets: [], codeRefs: [] }, device.token);
  const read = async () => (await request('GET', `/api/work-items/${uid}`, undefined, device.token)).json();
  const act = (route, body, token = device.token) => request('POST', `/api/work-items/${uid}/${route}`, body, token);
  const requests = async () => (await fs.readdir(dir).catch(() => [])).sort();
  return { root, dir, app, request, uid, read, act, requests, watched, device };
}

test('discussion: a computer without the setting offers nothing and refuses the request', async t => {
  const { read, act } = await fixture(t, { enabled: false });
  assert.equal('discuss' in await read(), false);
  const refused = await act('discuss', mutation(1));
  assert.equal(refused.statusCode, 404); assert.deepEqual(refused.json(), { error: 'work_item_discuss_unavailable' });
  assert.equal((await read()).item.state, 'todo');
});

test('discussion: asking moves the card and leaves one private request; the session reference opens it and is watched once', async t => {
  const { dir, uid, read, act, request, requests, watched } = await fixture(t);
  assert.deepEqual((await read()).discuss, { session: null });
  const body = mutation(1), asked = await act('discuss', body);
  assert.equal(asked.statusCode, 200); assert.equal(asked.json().item.state, 'in_progress'); assert.equal(asked.json().item.everDispatched, true); assert.deepEqual(asked.json().discuss, { session: null });
  assert.equal(asked.json().item.lastTransition.reason, '聊聊'); assert.equal(asked.json().item.lastTransition.actor, 'user');
  assert.deepEqual(await requests(), [`${uid}.json`]);
  const file = path.join(dir, `${uid}.json`), entry = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(entry).sort(), ['createdAt', 'schemaVersion', 'uid']); assert.equal(entry.uid, uid);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600); assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
  // The same tap retried after a lost answer changes nothing, but puts a missing request back.
  await fs.rm(file);
  assert.equal((await act('discuss', body)).json().item.revision, 2); assert.deepEqual(await requests(), [`${uid}.json`]);
  const session = randomUUID();
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(2), detail: '还没开好' });
  assert.deepEqual(watched, []);
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(3), codeRefs: ['src/a.ts', `session:ccdesk/${session}`] });
  assert.deepEqual((await read()).discuss, { session: { agentId: 'ccdesk', sessionId: session } });
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(4), detail: '结论：好' });
  assert.deepEqual(watched, [`ccdesk/${session}`]);
  // Asking again is how a lost session is replaced: the old reference goes, everything else stays.
  const again = (await act('discuss', mutation(5))).json();
  assert.deepEqual(again.item.codeRefs, ['src/a.ts']); assert.deepEqual(again.discuss, { session: null }); assert.equal(again.item.detail, '结论：好');
  const next = randomUUID();
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(6), codeRefs: [`session:ccdesk/${next}`] });
  assert.deepEqual(watched, [`ccdesk/${session}`, `ccdesk/${next}`]);
});

test('discussion: any settled card can be talked over with a fresh attempt; a card an agent works on cannot', async t => {
  const { root, uid, read, act } = await fixture(t);
  let last = (await read()).item;
  for (const steps of [[['actions', { action: 'start' }], ['actions', { action: 'review' }]], [['actions', { action: 'return', reason: '先存着' }]],
    [['actions', { action: 'review' }], ['verify', { decision: 'accept' }]]]) {
    for (const [route, fields] of steps) last = (await act(route, { ...mutation(last.revision), ...fields })).json().item;
    const before = last.currentAttempt.attemptId, response = await act('discuss', mutation(last.revision));
    assert.equal(response.statusCode, 200, response.body); last = response.json().item;
    assert.equal(last.state, 'in_progress'); assert.notEqual(last.currentAttempt.attemptId, before);
  }
  // Asking again while it is being prepared is allowed and keeps the attempt.
  const again = (await act('discuss', mutation(last.revision))).json().item;
  assert.equal(again.currentAttempt.attemptId, last.currentAttempt.attemptId); assert.equal(again.state, 'in_progress');
  assert.equal((await act('discuss', mutation(1))).statusCode, 409);
  assert.equal((await act('discuss', { ...mutation(again.revision), action: 'x' })).statusCode, 400);
  const file = path.join(root, '.mobile-codex', 'work-items.json'), saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const item = saved.entries.find(entry => entry.item.uid === uid).item;
  for (const [delivery, code] of [['delivered', 'work_item_transition_invalid'], ['unknown', 'work_item_delivery_unknown']]) {
    const copy = await fs.mkdtemp(path.join(os.tmpdir(), 'discussion-store-')); t.after(() => fs.rm(copy, { recursive: true, force: true }));
    await fs.mkdir(path.join(copy, '.mobile-codex'));
    item.currentAttempt = { ...item.currentAttempt, delivery, channel: 'agent', agentId: 'claude', sessionId: 'busy', clientMessageId: randomUUID() };
    await fs.writeFile(path.join(copy, '.mobile-codex', 'work-items.json'), JSON.stringify(saved));
    const store = await WorkItemStore.open(copy);
    await assert.rejects(store.action(uid, 'discuss', null, mutation(item.revision), 'owner', () => {}), new RegExp(code));
  }
});

test('discussion: a request that cannot be written is reported and can be asked again; unpaired callers get 401', async t => {
  const { dir, read, act, requests, app, uid } = await fixture(t);
  await fs.writeFile(dir, 'not a directory');
  const failed = await act('discuss', mutation(1));
  assert.equal(failed.statusCode, 503); assert.deepEqual(failed.json(), { error: 'work_item_discuss_failed' });
  await fs.rm(dir);
  assert.equal((await act('discuss', mutation((await read()).item.revision))).statusCode, 200); assert.equal((await requests()).length, 1);
  assert.equal((await app.inject({ method: 'POST', url: `/api/work-items/${uid}/discuss`, payload: mutation(1) })).statusCode, 401);
});

test('discussion: only a well-formed session reference counts, the last one wins, and the setting takes a full or ~/ path', () => {
  for (const refs of [[], ['src/a.ts'], ['see session:ccdesk/abc'], ['session:ccdesk/../x'], ['session:ccdesk/a b'], ['session:ccdesk/a\nb']]) assert.equal(discussionSession(refs), null);
  assert.deepEqual(discussionSession(['session:ccdesk/old', 'session:claude/new-1', 'src/a.ts']), { agentId: 'claude', sessionId: 'new-1' });
  const base = { version: 1, port: 8787, token: 't'.repeat(32), managerKey: 'm'.repeat(32), codexHome: '/codex', workspace: '/work', desktopTransport: 'native' };
  assert.equal(parseManagedConfig({ ...base, discussDir: '~/requests' }).discussDir, '~/requests'); assert.equal(parseManagedConfig(base).discussDir, undefined);
  assert.throws(() => parseManagedConfig({ ...base, discussDir: 'relative' }), /GATEWAY_CONFIG_INVALID/);
});
