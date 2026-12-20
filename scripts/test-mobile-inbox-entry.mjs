import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// In-app inbox entries (#77): header button, clipboard offer and launcher shortcut.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-inbox-entry-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));
await build({
  stdin: { contents: `export * from './apps/mobile/src/features/intake/inboxEntry'; export { InboxSheet, InboxHistoryList } from './apps/mobile/src/features/intake/InboxSheet'; export { inboxStateLabel, inboxListFailure, inboxTime, inboxDeleteFailure, inboxDeletedMessage, inboxDeleteQuestion } from './apps/mobile/src/features/intake/inbox'; export { ensureHttpOk } from './apps/mobile/src/features/connection/http'; export { WorkspaceHeader } from './apps/mobile/src/shared/WorkspaceHeader'; export { peekClipboard, readClipboard, clipboardReadSupported } from './apps/mobile/src/shared/clipboard'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';`, resolveDir: process.cwd(), loader: 'ts' },
  outfile: path.join(dir, 'inbox-entry.cjs'), bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', nodePaths: [path.resolve('apps/mobile/node_modules')],
});
const m = createRequire(import.meta.url)(path.join(dir, 'inbox-entry.cjs'));
const read = file => fs.readFile(file, 'utf8');

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), values };
}

test('clipboard offers only links that fit the inbox; plain text and empty clipboards are never offered', () => {
  assert.equal(m.clipboardLink('看看这个 https://example.test/a?b=1 '), '看看这个 https://example.test/a?b=1');
  assert.equal(m.clipboardLink('HTTP://EXAMPLE.TEST'), 'HTTP://EXAMPLE.TEST');
  for (const value of [null, undefined, '', '   ', '只是一段文字', '我的验证码 123456', 'ftp://example.test/file']) assert.equal(m.clipboardLink(value), null, String(value));
  assert.equal(m.clipboardLink(`https://example.test/${'很'.repeat(22000)}`), null, 'over 64 KiB');
});

test('offer preview shows the first link, shortened', () => {
  assert.equal(m.clipboardPreview('标题 https://example.test/x 后面'), 'https://example.test/x');
  const long = m.clipboardPreview(`https://example.test/${'a'.repeat(80)}`);
  assert.equal(long.length, 48);
  assert.ok(long.endsWith('…'));
});

test('seen clipboard texts are remembered by hash only, newest first, at most 30', () => {
  const storage = memoryStorage();
  assert.equal(m.clipboardSeen(storage, 'https://example.test/1'), false);
  m.rememberClipboard(storage, 'https://example.test/1');
  assert.equal(m.clipboardSeen(storage, ' https://example.test/1 '), true, 'trimmed text is the same entry');
  assert.ok(![...storage.values.values()].join('').includes('example.test'), 'the link itself is not stored');
  for (let index = 2; index <= 40; index++) m.rememberClipboard(storage, `https://example.test/${index}`);
  assert.equal(JSON.parse(storage.values.get('mobicodex.inbox.clipboardSeen')).length, 30);
  assert.equal(m.clipboardSeen(storage, 'https://example.test/1'), false, 'oldest dropped');
  assert.equal(m.clipboardSeen(storage, 'https://example.test/40'), true);
  const broken = memoryStorage(); broken.setItem('mobicodex.inbox.clipboardSeen', '{not json');
  assert.equal(m.clipboardSeen(broken, 'x'), false);
  m.rememberClipboard({ getItem: () => null, setItem() { throw new Error('quota'); } }, 'x');
});

test('inbox body trims text and sends a null request when none is given', () => {
  assert.deepEqual(m.inboxTextBody('  https://example.test/  ', '  '), { text: 'https://example.test/', subject: null, request: null });
  assert.deepEqual(m.inboxTextBody('文字', ' 帮我整理 '), { text: '文字', subject: null, request: '帮我整理' });
});

test('outside the native app the clipboard is never read', async () => {
  assert.equal(await m.peekClipboard(), null);
  assert.equal(await m.readClipboard(), null);
  assert.equal(m.clipboardReadSupported(), false);
});

