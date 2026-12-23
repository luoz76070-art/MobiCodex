import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CodexStore } from '../dist/store/codexStore.js';
import { createRelayServer } from '../dist/server/createRelayServer.js';

const day = 86400_000;
async function fixture(t, ages) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-thread-range-'));
  const store = new CodexStore(root), now = Date.now(), files = [], rows = [];
  await fs.mkdir(path.join(root, 'sessions'));
  for (const [i, age] of ages.entries()) {
    const id = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`;
    const file = path.join(root, 'sessions', `rollout-${id}.jsonl`);
    await fs.writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd: `/fixture/project-${i % 2}`, source: 'vscode' } }) + '\n');
    await fs.utimes(file, new Date(now - 90 * day), new Date(now - 90 * day));
    files.push(file); rows.push({ id, thread_name: `fixture session ${i}`, updated_at: new Date(now - age * day).toISOString() });
  }
  await fs.writeFile(path.join(root, 'session_index.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, store, now, files, rows };
}

test('Codex applies the inclusive time cutoff before search and pagination without opening old rollout heads', async t => {
  const f = await fixture(t, [1, 30, 31, 60]);
  const opened = [], open = fs.open;
  t.mock.method(fs, 'open', (...args) => { opened.push(String(args[0])); return open(...args); });
  const recent = await f.store.listThreads(1, 0, '', f.now - 30 * day);
  assert.deepEqual(recent.map(row => row.id), [f.rows[0].id]);
  const second = await f.store.listThreads(2, 1, '', f.now - 30 * day);
  assert.deepEqual(second.map(row => row.id), [f.rows[1].id]);
  assert.deepEqual(await f.store.listThreads(10, 0, 'session 2', f.now - 30 * day), []);
  assert.ok(!opened.includes(f.files[2]) && !opened.includes(f.files[3]), 'excluded metadata must not trigger head reads');
  assert.equal((await f.store.listThreads(10)).length, 4, 'internal callers keep the existing all-time default');
});

test('a newly written old Codex session returns to the recent catalog without reading its full log', async t => {
  const f = await fixture(t, [45]);
  assert.equal((await f.store.listThreads(10, 0, '', f.now - 30 * day)).length, 0);
  await fs.appendFile(f.files[0], JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'synthetic new conversation' } }) + '\n');
  let recent;
  // Native file notifications can be batched under the full suite's IO load.
  // Wait for the observable catalog update, well below the 60s rescan fallback.
  const deadline = Date.now() + 3000;
  do {
    await new Promise(resolve => setTimeout(resolve, 25));
    recent = await f.store.listThreads(10, 0, '', f.now - 30 * day);
    if (recent.length) break;
  } while (Date.now() < deadline);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].id, f.rows[0].id);
  assert.ok(Date.parse(recent[0].updatedAt) >= f.now);
});

test('Codex HTTP recent/all lists filter before paging and report an exact final page', async t => {
  const f = await fixture(t, [1, 45]);
  const app = await createRelayServer({ logger: false,
    config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'synthetic-range-admin', codexHome: f.root, defaultCwd: f.root },
    services: { store: f.store, desktopControl: { stop: async () => {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} } },
  });
  t.after(() => app.close());
  const get = url => app.inject({ url, headers: { authorization: 'Bearer synthetic-range-admin' } });
  await fs.appendFile(f.files[0], event('agent_message', { message: 'Synthetic desktop response' }) + event('task_complete'));
  const recent = (await get('/api/threads?limit=1')).json();
  assert.deepEqual(recent.threads.map(row => row.id), [f.rows[0].id]);
  assert.equal(recent.threads[0].state, 'idle');
  assert.equal(recent.threads[0].preview, 'Synthetic desktop response');
  assert.equal(recent.hasMore, false);
  assert.equal(recent.nextOffset, 1);
  const all = (await get('/api/threads?range=all&limit=1')).json();
  assert.equal(all.hasMore, true);
  const older = (await get('/api/threads?range=all&limit=1&offset=1')).json();
  assert.equal(older.hasMore, false); assert.equal(older.threads[0].id, f.rows[1].id);
  assert.equal((await get('/api/threads?range=recent&query=session%201')).json().threads.length, 0);
  assert.equal((await get('/api/threads?range=invalid')).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/threads?range=all' })).statusCode, 401);
});

test('a long Codex thread continued in a segment file is read from its newest segment, including one created while running', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-thread-segment-'));
  const store = new CodexStore(root);
  t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
  const id = '22222222-2222-4222-8222-000000000001';
  const segments = ['33333333-3333-4333-8333-000000000001', '33333333-3333-4333-8333-000000000002'];
  const line = (type, payload) => JSON.stringify({ type, timestamp: '2026-11-08T04:44:00Z', payload }) + '\n';
  const meta = line('session_meta', { id, cwd: '/fixture/project', source: 'vscode' });
  const event = (type, extra = {}) => line('event_msg', { type, ...extra });
  const dir = path.join(root, 'sessions', '2026', '11');
  await fs.mkdir(path.join(dir, '01'), { recursive: true }); await fs.mkdir(path.join(dir, '08'), { recursive: true });
  const original = path.join(dir, '01', `rollout-2026-11-01T10-00-00-${id}.jsonl`);
  const continued = path.join(dir, '08', `rollout-2026-11-08T12-44-12-${id}_${segments[0]}.jsonl`);
  await fs.writeFile(original, meta + event('user_message', { message: 'old question' }) + event('task_started', { turn_id: 'turn-old' })
    + event('task_complete', { turn_id: 'turn-old', error: { message: 'synthetic upstream failure', codex_error_info: { http_connection_failed: { http_status_code: 502 } } } }));
  await fs.writeFile(continued, meta + event('user_message', { message: 'new question' }) + event('task_started', { turn_id: 'turn-new' })
    + event('agent_message', { message: 'new answer' }) + event('task_complete', { turn_id: 'turn-new' }));
  // The segment's start time decides, even when the old file was touched later.
  const later = new Date(Date.now() + 5000);
  await fs.utimes(original, later, later);
  const [summary] = await store.listThreads(10);
  assert.equal(summary.id, id);
  assert.equal(summary.rolloutPath, continued);
  const read = await store.readThread(id);
  assert.ok(read.messages.some(message => message.text === 'new answer'));
  assert.ok(!read.messages.some(message => message.text === 'old question'));
  assert.equal(read.lastTurn?.status, 'completed');
  assert.equal((await store.getThreadSummary(id)).rolloutPath, continued);
  const third = path.join(dir, '08', `rollout-2026-11-09T08-00-00-${id}_${segments[1]}.jsonl`);
  await fs.writeFile(third, meta + event('agent_message', { message: 'newest answer' }));
  let current;
  const deadline = Date.now() + 3000;
  do {
    await new Promise(resolve => setTimeout(resolve, 25));
    current = (await store.getThreadSummary(id))?.rolloutPath;
  } while (current !== third && Date.now() < deadline);
  assert.equal(current, third);
  assert.ok((await store.readThread(id)).messages.some(message => message.text === 'newest answer'));
});

const event = (type, extra = {}) => JSON.stringify({ type: 'event_msg', payload: { type, turn_id: 'synthetic-turn', ...extra } }) + '\n';

test('Codex list digests map terminal outcomes, age out running evidence and isolate unreadable files', async t => {
  const f = await fixture(t, Array(7).fill(0));
  const start = event('task_started'), reply = event('agent_message', { message: 'Synthetic **answer**' });
  const records = [start + reply + event('task_complete'), start + reply + event('task_failed', { error: 'synthetic failure' }),
    start + reply, start + reply, reply, start + reply + event('turn_aborted'), '{broken\nnull\n'];
  for (const [i, value] of records.entries()) {
    await fs.appendFile(f.files[i], value);
    const mtime = new Date(f.now - (i === 3 ? 16 * 60_000 : 0));
    await fs.utimes(f.files[i], mtime, mtime);
  }
  const listed = await f.store.listThreads();
  const rows = f.rows.map(({ id }) => listed.find(row => row.id === id));
  const open = fs.open, reads = [];
  t.mock.method(fs, 'open', async (...args) => {
    reads.push(String(args[0]));
    if (args[0] === f.files[6]) throw new Error('synthetic read failure');
    return open(...args);
  });
  const first = await f.store.withThreadDigests(rows, f.now);
  assert.deepEqual(first.map(row => row.state), ['idle', 'failed', 'running', undefined, undefined, 'idle', undefined]);
  assert.equal(first[0].preview, 'Synthetic answer');
  assert.equal(first[1].preview, '本轮执行失败，请在电脑端查看详情。');
  assert.ok(!Object.hasOwn(first[3], 'state'));
  assert.ok(!Object.hasOwn(first[4], 'state'));
  assert.equal(reads.length, 7);
  const second = await f.store.withThreadDigests(rows, f.now + 16 * 60_000);
  assert.ok(!Object.hasOwn(second[2], 'state'));
  assert.deepEqual(reads.slice(7), [f.files[6]], 'unchanged files are not reopened, including when running evidence ages out');
  await fs.appendFile(f.files[2], event('task_complete'));
  assert.equal((await f.store.withThreadDigests(rows, f.now))[2].state, 'idle');
});

test('Codex digest reads at most 12 recent tails and does not expand a 128 KiB window', async t => {
  const f = await fixture(t, [...Array(13).fill(0), 2]);
  const lifecycle = event('task_started') + event('task_complete');
  await Promise.all(f.files.slice(0, 13).map(file => fs.appendFile(file, lifecycle)));
  await fs.appendFile(f.files[0], event('agent_message', { message: 'x'.repeat(160 * 1024) }));
  const summaries = await f.store.listThreads();
  const rows = f.rows.map(({ id }) => summaries.find(row => row.id === id));
  const open = fs.open, seen = [];
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args), read = handle.read.bind(handle);
    handle.read = (buffer, offset, length, position) => {
      seen.push([args[0], length]);
      return read(buffer, offset, length, position);
    };
    return handle;
  });
  const digests = await f.store.withThreadDigests(rows, f.now);
  assert.equal(digests[0].state, undefined, 'lifecycle outside the strict tail is unavailable');
  assert.ok(digests.slice(1, 12).every(row => row.state === 'idle'));
  assert.equal(seen.length, 12);
  assert.deepEqual(seen.filter(([file]) => file === f.files[0]), [[f.files[0], 128 * 1024]]);
  const recent = await f.store.withThreadDigests([rows[13], rows[12]], f.now);
  assert.deepEqual(recent.map(row => row.state), [undefined, 'idle']);
  assert.equal(seen.length, 13, 'old summaries do not open their files');
});
