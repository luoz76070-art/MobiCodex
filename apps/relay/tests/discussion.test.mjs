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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'discussion-')), dir = path.join(root, directory), watched = [], ended = [], agent = { listed: [], fail: null };
  const app = await createRelayServer({ logger: false, config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'admin-fixture', codexHome: path.join(root, 'empty'), defaultCwd: root, ...(enabled ? { discussDir: dir } : {}) },
    services: { store: { close() {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} },
      desktopControl: { stop: async () => {}, messageQueue: { stop: async () => {}, revoke: async () => {} } },
      agentGateway: { stop: async () => {}, sessions: agentId => ({ watchSession: async sessionId => { watched.push(`${agentId}/${sessionId}`); return () => {}; },
        listSessions: async () => { if (!agent.listed) throw new Error('CCDESK_DISCONNECTED'); return { sessions: agent.listed, cursor: null }; },
        ...(agentId === 'ccdesk' ? { endSession: async (id, { remove }) => { if (agent.fail) throw agent.fail; ended.push([id, remove]); return 'ended'; } } : {}) }) } } });
  t.after(async () => { app.server.closeAllConnections(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });
  const request = (method, url, payload, token = 'admin-fixture') => app.inject({ method, url, ...(payload !== undefined ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });
  const { code } = (await request('POST', '/api/pairing')).json();
  const device = (await app.inject({ method: 'POST', url: '/api/pairing/consume', payload: { code, name: 'fixture' } })).json();
  const uid = randomUUID();
  await request('POST', '/api/work-items', { uid, ...mutation(0), kind: 'task', title: '测试事项', detail: '分享内容', assets: [], codeRefs: [] }, device.token);
  const read = async () => (await request('GET', `/api/work-items/${uid}`, undefined, device.token)).json();
  const act = (route, body, token = device.token) => request('POST', `/api/work-items/${uid}/${route}`, body, token);
  const requests = async () => (await fs.readdir(dir).catch(() => [])).sort();
  return { root, dir, app, request, uid, read, act, requests, watched, device, ended, agent };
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
  assert.deepEqual((await read()).discuss, { session: null, manage: true });
  const body = mutation(1), asked = await act('discuss', body);
  assert.equal(asked.statusCode, 200); assert.equal(asked.json().item.state, 'in_progress'); assert.equal(asked.json().item.everDispatched, true); assert.deepEqual(asked.json().discuss, { session: null, manage: true });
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
  assert.deepEqual((await read()).discuss, { session: { agentId: 'ccdesk', sessionId: session }, manage: true });
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(4), detail: '结论：好' });
  assert.deepEqual(watched, [`ccdesk/${session}`]);
  // Asking again is how a lost session is replaced: the old reference goes, everything else stays.
  const again = (await act('discuss', mutation(5))).json();
  assert.deepEqual(again.item.codeRefs, ['src/a.ts']); assert.deepEqual(again.discuss, { session: null, manage: true }); assert.equal(again.item.detail, '结论：好');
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

const about = async (dir, uid, fields) => { await fs.mkdir(path.join(dir, 'about'), { recursive: true }); await fs.writeFile(path.join(dir, 'about', `${uid}.json`), JSON.stringify({ schemaVersion: 1, ...fields })); };

test('discussion: calling it off returns the card, stops every session of it and tells the local program; twice is fine', async t => {
  const { dir, uid, read, act, request, ended, agent } = await fixture(t), first = randomUUID(), second = randomUUID(), quiet = randomUUID();
  await act('discuss', mutation(1));
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(2), codeRefs: [`session:ccdesk/${second}`] });
  await about(dir, uid, { sessions: [`ccdesk/${first}`], folders: ['/d/one'] });
  agent.listed = [{ id: quiet, directory: '/d/one' }, { id: randomUUID(), directory: '/d/other' }];
  const stopped = await act('discuss/stop', {});
  assert.equal(stopped.statusCode, 200, stopped.body); assert.equal(stopped.json().stopped, true); assert.equal(stopped.json().item.state, 'returned');
  assert.equal(stopped.json().item.lastTransition.reason, '不做了'); assert.deepEqual(stopped.json().discuss.session, { agentId: 'ccdesk', sessionId: second });
  assert.deepEqual(ended, [[first, false], [second, false], [quiet, false]]);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, `${uid}.json`), 'utf8')).action, 'stop');
  agent.fail = new Error('CCDESK_CONTROL_UNAVAILABLE');
  const again = await act('discuss/stop', {}); assert.equal(again.statusCode, 200); assert.equal(again.json().stopped, false, 'the phone is told the session goes on');
  assert.equal((await read()).item.revision, 4);
});

