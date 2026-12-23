import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRelayServer } from '../dist/server/createRelayServer.js';
import { inboxCard, isInboxDir, resolveInboxDir } from '../dist/inbox/inbox.js';
import { limits } from '../dist/workItems/schema.js';

const NAME = /^\d{8}T\d{6}Z-[0-9a-f]{8}\.json$/;
async function fixture(t, extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inbox-route-'));
  const app = await createRelayServer({ logger: false, config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'admin-fixture', codexHome: path.join(root, 'empty'), defaultCwd: root, ...extra(root) },
    gateway: { snapshot: () => ({ instanceId: 'fixture' }), displayName: '合成电脑', diagnostics: () => ({}), managerKey: 'm'.repeat(32), requestStop() {} },
    services: { store: { close() {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} },
      desktopControl: { stop: async () => {}, messageQueue: { stop: async () => {}, revoke: async () => {} } }, agentGateway: { stop: async () => {} } } });
  t.after(async () => { app.server.closeAllConnections(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });
  const request = (method, url, payload, token = 'admin-fixture') => app.inject({ method, url, ...(payload !== undefined ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });
  const { code } = (await request('POST', '/api/pairing')).json();
  const device = (await app.inject({ method: 'POST', url: '/api/pairing/consume', payload: { code, name: 'fixture' } })).json();
  const save = (payload, token = device.token) => request('POST', '/api/inbox', payload, token);
  return { root, app, request, save, token: device.token };
}
const defaults = () => () => ({});
const listing = async dir => (await fs.readdir(dir).catch(() => [])).sort();

test('inbox: unpaired callers get 401 and nothing is written', async t => {
  const { root, app } = await fixture(t, defaults());
  const response = await app.inject({ method: 'POST', url: '/api/inbox', payload: { text: '正文' } });
  assert.equal(response.statusCode, 401);
  assert.deepEqual(await listing(path.join(root, '.mobile-codex', 'inbox')), []);
});

test('inbox: saves one atomic 0600 JSON file with the agreed shape; blank subject/request become null', async t => {
  const { root, save } = await fixture(t, defaults());
  const response = await save({ text: '  看看这个 https://example.test/a  ', subject: '  ', request: '   ' });
  assert.equal(response.statusCode, 200);
  const body = response.json(), dir = path.join(root, '.mobile-codex', 'inbox');
  assert.match(body.fileName, NAME); assert.equal(body.workItemUid, null); assert.equal(body.fileName.slice(17, 25), body.id.slice(0, 8));
  assert.deepEqual(await listing(dir), [body.fileName]);
  const entry = JSON.parse(await fs.readFile(path.join(dir, body.fileName), 'utf8'));
  assert.deepEqual(Object.keys(entry), ['schemaVersion', 'id', 'createdAt', 'computerName', 'text', 'subject', 'request', 'workItemUid']);
  assert.equal(entry.schemaVersion, 1); assert.equal(entry.id, body.id); assert.equal(entry.computerName, '合成电脑');
  assert.equal(entry.text, '看看这个 https://example.test/a'); assert.equal(entry.subject, null); assert.equal(entry.request, null); assert.equal(entry.workItemUid, null);
  assert.ok(!Number.isNaN(Date.parse(entry.createdAt)));
  assert.equal((await fs.stat(path.join(dir, body.fileName))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
});

test('inbox: an attached request also creates a todo task card that points back to the entry', async t => {
  const { root, save, request, token } = await fixture(t, defaults());
  const response = await save({ text: '分享的正文', subject: '主题', request: '照这个给课加一节\n第二行说明' });
  assert.equal(response.statusCode, 200);
  const { id, fileName, workItemUid } = response.json();
  assert.match(workItemUid, /^[0-9a-f-]{36}$/);
  const entry = JSON.parse(await fs.readFile(path.join(root, '.mobile-codex', 'inbox', fileName), 'utf8'));
  assert.equal(entry.workItemUid, workItemUid); assert.equal(entry.request, '照这个给课加一节\n第二行说明'); assert.equal(entry.subject, '主题');
  const card = (await request('GET', `/api/work-items/${workItemUid}`, undefined, token)).json().item;
  assert.equal(card.kind, 'task'); assert.equal(card.state, 'todo'); assert.equal(card.title, '照这个给课加一节');
  assert.equal(card.detail, `照这个给课加一节\n第二行说明\n\n---\n分享内容：\n分享的正文\n\n收件箱编号：${id}`);
});

test('inbox: card detail stays within the work-item limit when text and request are both at their maximum', () => {
  const card = inboxCard('要'.repeat(1365), '字'.repeat(21845), 'fixture-id');
  assert.ok(Buffer.byteLength(card.detail) <= limits.detail);
  assert.match(card.detail, /已截断，完整内容见收件箱文件/); assert.match(card.detail, /收件箱编号：fixture-id$/);
  assert.equal([...card.title].length, 200);
});

test('inbox: validation, payload limit and the 500-entry cap', async t => {
  const { root, save } = await fixture(t, defaults());
  for (const payload of [{ text: '' }, { text: '   ' }, { subject: '只有主题' }, { text: 'a'.repeat(64 * 1024 + 1) }, { text: '正文', request: 'r'.repeat(4097) }, { text: '正文', extra: 1 }]) {
    const response = await save(payload);
    assert.equal(response.statusCode, 400, JSON.stringify(payload).slice(0, 40)); assert.equal(response.json().error, 'invalid_request');
  }
  const big = await save({ text: 'a'.repeat(81 * 1024) });
  assert.equal(big.statusCode, 413); assert.equal(big.json().error, 'inbox_payload_too_large');
  const dir = path.join(root, '.mobile-codex', 'inbox');
  await fs.mkdir(dir, { recursive: true });
  await Promise.all(Array.from({ length: 500 }, (_, i) => fs.writeFile(path.join(dir, `pending-${i}.json`), '{}')));
  const full = await save({ text: '第 501 条' });
  assert.equal(full.statusCode, 409); assert.equal(full.json().error, 'inbox_full');
  assert.equal((await listing(dir)).length, 500);
});

test('inbox: when the card cannot be created no entry or temporary file is left', async t => {
  const { root, save } = await fixture(t, defaults());
  await fs.mkdir(path.join(root, '.mobile-codex', 'work-items.json'), { recursive: true }); // store cannot open
  const response = await save({ text: '正文', request: '帮我做' });
  assert.ok(response.statusCode >= 500, String(response.statusCode));
  assert.deepEqual(await listing(path.join(root, '.mobile-codex', 'inbox')), []);
});

test('inbox: directory comes from inboxDir, else the gateway data directory', async t => {
  const configured = await fixture(t, root => ({ inboxDir: path.join(root, 'custom', 'box'), dataDirectory: path.join(root, 'data') }));
  const first = (await configured.save({ text: '一' })).json();
  assert.deepEqual(await listing(path.join(configured.root, 'custom', 'box')), [first.fileName]);
  const managed = await fixture(t, root => ({ dataDirectory: path.join(root, 'data') }));
  const second = (await managed.save({ text: '二' })).json();
  assert.deepEqual(await listing(path.join(managed.root, 'data', 'inbox')), [second.fileName]);
  assert.equal(resolveInboxDir('~/inbox-fixture', '/fallback'), path.join(os.homedir(), 'inbox-fixture'));
  assert.equal(resolveInboxDir(undefined, '/fallback'), '/fallback');
  assert.throws(() => resolveInboxDir('relative/box', '/fallback'), /INBOX_DIR_INVALID/);
  assert.equal(isInboxDir('relative'), false); assert.equal(isInboxDir('/abs'), true); assert.equal(isInboxDir('~/x'), true);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function put(dir, name, entry, folder = '') {
  await fs.mkdir(path.join(dir, folder), { recursive: true });
  await fs.writeFile(path.join(dir, folder, name), JSON.stringify({ schemaVersion: 1, id: `${name.slice(17, 25)}-0000-4000-8000-000000000000`, createdAt: '2026-12-19T00:43:00.000Z', computerName: '合成电脑', text: '正文', subject: null, request: null, workItemUid: null, ...entry }));
}
const list = (request, token, query = '') => request('GET', `/api/inbox${query}`, undefined, token);

test('inbox list: unpaired callers get 401; an empty or missing inbox lists nothing', async t => {
  const { app, request, token } = await fixture(t, defaults());
  assert.equal((await app.inject({ method: 'GET', url: '/api/inbox' })).statusCode, 401);
  const response = await list(request, token);
  assert.equal(response.statusCode, 200); assert.deepEqual(response.json(), { items: [] });
});

test('inbox list: newest first with a one-line preview, the request and the card; saved entries are pending', async t => {
  const { save, request, token } = await fixture(t, defaults());
  const first = (await save({ text: '第一条\n https://example.test/a ' })).json();
  await sleep(1100);
  const second = (await save({ text: 'x'.repeat(200), request: '整理成笔记\n第二行' })).json();
  const { items } = (await list(request, token)).json();
  assert.deepEqual(items.map(item => item.file), [second.fileName, first.fileName]);
  assert.equal(items[1].preview, '第一条 https://example.test/a'); assert.equal(items[1].request, null); assert.equal(items[1].workItemUid, null);
  assert.equal(items[0].preview, `${'x'.repeat(120)}…`); assert.equal(items[0].request, '整理成笔记 第二行'); assert.equal(items[0].workItemUid, second.workItemUid);
  for (const item of items) {
    assert.equal(item.state, 'pending'); assert.equal(item.folder, null); assert.equal(item.detail, null);
    assert.ok(!Number.isNaN(Date.parse(item.createdAt))); assert.ok(!Number.isNaN(Date.parse(item.updatedAt)));
    assert.deepEqual(Object.keys(item), ['file', 'createdAt', 'preview', 'request', 'workItemUid', 'state', 'folder', 'detail', 'updatedAt']);
  }
});

test('inbox list: the folder a local tool moved an entry to sets its state; failed shows the first line of the reason', async t => {
  const { root, request, token } = await fixture(t, defaults());
  const dir = path.join(root, '.mobile-codex', 'inbox');
  await put(dir, '20261219T000001Z-00000001.json', {}, 'forwarded');
  await put(dir, '20261219T000002Z-00000002.json', {}, 'done');
  await put(dir, '20261219T000003Z-00000003.json', {}, 'processed');
  await put(dir, '20261219T000004Z-00000004.json', {}, 'failed');
  await fs.writeFile(path.join(dir, 'failed', '20261219T000004Z-00000004.error.txt'), '\n下载失败：需要登录\n第二行细节');
  await put(dir, '20261219T000005Z-00000005.json', {}, 'failed');
  await put(dir, '20261219T000006Z-00000006.json', {}, 'archive');
  await put(dir, '20261219T000007Z-00000007.json', {}, '.hidden');
  await put(dir, 'notes.json', {});
  await fs.writeFile(path.join(dir, '20261219T000008Z-00000008.json'), '{broken');
  const { items } = (await list(request, token)).json();
  const states = Object.fromEntries(items.map(item => [item.file.slice(17, 25), [item.state, item.folder, item.detail]]));
  assert.deepEqual(states, {
    '00000008': ['pending', null, null], '00000006': ['moved', 'archive', null], '00000005': ['failed', 'failed', null],
    '00000004': ['failed', 'failed', '下载失败：需要登录'], '00000003': ['done', 'processed', null], '00000002': ['done', 'done', null], '00000001': ['forwarded', 'forwarded', null],
  });
  assert.equal(items[0].preview, ''); assert.equal(items[0].createdAt, '2026-12-19T00:00:08.000Z');
  assert.equal((await list(request, token, '?limit=2')).json().items.length, 2);
  assert.equal((await list(request, token, '?limit=0')).statusCode, 400);
  assert.equal((await list(request, token, '?limit=51')).statusCode, 400);
});

test('inbox list: a progress report counts only while it is newer than the entry\'s last move', async t => {
  const { root, request, token } = await fixture(t, defaults());
  const dir = path.join(root, '.mobile-codex', 'inbox'), name = '20261219T004300Z-75751826.json';
  await put(dir, name, { request: '附的要求' }, 'forwarded');
  await fs.mkdir(path.join(dir, '.status'), { recursive: true });
  await sleep(20);
  await fs.writeFile(path.join(dir, '.status', name), JSON.stringify({ state: 'done', detail: '已整理成笔记：raw/示例.md\n多余', extra: 1 }));
  let [item] = (await list(request, token)).json().items;
  assert.deepEqual([item.state, item.folder, item.detail], ['done', 'forwarded', '已整理成笔记：raw/示例.md 多余']);
  await sleep(20);
  await fs.rename(path.join(dir, 'forwarded', name), path.join(dir, name));
  [item] = (await list(request, token)).json().items;
  assert.deepEqual([item.state, item.folder, item.detail], ['pending', null, null]);
  await sleep(20);
  await fs.writeFile(path.join(dir, '.status', name), JSON.stringify({ state: 'shipped' }));
  [item] = (await list(request, token)).json().items;
  assert.equal(item.state, 'pending');
  await fs.writeFile(path.join(dir, '.status', name), JSON.stringify({ state: 'processing', detail: null }));
  [item] = (await list(request, token)).json().items;
  assert.deepEqual([item.state, item.detail], ['processing', null]);
});

const remove = (request, token, file) => request('DELETE', `/api/inbox/${file}`, {}, token);

test('inbox delete: unpaired callers get 401; bad names 400; unknown entries and symlinks 404', async t => {
  const { root, app, request, token } = await fixture(t, defaults());
  const dir = path.join(root, '.mobile-codex', 'inbox'), name = '20261219T000001Z-00000001.json';
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/inbox/${name}`, payload: {} })).statusCode, 401);
  for (const bad of ['notes.json', '..%2F20261219T000001Z-00000001.json', '20261219T000001Z-0000000G.json']) {
    const response = await remove(request, token, bad);
    assert.equal(response.statusCode, 400, bad); assert.deepEqual(response.json(), { error: 'inbox_entry_invalid' });
  }
  const missing = await remove(request, token, name);
  assert.equal(missing.statusCode, 404); assert.deepEqual(missing.json(), { error: 'inbox_entry_not_found' });
  await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(root, 'outside.json'), '{}');
  await fs.symlink(path.join(root, 'outside.json'), path.join(dir, name));
  assert.equal((await remove(request, token, name)).statusCode, 404);
  assert.equal(await fs.readFile(path.join(root, 'outside.json'), 'utf8'), '{}');
});

test('inbox delete: a pending entry moves to deleted/ and leaves the list; deleting it again changes nothing', async t => {
  const { root, save, request, token } = await fixture(t, defaults());
  const dir = path.join(root, '.mobile-codex', 'inbox');
  const kept = (await save({ text: '留着的' })).json(), gone = (await save({ text: '存错了' })).json();
  const response = await remove(request, token, gone.fileName);
  assert.equal(response.statusCode, 200); assert.deepEqual(response.json(), { file: gone.fileName, deleted: true, card: null });
  assert.deepEqual(await listing(dir), [kept.fileName, 'deleted'].sort());
  assert.deepEqual(await listing(path.join(dir, 'deleted')), [gone.fileName]);
  assert.equal((await fs.stat(path.join(dir, 'deleted'))).mode & 0o777, 0o700);
  assert.deepEqual((await list(request, token)).json().items.map(item => item.file), [kept.fileName]);
  const again = await remove(request, token, gone.fileName);
  assert.equal(again.statusCode, 200); assert.deepEqual(again.json(), { file: gone.fileName, deleted: true, card: null });
  assert.deepEqual(await listing(path.join(dir, 'deleted')), [gone.fileName]);
});

test('inbox delete: wherever a local tool put the entry; a failed entry\'s reason goes along and its report is removed', async t => {
  const { root, request, token } = await fixture(t, defaults());
  const dir = path.join(root, '.mobile-codex', 'inbox');
  const names = ['20261219T000001Z-00000001.json', '20261219T000002Z-00000002.json', '20261219T000003Z-00000003.json'];
  await put(dir, names[0], {}, 'forwarded'); await put(dir, names[1], {}, 'done'); await put(dir, names[2], {}, 'failed');
  await fs.writeFile(path.join(dir, 'failed', '20261219T000003Z-00000003.error.txt'), '下载失败');
  await fs.mkdir(path.join(dir, '.status')); await fs.writeFile(path.join(dir, '.status', names[0]), JSON.stringify({ state: 'done' }));
  for (const name of names) assert.equal((await remove(request, token, name)).statusCode, 200, name);
  assert.deepEqual(await listing(path.join(dir, 'deleted')), [...names, '20261219T000003Z-00000003.error.txt'].sort());
  for (const folder of ['forwarded', 'done', 'failed', '.status']) assert.deepEqual(await listing(path.join(dir, folder)), [], folder);
  assert.deepEqual((await list(request, token)).json().items, []);
});

test('inbox delete: an untouched card from the request is returned with the reason; a card someone started is kept', async t => {
  const { save, request, token } = await fixture(t, defaults());
  const first = (await save({ text: '正文一', request: '整理一下' })).json();
  assert.deepEqual((await remove(request, token, first.fileName)).json(), { file: first.fileName, deleted: true, card: 'returned' });
  const closed = (await request('GET', `/api/work-items/${first.workItemUid}`, undefined, token)).json().item;
  assert.equal(closed.state, 'returned'); assert.equal(closed.lastTransition.reason, '收件箱里的这条已删除');
  const second = (await save({ text: '正文二', request: '照这个做' })).json();
  const { item } = (await request('GET', `/api/work-items/${second.workItemUid}`, undefined, token)).json();
  const started = await request('POST', `/api/work-items/${second.workItemUid}/actions`, { action: 'start', mutationId: randomUUID(), expectedRevision: item.revision }, token);
  assert.equal(started.statusCode, 200);
  assert.deepEqual((await remove(request, token, second.fileName)).json(), { file: second.fileName, deleted: true, card: 'kept' });
  assert.equal((await request('GET', `/api/work-items/${second.workItemUid}`, undefined, token)).json().item.state, 'in_progress');
});
