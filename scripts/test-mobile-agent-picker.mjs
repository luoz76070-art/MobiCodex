import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-picker-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));
await build({
  stdin: { contents: "export * from './apps/mobile/src/features/agents/agentSummary.ts'; export { AgentPickRow } from './apps/mobile/src/features/agents/AgentPickRow.tsx'; export { AgentSessionRow } from './apps/mobile/src/features/agents/AgentSessionRow.tsx'; export { ThreadRow } from './apps/mobile/src/features/threads/ThreadRow.tsx'; export { mergeSessionList } from './apps/mobile/src/features/threads/sessionList.ts'; export { formatListTime } from './apps/mobile/src/shared/format.ts'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';", resolveDir: process.cwd(), loader: 'ts' },
  outfile: path.join(dir, 'picker.cjs'), bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', nodePaths: [path.resolve('apps/mobile/node_modules')],
});
const m = createRequire(import.meta.url)(path.join(dir, 'picker.cjs'));
const source = await fs.readFile('apps/mobile/src/features/agents/AgentPicker.tsx', 'utf8');
const now = Date.parse('2026-11-14T12:00:00+08:00');

test('computer sheet lists immediately, checks each credential independently and ignores late responses after 3 seconds', async () => {
  const input = await fs.readFile('apps/mobile/src/features/connection/ComputerSwitcher.tsx', 'utf8');
  const ast = ts.createSourceFile('ComputerSwitcher.tsx', input, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const body = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ComputerSheet').getText(ast);
  const js = ts.transpileModule(body, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }).outputText;
  const requests = [], timers = new Set(), slots = [], recorded = [];
  let cursor = 0, cleanup;
  const ports = {
    React: m, X: 'i', Check: 'i', Monitor: 'i', Plus: 'i', profileDisplayName: p => p.name,
    useState(value) {
      const index = cursor++; slots[index] ??= value;
      return [slots[index], update => { slots[index] = typeof update === 'function' ? update(slots[index]) : update; }];
    },
    useEffect(setup) { cleanup ??= setup(); },
    window: { setTimeout(fn, ms) { assert.equal(ms, 3000); timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } },
    buildUrl: (endpoint, path) => endpoint + path,
    apiGet: (url, token, signal) => new Promise(resolve => requests.push({ url, token, signal, resolve })),
  };
  const sheet = new Function(...Object.keys(ports), js + '; return ComputerSheet;')(...Object.values(ports));
  const profiles = ['a', 'b'].map(id => ({ id, name: `Studio ${id}`, endpoint: `https://gateway.example/r/${id}`, token: `fixture-${id}` }));
  const manager = { profiles, active: profiles[0], recordComputer: profile => recorded.push(profile.id) };
  const render = () => { cursor = 0; return m.renderToStaticMarkup(sheet({ manager })); };
  assert.match(render(), /Studio a.*检测中.*Studio b.*检测中.*添加电脑/);
  assert.deepEqual(requests.map(r => [r.url, r.token]), profiles.map(p => [p.endpoint + '/api/connection', p.token]));
  const result = { ok: true, authenticated: true };
  requests[1].resolve(result); await new Promise(resolve => setImmediate(resolve));
  assert.match(render(), /Studio a.*检测中.*Studio b.*在线/);
  for (const expire of timers) expire();
  assert.ok(requests[0].signal.aborted); requests[0].resolve(result); await new Promise(resolve => setImmediate(resolve));
  assert.match(render(), /Studio a.*离线.*Studio b.*在线/); assert.deepEqual(recorded, ['b']);
  cleanup(); assert.ok(requests[1].signal.aborted);
});

