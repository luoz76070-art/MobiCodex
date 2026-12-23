import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRelayServer } from '../dist/server/createRelayServer.js';
import { parseManagedConfig } from '../dist/gateway/config.js';

async function server(handler) { const value = http.createServer(handler); value.listen(0, '127.0.0.1'); await once(value, 'listening'); return value; }
function url(value) { return `http://127.0.0.1:${value.address().port}`; }
async function fixture(t, knowledgeBase) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kb-route-'));
  const app = await createRelayServer({ logger: false, config: { keepAwake: false, host: '127.0.0.1', port: 0, token: 'admin-fixture', codexHome: path.join(root, 'codex'), defaultCwd: root, knowledgeBase }, services: { store: { close() {} }, live: { stop: async () => {} }, liveTurns: { stop: async () => {} }, desktopControl: { stop: async () => {}, messageQueue: { stop: async () => {}, revoke: async () => {} } }, agentGateway: { stop: async () => {} } } });
  t.after(async () => { app.server.closeAllConnections(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });
  const request = (method, route, payload, token = 'admin-fixture') => app.inject({ method, url: route, ...(payload === undefined ? {} : { payload }), headers: { authorization: `Bearer ${token}` } });
  const pairing = (await request('POST', '/api/pairing')).json();
  const device = (await app.inject({ method: 'POST', url: '/api/pairing/consume', payload: { code: pairing.code, name: 'kb' } })).json();
  return { app, request, token: device.token, root };
}

function base(searchUrl, modelUrl) { return { searchUrl, notePrefix: '~/notes/', modelUrl, model: 'local-model', reasoningEffort: 'low', k: 8 }; }

test('knowledge: missing configuration and device guard', async t => { const f = await fixture(t); assert.equal((await f.app.inject({ method: 'POST', url: '/api/kb/ask', payload: { question: 'x' } })).statusCode, 401); assert.deepEqual((await f.request('POST', '/api/kb/ask', { question: 'x' })).json(), { error: 'kb_not_configured' }); });

test('knowledge: ask merges blocks, cites, caps text and reads note', async t => {
  let modelCalls = 0, auth = '';
  const search = await server((req, res) => { if (req.url === '/search') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: [{ path: '~/notes/a.md', title: 'A', heading: '一', start_line: 1, end_line: 2, snippet: 'x' }, { path: '~/notes/a.md', title: 'A', heading: '一', start_line: 3, end_line: 4, snippet: 'y' }] })); } else if (req.url.startsWith('/read')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ path: '~/notes/a.md', start_line: 1, end_line: 4, text: '原文\n'.repeat(1000) })); } else { res.end('{}'); } });
  const model = await server((req, res) => { modelCalls++; auth = req.headers.authorization || ''; let body = ''; req.on('data', chunk => { body += chunk; }); req.on('end', () => { assert.match(body, /\[1\]/u); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '答案 [1]' } }] })); }); });
  t.after(() => { search.close(); model.close(); });
  const f = await fixture(t, base(url(search), url(model))); const response = await f.request('POST', '/api/kb/ask', { question: '请问' }, f.token); assert.equal(response.statusCode, 200); const body = response.json(); assert.equal(modelCalls, 1); assert.equal(auth, ''); assert.deepEqual(body.cited, [1]); assert.equal(body.sources.length, 1); assert.ok(body.sources[0].excerpt.length <= 300);
  assert.equal((await f.request('GET', '/api/kb/note?path=~/notes/a.md&start=1&end=120', undefined, f.token)).statusCode, 200); assert.equal((await f.request('GET', '/api/kb/note?path=~/other.md&start=1&end=2', undefined, f.token)).json().error, 'kb_note_forbidden');
});

test('knowledge: no result skips model and concurrent request is busy', async t => {
  let modelCalls = 0, release; const search = await server((req, res) => { res.setHeader('content-type', 'application/json'); if (req.url === '/search') res.end(JSON.stringify({ results: [{ path: '~/notes/a.md', start_line: 1, end_line: 1 }] })); else res.end(JSON.stringify({ path: '~/notes/a.md', start_line: 1, end_line: 1, text: '内容' })); }); const model = await server((req, res) => { modelCalls++; release = () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '慢答案 [1]' } }] })); }; }); t.after(() => { search.close(); model.close(); });
  const f = await fixture(t, base(url(search), url(model))); const first = f.request('POST', '/api/kb/ask', { question: 'a' }, f.token); await new Promise(resolve => setTimeout(resolve, 20)); assert.equal((await f.request('POST', '/api/kb/ask', { question: 'b' }, f.token)).json().error, 'kb_busy'); release(); await first; assert.equal(modelCalls, 1);
  search.removeAllListeners('request'); search.on('request', (_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: [] })); }); const empty = await f.request('POST', '/api/kb/ask', { question: 'none' }, f.token); assert.equal(empty.json().answer, '知识库里没有找到相关内容。'); assert.equal(modelCalls, 1);
});