test('InboxSheet names the computer, keeps save disabled until there is text and offers paste only when supported', () => {
  const render = props => m.renderToStaticMarkup(m.createElement(m.InboxSheet, { computer: '书房电脑', initialText: '', onSave: async () => {}, onClose() {}, ...props }));
  const empty = render();
  assert.match(empty, /存收件箱/);
  assert.match(empty, /存到「书房电脑」的收件箱/);
  assert.match(empty, /disabled="">存进收件箱/);
  assert.match(empty, /长按粘贴链接或文字/);
  assert.doesNotMatch(empty, /粘贴剪贴板/);
  const filled = render({ initialText: 'https://example.test/', onPaste: async () => null });
  assert.doesNotMatch(filled, /disabled="">存进收件箱/);
  assert.match(filled, /粘贴剪贴板/);
  assert.match(filled, /https:\/\/example.test\//);
});

test('only a header given onOpenInbox shows the inbox button and widens its grid', async () => {
  const header = props => m.renderToStaticMarkup(m.createElement(m.WorkspaceHeader, { agentId: '', title: '选择 Agent', subtitle: '', leading: 'none', leadingLabel: '', onLeading() {}, onOpenItems() {}, onOpenSettings() {}, ...props }));
  assert.doesNotMatch(header(), /存收件箱|with-inbox/);
  const withInbox = header({ onOpenInbox() {} });
  assert.match(withInbox, /aria-label="存收件箱"/);
  assert.match(withInbox, /with-inbox/);
  assert.ok(withInbox.indexOf('存收件箱') < withInbox.indexOf('aria-label="事项"'), 'inbox sits before 事项');
  const css = await read('apps/mobile/src/styles.css');
  assert.match(css, /\.workspace-header\.with-inbox \{ grid-template-columns: 44px minmax\(0, 1fr\) 44px 44px 44px; \}/);
});

test('App wiring: picker button, clipboard offer, shortcut and portal all save to the current computer', async () => {
  const app = await read('apps/mobile/src/app/App.tsx');
  assert.match(app, /onOpenInbox=\{\(\) => setInboxSheet\(\{ text: "" \}\)\}/);
  assert.match(app, /if \(payload\.target === "inbox"\) \{ void openInboxFromClipboard\(\); return; \}\s*\n\s*if \(payload\.target === "thread"\)/);
  assert.match(app, /useClipboardOffer\(Boolean\(connection\.token\) && !inboxSheet\)/);
  assert.match(app, /buildUrl\(normalizeEndpoint\(connection\.endpoint\), "\/api\/inbox"\), connection\.token, body, signal/);
  assert.match(app, /rememberClipboard\(window\.localStorage, body\.text\)/);
  for (const label of ['存进收件箱', '附要求', '忽略']) assert.ok(app.includes(`>${label}</button>`), label);
  assert.match(app, /onPaste=\{clipboardReadSupported\(\) \? readClipboard : undefined\}/);
  const plugin = await read('apps/mobile/src/features/intake/plugin.ts');
  assert.match(plugin, /target: "new-task" \| "voice" \| "thread" \| "inbox"/);
  const offer = await read('apps/mobile/src/features/intake/useClipboardOffer.ts');
  assert.ok(offer.indexOf('peekClipboard()') < offer.indexOf('readClipboard()'), 'peek before reading');
  assert.match(offer, /lastWrittenClipboard\(\)/);
});

test('native: clipboard read with peek, inbox launcher shortcut accepted by Intake', async () => {
  const base = 'apps/mobile/android/app/src/main';
  const clipboard = await read(`${base}/java/com/mobilecodex/app/ClipboardPlugin.java`);
  assert.match(clipboard, /@PluginMethod\s+public void read\(PluginCall call\)/);
  assert.match(clipboard, /getPrimaryClipDescription\(\)/);
  assert.match(clipboard, /if \(!peek && hasText\)/);
  assert.match(clipboard, /Build\.VERSION\.SDK_INT >= 26\) result\.put\("timestamp", description\.getTimestamp\(\)\)/);
  const intake = await read(`${base}/java/com/mobilecodex/app/IntakePlugin.java`);
  assert.match(intake, /!"inbox"\.equals\(target\)/);
  const shortcuts = await read(`${base}/res/xml/shortcuts.xml`);
  assert.match(shortcuts, /android:shortcutId="inbox"[\s\S]*android:icon="@drawable\/ic_shortcut_inbox"[\s\S]*android:value="inbox"/);
  assert.match(await read(`${base}/res/values/strings.xml`), /<string name="shortcut_inbox">存收件箱<\/string>/);
  assert.match(await read(`${base}/res/drawable/ic_shortcut_inbox.xml`), /<vector/);
});

