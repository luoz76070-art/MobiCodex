import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'home-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));
await build({
  stdin: { contents: "export * from './apps/mobile/src/features/agents/homeModel.ts'; export { relativeActivity } from './apps/mobile/src/features/agents/agentSummary.ts'; export { highlightCode } from './apps/mobile/src/features/chat/highlight.ts';", loader: 'ts', resolveDir: process.cwd() },
  outfile: path.join(dir, 'home.cjs'), bundle: true, platform: 'node', format: 'cjs',
});
const m = createRequire(import.meta.url)(path.join(dir, 'home.cjs'));

const approval = { id: 'r1', kind: 'approval', title: '运行命令', detail: 'pnpm test', risks: [], canAllow: true, canDeny: true, complete: true };
const item = { key: 'agent:claude:s1', title: '检查测试', running: true, requests: [approval], lastTurn: null, updatedAt: '2026-12-22T08:00:00Z' };

test('only one complete, risk-free approval can be decided from the home page', () => {
  const direct = request => m.directApproval({ ...item, requests: [{ ...approval, ...request }] });
  assert.equal(m.directApproval(item), approval);
  assert.equal(direct({ risks: ['删除文件'] }), null); assert.equal(direct({ canAllow: false }), null); assert.equal(direct({ canDeny: false }), null);
  assert.equal(direct({ complete: false }), null, 'cut, or more to judge than the text says');
  assert.equal(direct({ complete: undefined }), null, 'an older gateway may show only the directory'); assert.equal(direct({ detail: ' ' }), null, 'nothing to judge');
  assert.equal(direct({ kind: 'question' }), null);
  assert.equal(m.directApproval({ ...item, requests: [approval, { ...approval, id: 'r2' }] }), null, 'several requests need the session');
});

test('sessions land in one group each, newest first', () => {
  const turn = { status: 'completed', endedAt: '2026-12-22T08:00:00Z', reason: { message: '本轮已完成。' } };
  const list = [item, { ...item, key: 'b', requests: [] }, { ...item, key: 'c', requests: [], running: false, lastTurn: turn },
    { ...item, key: 'd', updatedAt: '2026-12-22T09:00:00Z' }, { ...item, key: 'e', requests: [], running: false }];
  const groups = m.groupHomeItems(list);
  assert.deepEqual(Object.values(groups).map(group => group.map(entry => entry.key)), [['d', item.key], ['b'], ['c']]);
});

// The component itself, with fetch, timers and the page as the only stand-ins.
const file = 'apps/mobile/src/features/agents/HomeAttention.tsx';
const ast = ts.createSourceFile(file, await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const code = ts.transpileModule(ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(ast)).join('\n').replaceAll('export function', 'function'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, jsxFactory: 'h', jsxFragmentFactory: 'Fragment' } }).outputText;
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
function page(t, { get, post = async () => ({ ok: true }) }) {
  const slots = [], effects = [], opened = [], timers = new Set(); let cursor = 0, dirty = true, tree;
  const deps = { ...m, Fragment: 'Fragment', h: (type, props, ...children) => ({ type, props: { ...props, children } }),
    ...Object.fromEntries(['Check', 'CircleAlert', 'SystemNotice', 'AgentIcon'].map(name => [name, name])),
    useState(value) { const i = cursor++; slots[i] ??= { value }; return [slots[i].value, next => { const value = typeof next === 'function' ? next(slots[i].value) : next; dirty ||= value !== slots[i].value; slots[i].value = value; }]; },
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useEffect(setup, values) { const i = cursor++, old = slots[i]; if (!old || values.some((value, j) => value !== old.values[j])) effects.push(() => { old?.cleanup?.(); slots[i] = { values, cleanup: setup() }; }); },
    window: { setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } }, document: Object.assign(new EventTarget(), { hidden: false }),
    haptic() {}, buildUrl: (_, route) => route, apiGet: get, apiPost: (url, token, body) => post(body),
    parseAttentionKey: key => { const [, agentId, sessionId] = key.split(':'); return { agentId, sessionId }; },
  };
  const Component = new Function(...Object.keys(deps), `${code}; return HomeAttention;`)(...Object.values(deps));
  const props = { endpoint: '', token: 'synthetic', agents: [{ id: 'claude', label: 'Claude Code' }], refresh: 0, onOpen: (...target) => opened.push(target) };
  const render = () => { let count = 0; do { assert.ok(++count < 25); dirty = false; cursor = 0; tree = Component(props); for (const effect of effects.splice(0)) effect(); } while (dirty); return tree; };
  t.after(() => { for (const slot of slots) slot?.cleanup?.(); });
  const settle = async () => { for (let i = 0; i < 6; i++) { render(); await new Promise(resolve => setImmediate(resolve)); } render(); };
  return { settle, opened, text: () => text(render()), poll: async () => { for (const fn of [...timers]) fn(); await settle(); },
    button: label => nodes(render()).find(node => node.type === 'button' && text(node) === label), row: () => nodes(render()).find(node => node.props?.className === 'home-row') };
}