test('discussion: deleting says what goes, deletes sessions first and the card last, and leaves everything if a session refuses', async t => {
  const { root, dir, uid, read, act, request, requests, ended, agent, device } = await fixture(t), session = randomUUID();
  await act('discuss', mutation(1)); await fs.rm(path.join(dir, `${uid}.json`));
  await request('PATCH', `/api/work-items/${uid}`, { ...mutation(2), codeRefs: [`session:ccdesk/${session}`] });
  await about(dir, uid, { sessions: [`ccdesk/${session}`], removes: ['讨论记录'], keeps: ['改了某项目'], note: '「某篇」' });
  const seen = (await request('GET', `/api/work-items/${uid}/discuss`, undefined, device.token)).json();
  assert.deepEqual(seen, { sessions: 1, removes: ['讨论记录'], keeps: ['改了某项目'], note: '「某篇」' });
  assert.equal((await act('discuss/delete', {})).statusCode, 400);
  // One that has not reported yet is counted as well, and nobody deletes more than was shown.
  const quiet = randomUUID(); await about(dir, uid, { sessions: [`ccdesk/${session}`], folders: ['/d/one'] }); agent.listed = [{ id: quiet, directory: '/d/one' }];
  assert.equal((await request('GET', `/api/work-items/${uid}/discuss`)).json().sessions, 2);
  const more = await act('discuss/delete', { note: false, sessions: 1 }); assert.deepEqual([more.statusCode, more.json().error], [409, 'work_item_discuss_changed']); assert.deepEqual(ended, []);
  agent.listed = null; assert.equal((await request('GET', `/api/work-items/${uid}/discuss`)).json().error, 'work_item_discuss_sessions_unknown'); agent.listed = [];
  agent.fail = new Error('CCDESK_RUN_ACTIVE');
  const refused = await act('discuss/delete', { note: true, sessions: 1 });
  assert.equal(refused.statusCode, 409); assert.deepEqual(refused.json(), { error: 'work_item_discuss_session_failed' });
  assert.equal((await read()).item.state, 'in_progress'); assert.deepEqual((await requests()).filter(name => name !== 'about'), []);
  agent.fail = null;
  const done = await act('discuss/delete', { note: true, sessions: 1 });
  assert.equal(done.statusCode, 200, done.body); assert.equal(done.json().deleted, true); assert.deepEqual(ended, [[session, true]]);
  const left = JSON.parse(await fs.readFile(path.join(dir, `${uid}.json`), 'utf8')); assert.equal(left.action, 'delete'); assert.equal(left.note, true);
  assert.equal((await request('GET', `/api/work-items/${uid}`)).statusCode, 404); assert.equal((await act('discuss/delete', { note: false, sessions: 1 })).statusCode, 404);
  // Nothing in the file is new to a gateway of an earlier version, which refuses the whole file over a mark it does not expect.
  const saved = JSON.parse(await fs.readFile(path.join(root, '.mobile-codex', 'work-items.json'), 'utf8')); assert.deepEqual(saved.entries, []); assert.ok(saved.storeRevision > 0);
  assert.equal((await (await WorkItemStore.open(root)).list()).items.length, 0);
});

test('discussion: an unreadable record deletes nothing; a card an agent works from can be neither stopped nor deleted; strangers get 401', async t => {
  const { root, dir, uid, read, act, app, ended } = await fixture(t);
  await fs.mkdir(path.join(dir, 'about'), { recursive: true }); await fs.writeFile(path.join(dir, 'about', `${uid}.json`), '{"schemaVersion":1,"folders":["relative"]}');
  const refused = await act('discuss/delete', { note: false, sessions: 1 }); assert.equal(refused.statusCode, 503); assert.deepEqual(refused.json(), { error: 'work_item_discuss_unreadable' });
  assert.equal((await read()).item.state, 'todo'); assert.deepEqual(ended, []);
  for (const route of ['stop', 'delete']) assert.equal((await app.inject({ method: 'POST', url: `/api/work-items/${uid}/discuss/${route}`, payload: { note: false } })).statusCode, 401);
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), 'discussion-store-')); t.after(() => fs.rm(copy, { recursive: true, force: true }));
  const saved = JSON.parse(await fs.readFile(path.join(root, '.mobile-codex', 'work-items.json'), 'utf8')), item = saved.entries[0].item;
  item.state = 'in_progress'; item.currentAttempt = { ...item.currentAttempt, delivery: 'delivered', channel: 'agent', agentId: 'claude', sessionId: 'busy', clientMessageId: randomUUID() };
  await fs.mkdir(path.join(copy, '.mobile-codex')); await fs.writeFile(path.join(copy, '.mobile-codex', 'work-items.json'), JSON.stringify(saved));
  await assert.rejects((await WorkItemStore.open(copy)).remove(uid, () => {}), /work_item_delete_forbidden/);
});