test('recent entries: state labels, list failures and phone-local times', () => {
  const labels = ['pending', 'forwarded', 'processing', 'done', 'failed'].map(state => m.inboxStateLabel({ state, folder: null }));
  assert.deepEqual(labels, ['等待处理', '已转交', '处理中', '已处理', '处理失败']);
  assert.equal(m.inboxStateLabel({ state: 'moved', folder: 'archive' }), '已移到 archive');
  assert.equal(m.inboxListFailure(Object.assign(new Error('Not Found'), { status: 404 })).message, '这台电脑的网关还不支持查看收件箱记录，请先更新电脑端');
  assert.equal(m.inboxListFailure(new Error('网络断了')).message, '网络断了');
  const now = new Date(2026, 11, 19, 10, 0);
  assert.equal(m.inboxTime(new Date(2026, 11, 19, 8, 43).toISOString(), now), '今天 08:43');
  assert.equal(m.inboxTime(new Date(2026, 11, 18, 21, 5).toISOString(), now), '昨天 21:05');
  assert.equal(m.inboxTime(new Date(2026, 11, 2, 7, 0).toISOString(), now), '12月2日 07:00');
  assert.equal(m.inboxTime(new Date(2025, 11, 31, 23, 59).toISOString(), now), '2025年12月31日 23:59');
  assert.equal(m.inboxTime('not a date', now), '');
});

test('InboxSheet shows 最近存的 only with a loader; rows carry state, card, request and the computer\'s report', () => {
  const sheet = props => m.renderToStaticMarkup(m.createElement(m.InboxSheet, { computer: '书房电脑', initialText: '', onSave: async () => {}, onClose() {}, ...props }));
  assert.doesNotMatch(sheet(), /最近存的/);
  const loading = sheet({ loadHistory: async () => [] });
  assert.match(loading, /最近存的/); assert.match(loading, /正在读取…/); assert.match(loading, /disabled="">刷新/);
  const now = new Date(2026, 11, 19, 10, 0), at = new Date(2026, 11, 19, 8, 43).toISOString();
  const row = (state, extra = {}) => ({ file: `20261219T004300Z-0000000${state.length}.json`, createdAt: at, preview: 'https://example.test/a', request: null, workItemUid: null, state, folder: null, detail: null, updatedAt: at, ...extra });
  const list = m.renderToStaticMarkup(m.createElement(m.InboxHistoryList, { now, items: [
    row('failed', { folder: 'failed', detail: '下载失败：需要登录' }),
    row('done', { request: '整理成笔记', workItemUid: 'u'.repeat(36), detail: '已整理成笔记：raw/示例.md' }),
    row('pending', { preview: '' }),
  ] }));
  assert.match(list, /class="inbox-history-item is-failed"/);
  assert.match(list, /今天 08:43 · <span class="inbox-history-state">处理失败<\/span>/);
  assert.match(list, /下载失败：需要登录/);
  assert.match(list, /已处理<\/span> · 已建事项卡/);
  assert.match(list, /要求：整理成笔记/); assert.match(list, /已整理成笔记：raw\/示例.md/);
  assert.match(list, /（没有文字）/);
  const css = fsSync.readFileSync('apps/mobile/src/styles.css', 'utf8');
  for (const rule of ['.inbox-history {', '.inbox-history-item {', '.inbox-history-item.is-failed .inbox-history-state']) assert.ok(css.includes(rule), rule);
});