test('summary keeps the latest valid activity and whether more sessions exist', () => {
  const summary = m.summarizeSessions([{ updatedAt: '2026-11-14T03:00:00Z' }, { updatedAt: 'nonsense' }, { updatedAt: '2026-11-14T03:55:00Z' }], true);
  assert.deepEqual(summary, { status: 'online', count: 3, more: true, updatedAt: '2026-11-14T03:55:00Z' });
  assert.equal(m.summarizeSessions([], false).updatedAt, null);
});
test('relative activity buckets', () => {
  const ago = ms => new Date(now - ms).toISOString();
  assert.equal(m.relativeActivity(ago(10_000), now), '刚刚');
  assert.equal(m.relativeActivity(ago(5 * 60_000), now), '5 分钟前');
  assert.equal(m.relativeActivity(ago(3 * 3600_000), now), '3 小时前');
  assert.equal(m.relativeActivity(ago(30 * 3600_000), now), '昨天');
  assert.equal(m.relativeActivity(ago(4 * 86400_000), now), '4 天前');
  assert.equal(m.relativeActivity('2026-10-02T04:00:00Z', now), '10月2日');
  assert.equal(m.relativeActivity('2025-10-02T04:00:00Z', now), '2025年10月2日');
  assert.equal(m.relativeActivity(null, now), ''); assert.equal(m.relativeActivity('bad', now), '');
  assert.equal(m.relativeActivity(new Date(now + 60_000).toISOString(), now), '刚刚', 'clock skew never shows the future');
});
test('summary line for each state', () => {
  const online = m.summarizeSessions([{ updatedAt: new Date(now - 5 * 60_000).toISOString() }, { updatedAt: new Date(now - 86400_000 * 3).toISOString() }], false);
  assert.equal(m.summaryLine(online, false, now), '2 个会话 · 最近活动 5 分钟前');
  assert.equal(m.summaryLine({ ...online, more: true }, true, now), '近 30 天 2+ 个会话 · 最近活动 5 分钟前');
  assert.equal(m.summaryLine(m.summarizeSessions([], false), true, now), '近 30 天还没有会话');
  assert.equal(m.summaryLine(m.summarizeSessions([], false), false, now), '还没有会话');
  assert.equal(m.summaryLine(m.checkingSummary), ''); assert.equal(m.summaryLine(undefined), '');
  assert.match(m.summaryLine(m.offlineSummary), /连不上/);
});
test('#84 home tile shows icon, name and session count, and says the rest to screen readers', () => {
  const html = m.renderToStaticMarkup(m.createElement(m.AgentPickRow, { id: 'claude', label: 'Claude Code', description: '说明', now,
    summary: m.summarizeSessions([{ updatedAt: new Date(now - 120_000).toISOString() }], true), onOpen() {} }));
  assert.match(html, /^<button type="button" class="agent-tile" title="说明" aria-label="Claude Code，在线，1\+ 个会话 · 最近活动 2 分钟前"><span class="agent-glyph" data-agent="claude"><svg[^>]*lucide-feather/);
  assert.match(html, /<strong>Claude Code<\/strong><small class="agent-tile-status online">1\+ 个会话<\/small>/);
  const tile = summary => m.renderToStaticMarkup(m.createElement(m.AgentPickRow, { id: 'x', label: 'X', description: 'd', summary, onOpen() {} }));
  assert.match(tile(undefined), /agent-tile-status checking">检测中/);
  assert.match(tile(m.offlineSummary), /aria-label="X，离线，暂时连不上，点开查看原因"[^]*agent-tile-status offline">离线/);
  assert.match(tile(m.disabledSummary), /agent-tile-status disabled">未启用/);
});
test('#39 list time: 刚刚, HH:mm today, 昨天, M月D日 this year, the year before that', () => {
  const at = (...parts) => new Date(...parts).toISOString(), now = new Date(2026, 10, 18, 9, 5).getTime();
  assert.equal(m.formatListTime(at(2026, 10, 18, 9, 4, 30), now), '刚刚');
  assert.equal(m.formatListTime(at(2026, 10, 18, 0, 3), now), '00:03');
  assert.equal(m.formatListTime(at(2026, 10, 17, 23, 29), now), '昨天');
  assert.equal(m.formatListTime(at(2026, 10, 17, 0, 0), now), '昨天');
  assert.equal(m.formatListTime(at(2026, 10, 16, 23, 59), now), '11月16日');
  assert.equal(m.formatListTime(at(2026, 0, 2, 8, 0), now), '1月2日');
  assert.equal(m.formatListTime(at(2025, 11, 31, 8, 0), now), '2025年12月31日');
  assert.equal(m.formatListTime('', now), ''); assert.equal(m.formatListTime('bad', now), '');
});
test('#39 session row: one-line title, muted time line, where it is open', () => {
  const now = new Date(2026, 10, 18, 9, 5).getTime();
  const row = session => m.renderToStaticMarkup(m.createElement(m.AgentSessionRow, { session: { id: 's', directory: '/w', updatedAt: new Date(2026, 10, 18, 8, 7).toISOString(), ...session }, now, onOpen() {} }));
  const html = row({ title: '  第一行\n\n第二行\t很长 ', desktopOpen: true });
  assert.match(html, /^<button type="button" class="agent-session-row agent-session-item session-activity-row">/);
  assert.match(html, /session-row-title">第一行 第二行 很长<\/span><time dateTime="[^"]+">08:07<\/time><\/span><span class="session-row-detail"><span class="desktop">电脑上开着<\/span><\/span>/);
  assert.match(row({ title: ' \n ' }), /session-row-title">未命名会话</);
  assert.doesNotMatch(row({ title: 'x' }), /<strong>|电脑上开着|session-row-detail/);
  const css = readFileSync('apps/mobile/src/styles.css', 'utf8');
  assert.match(css, /\.session-row-title \{[^}]*font-weight: 500;/);
  assert.match(css, /\.session-row-detail \{ color: var\(--muted\); font-size: var\(--font-size-12\)/);
  const workspace = readFileSync('apps/mobile/src/features/agents/AgentWorkspace.tsx', 'utf8');
  assert.match(workspace, /\{session => <AgentSessionRow key=\{session.id\} session=\{[^}]+session\}/, 'every Agent list uses the same row');
  assert.doesNotMatch(workspace, /toLocaleString\(\)/);
});
test('Agent and Codex lists share accessible activity, truncate previews and preserve badges', () => {
  const session = { id: 's', title: '天气卡片', directory: '/fixture/weather-app', updatedAt: '2026-12-22T08:00:00Z' };
  const thread = { id: 't', threadName: session.title, updatedAt: session.updatedAt, source: 'cli' };
  const rows = activity => [
    m.renderToStaticMarkup(m.createElement(m.AgentSessionRow, { session: { ...session, ...activity } })),
    m.renderToStaticMarkup(m.createElement(m.ThreadRow, { thread: { ...thread, ...activity }, sourceFilter: 'all' })),
  ];
  for (const [state, label, preview] of [
    ['running', '正在运行', '正在运行：测试通过'], ['waiting', '等你处理', '等你处理：测试通过'], ['failed', '没有正常完成', '测试通过'],
  ]) {
    for (const html of rows({ state, preview: '测试通过' })) {
      assert.match(html, new RegExp(`role="img" aria-label="${label}"`));
      assert.ok(html.includes(`data-state="${state}">${preview}`));
    }
    for (const html of rows({ state })) assert.ok(html.includes(`data-state="${state}">${label}`));
  }
  for (const state of ['idle', undefined]) {
    for (const html of rows({ state, preview: '测试通过' })) {
      assert.doesNotMatch(html, /role="img"/);
      assert.match(html, /class="session-row-preview"[^>]*>测试通过/);
    }
    const [agentHtml] = rows({ state });
    assert.doesNotMatch(agentHtml, /session-row-detail/);
  }
  const codex = m.renderToStaticMarkup(m.createElement(m.ThreadRow, { thread: { ...thread, preview: '测试通过' }, sourceFilter: 'all', activeDesktop: true }));
  assert.match(codex, /session-row-detail[^]*测试通过[^]*thread-source cli[^]*CLI[^]*当前桌面/);
  const agent = m.renderToStaticMarkup(m.createElement(m.AgentSessionRow, { session: { ...session, desktopOpen: true, state: 'idle' } }));
  assert.match(agent, /session-row-detail[^]*电脑上开着/);
  const css = readFileSync('apps/mobile/src/styles.css', 'utf8');
  assert.match(css, /\.session-row-title, \.session-row-preview \{[^}]*overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
});

test('a silent refresh clears old activity from retained rows and accepts omitted fields', () => {
  const old = ['missing', 'updated', 'omitted', 'expired'].map(id => ({ id, state: 'running', preview: '旧摘要' }));
  const received = [{ id: 'updated', state: 'waiting', preview: '新摘要' }, { id: 'omitted' }, { id: 'added', state: 'idle' }];
  assert.deepEqual(m.mergeSessionList(old, received, true, row => row.id !== 'expired'), [{ id: 'missing' }, ...received]);
  assert.deepEqual(m.mergeSessionList(old, received, false, () => false), [old[0], received[0], received[1], old[3], received[2]]);
});

test('picker lists Codex and other Agents through the same navigation callback', () => {
  assert.match(source, /const available = \[codexAgent, \.\.\.availableAgents\(data.agents\)\]/);
  assert.match(source, /controller.current\?\.abort\(\)/);
  assert.match(source, /\?range=recent/);
  assert.match(source, /\/api\/threads\?limit=120/, 'the Codex count comes from the computer, not from what this phone opened before');
  assert.match(source, /agents.map\(agent => <AgentPickRow/);
  assert.match(source, /onOpen={\(\) => onSelect\(agent.id\)}/);
  assert.match(source, /<HomeAttention [^>]*onOpen={onOpenSession}/);
  assert.doesNotMatch(source, /onBack|返回 Codex/);
});
