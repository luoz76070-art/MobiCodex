import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// In-app inbox entries (#77): header button, clipboard offer and launcher shortcut.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-inbox-entry-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));
await build({
  stdin: { contents: `export * from './apps/mobile/src/features/intake/inboxEntry'; export { InboxSheet } from './apps/mobile/src/features/intake/InboxSheet'; export { WorkspaceHeader } from './apps/mobile/src/shared/WorkspaceHeader'; export { peekClipboard, readClipboard, clipboardReadSupported } from './apps/mobile/src/shared/clipboard'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';`, resolveDir: process.cwd(), loader: 'ts' },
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