test('App wiring: the sheet lists and deletes recent entries; a save notice offers 查看 and 撤回 on the computer it went to', async () => {
  const app = await read('apps/mobile/src/app/App.tsx');
  assert.match(app, /requestGet<\{ items\?: InboxItem\[\] \}>\(buildUrl\(normalizeEndpoint\(connection\.endpoint\), "\/api\/inbox"\), connection\.token, signal\)/);
  assert.match(app, /catch \(error\) \{ throw inboxListFailure\(error\); \}/);
  assert.match(app, /loadHistory=\{loadInboxHistory\} onDelete=\{deleteInbox\} focusHistory=\{inboxSheet\.history\}/);
  assert.match(app, /error: false, view: true,\n\s+withdraw: \{ endpoint: normalizeEndpoint\(connection\.endpoint\), token: connection\.token, file: saved\.fileName \} \}/);
  assert.match(app, /setInboxSheet\(\{ text: "", history: true \}\); \}\}>查看<\/button>/);
  assert.match(app, /onClick=\{\(\) => withdrawInbox\(withdrawTarget\)\}>撤回<\/button>/);
  assert.match(app, /requestDelete<InboxDeleted>\(buildUrl\(target\.endpoint, `\/api\/inbox\/\$\{encodeURIComponent\(target\.file\)\}`\), target\.token, signal\)/);
  assert.match(app, /catch \(error\) \{ throw inboxDeleteFailure\(error\); \}/);
  assert.match(app, /onInboxSaved=\{inboxSaved\}/);
  assert.match(app, /    onInboxSaved\(saved\);\n    onShareDone\(payload\.id\);/);
});

test('delete: the question, the result wording and failures (old gateway, entry already gone)', () => {
  assert.equal(m.inboxDeleteQuestion({ workItemUid: null }), '删除这条？电脑上的脚本会撤回已经据它整理出的内容。');
  assert.match(m.inboxDeleteQuestion({ workItemUid: 'u'.repeat(36) }), /，还没开始的事项卡会一起退回。$/);
  assert.equal(m.inboxDeletedMessage({ card: null }), '已删除'); assert.equal(m.inboxDeletedMessage({ card: 'missing' }), '已删除');
  assert.equal(m.inboxDeletedMessage({ card: 'returned' }, '已撤回'), '已撤回，事项卡也退回了');
  assert.equal(m.inboxDeletedMessage({ card: 'kept' }), '已删除。事项卡已经开始处理，没有动它，请在「事项」里处理');
  const thrown = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected a throw'); };
  const gone = thrown(() => m.ensureHttpOk(404, JSON.stringify({ error: 'inbox_entry_not_found' })));
  assert.equal(gone.code, 'inbox_entry_not_found'); assert.equal(m.inboxDeleteFailure(gone).message, '这条已经不在收件箱里了');
  const old = thrown(() => m.ensureHttpOk(404, JSON.stringify({ message: 'Route DELETE:/api/inbox/x not found', error: 'Not Found', statusCode: 404 })));
  assert.equal(m.inboxDeleteFailure(old).message, '这台电脑的网关还不支持删除，请先更新电脑端');
  assert.equal(m.inboxDeleteFailure(new Error('网络断了')).message, '网络断了');
});

test('最近存的 rows offer 删除 only when the sheet can delete; while one is deleting it says so and the others wait', () => {
  const at = new Date(2026, 11, 19, 8, 43).toISOString();
  const row = n => ({ file: `20261219T00430${n}Z-0000000${n}.json`, createdAt: at, preview: `https://example.test/${n}`, request: null, workItemUid: null, state: 'done', folder: 'done', detail: null, updatedAt: at });
  const render = props => m.renderToStaticMarkup(m.createElement(m.InboxHistoryList, { items: [row(1), row(2)], ...props }));
  assert.doesNotMatch(render(), /删除/);
  const idle = render({ onDelete() {}, deleting: null });
  assert.match(idle, /<button type="button" class="text-action inbox-history-delete" aria-label="删除：https:\/\/example.test\/1">删除<\/button>/);
  assert.doesNotMatch(idle, /disabled/);
  const busy = render({ onDelete() {}, deleting: row(2).file });
  assert.equal((busy.match(/disabled=""/g) ?? []).length, 2);
  assert.match(busy, /aria-label="删除：https:\/\/example.test\/2">正在删除…<\/button>/);
  assert.match(busy, /aria-label="删除：https:\/\/example.test\/1">删除<\/button>/);
  assert.ok(fsSync.readFileSync('apps/mobile/src/styles.css', 'utf8').includes('.inbox-history-delete {'));
});