test('a plain approval is decided once, even when tapped twice, and leaves the list', async t => {
  const sent = [], f = page(t, { get: async () => ({ items: [item] }), post: async body => { sent.push(body); return { ok: true }; } });
  await f.settle(); assert.match(f.text(), /1 件事等你处理/); assert.match(f.text(), /pnpm test/);
  const allow = f.button('允许一次'); allow.props.onClick(); allow.props.onClick(); await f.settle();
  assert.deepEqual(sent, [{ key: item.key, requestId: 'r1', decision: 'allow' }]);
  assert.match(f.text(), /现在没有要你处理的事/, 'still listed by the gateway for a moment, but already decided'); assert.match(f.text(), /已允许：检查测试/);
});
test('risky, cut and question requests only open the session', async t => {
  for (const request of [{ ...approval, risks: ['删除文件'], canAllow: false }, { ...approval, complete: false, detail: `${'x'.repeat(239)}…` }, { ...approval, kind: 'question', canAllow: false, canDeny: false, detail: '用哪种格式？' }]) {
    const f = page(t, { get: async () => ({ items: [{ ...item, requests: [request] }] }), post: () => assert.fail('must not decide') });
    await f.settle(); assert.equal(f.button('允许一次'), undefined); assert.equal(f.button('拒绝'), undefined);
    f.row().props.onClick(); assert.deepEqual(f.opened, [['claude', 's1']]);
  }
});
test('offline keeps the last state but blocks decisions; a failed decision never claims success', async t => {
  let online = true;
  const f = page(t, { get: async () => { if (!online) throw new Error('offline'); return { items: [item] }; }, post: async () => { throw Object.assign(new Error('gone'), { status: 410 }); } });
  await f.settle(); f.button('拒绝').props.onClick(); await f.settle();
  assert.match(f.text(), /这条已经处理过了/); assert.match(f.text(), /1 件事等你处理/);
  online = false; await f.poll(); assert.match(f.text(), /连不上电脑/); assert.equal(f.button('允许一次').props.disabled, true);
});
test('a gateway without the attention list shows nothing and is not asked again', async t => {
  let reads = 0; const f = page(t, { get: async () => { reads++; throw Object.assign(new Error('missing'), { status: 404 }); } });
  await f.settle(); await f.poll(); assert.equal(f.text(), ''); assert.equal(reads, 1);
});

test('code colouring never changes the text, and leaves unknown or huge blocks plain', () => {
  const samples = { tsx: '<Card a={24} b="x" /> // note\nconst url = `https://a.test/${id}`;', py: '# note\ndef f(x):\n    return "a" + \'b\'', sh: 'echo "a # b" # note\nif true; then ls; fi',
    json: '{"a": [1, true, null]}', sql: "select * from t where a = 'x' -- note", html: '<!-- n --><a href="x">y</a>', css: '.a { color: #fff; /* n */ }', go: 'func main() { return }' };
  for (const [language, code] of Object.entries(samples)) {
    const tokens = m.highlightCode(code, language);
    assert.equal(tokens.map(token => token.text).join(''), code, language); assert.ok(tokens.some(token => token.type), language);
  }
  const type = (code, language, value) => m.highlightCode(code, language).find(token => token.text === value)?.type;
  assert.equal(type(samples.tsx, 'tsx', 'Card'), 'tag'); assert.equal(type(samples.tsx, 'tsx', 'const'), 'keyword'); assert.equal(type(samples.tsx, 'tsx', '// note'), 'comment');
  assert.equal(type(samples.sh, 'bash', '"a # b"'), 'string'); assert.equal(type(samples.json, 'json', 'true'), 'keyword');
  for (const [code, language] of [['a = 1', 'mermaid'], ['a = 1', ''], ['const a = 1;\n'.repeat(2_000), 'js']]) assert.deepEqual(m.highlightCode(code, language), [{ type: null, text: code }]);
});
