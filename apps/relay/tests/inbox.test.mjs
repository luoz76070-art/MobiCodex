import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRelayServer } from '../dist/server/createRelayServer.js';
import { inboxCard, isInboxDir, resolveInboxDir } from '../dist/inbox/inbox.js';
import { limits } from '../dist/workItems/schema.js';

const NAME = /^\d{8}T\d{6}Z-[0-9a-f]{8}\.json$/;
async function fixture(t, extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inbox-route-'));
  const app = await createRelayServer({ logger: false, config: { host: '127.0.0.1', port: 0, token: 'admin-fixture', codexHome: path.join(root, 'empty'), defaultCwd: root, ...extra(root) },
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