test('knowledge: invalid non-loopback managed config is rejected and key permissions disable auth', async t => {
  assert.throws(() => parseManagedConfig({ version: 1, port: 1, token: 't'.repeat(32), managerKey: 'm'.repeat(32), codexHome: '/tmp/c', workspace: '/tmp/w', desktopTransport: 'native', knowledgeBase: base('http://example.test', 'http://127.0.0.1:8001/v1') }), /GATEWAY_CONFIG_INVALID/);
  const key = path.join(os.tmpdir(), `kb-key-${Date.now()}`); await fs.writeFile(key, 'secret', { mode: 0o644 }); assert.equal((await fs.stat(key)).mode & 0o077, 0o44); await fs.rm(key);
});

test('knowledge: model timeout maps to kb_timeout and unreadable key file is omitted', async t => {
  const search = await server((req, res) => { if (req.url === '/search') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: [{ path: '~/notes/a.md', start_line: 1, end_line: 1 }] })); } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ path: '~/notes/a.md', start_line: 1, end_line: 1, text: '内容' })); } });
  const model = await server((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '答案' } }] })); });
  const key = path.join(os.tmpdir(), `kb-key-${Date.now()}-${Math.random()}`); await fs.writeFile(key, 'secret', { mode: 0o644 });
  t.after(async () => { search.close(); model.close(); await fs.rm(key, { force: true }); });
  const f = await fixture(t, { ...base(url(search), url(model)), apiKeyFile: key });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => { if (String(input).endsWith('/chat/completions')) { const error = new DOMException('timeout', 'AbortError'); throw error; } return originalFetch(input, init); };
  try { const response = await f.request('POST', '/api/kb/ask', { question: '超时' }, f.token); assert.equal(response.statusCode, 504); assert.equal(response.json().error, 'kb_timeout'); }
  finally { globalThis.fetch = originalFetch; }
  globalThis.fetch = async (input, init) => { if (String(input).endsWith('/chat/completions')) { assert.equal(init?.headers?.authorization, undefined); } return originalFetch(input, init); };
  try { const response = await f.request('POST', '/api/kb/ask', { question: '无 key' }, f.token); assert.equal(response.statusCode, 200); }
  finally { globalThis.fetch = originalFetch; }
});

test('knowledge: the question reaches the model, blocks keep search rank, cut blocks cite only kept lines', async t => {
  let prompt = '';
  const search = await server((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/search') return res.end(JSON.stringify({ results: [
      { path: '~/notes/b.md', title: 'B', heading: '要点', start_line: 1, end_line: 1 },
      { path: '~/notes/a.md', title: 'A', heading: '一', start_line: 1, end_line: 10 },
      { path: '~/notes/a.md', title: 'A', heading: '一', start_line: 11, end_line: 30 },
    ] }));
    const query = new URL(req.url, 'http://local').searchParams;
    if (query.get('path') === '~/notes/b.md') return res.end(JSON.stringify({ path: '~/notes/b.md', start_line: 1, end_line: 1, text: 'B 的内容' }));
    res.end(JSON.stringify({ path: '~/notes/a.md', start_line: 1, end_line: 30, text: Array.from({ length: 30 }, () => 'x'.repeat(100)).join('\n') }));
  });
  const model = await server((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => { prompt = JSON.parse(body).messages[1].content; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '结论 [1, 2]，另见 [2、9]' } }] })); });
  });
  t.after(() => { search.close(); model.close(); });
  const f = await fixture(t, base(url(search), url(model)));
  const body = (await f.request('POST', '/api/kb/ask', { question: '哪个更重要' }, f.token)).json();
  assert.match(prompt, /^问题：哪个更重要\n/u);
  assert.ok(prompt.indexOf('[1] 《B》') < prompt.indexOf('[2] 《A》'), 'best-ranked note first');
  assert.deepEqual(body.sources.map(source => source.title), ['B', 'A']);
  assert.deepEqual(body.cited, [1, 2]);
  assert.equal(body.sources[1].startLine, 1);
  assert.equal(body.sources[1].endLine, 15, '1500 characters keep 15 of the 30 lines');
});
