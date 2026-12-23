// Run outside the sandbox: node scripts/check-navigation-flow.mjs (also part of `pnpm test:browser`)
// Drives the built app's real React UI. No Relay, native bridge or real sessions.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { buildSyntheticApp, startSyntheticServer, launchSyntheticBrowser, openSyntheticPage, syntheticData } from './helpers/synthetic-app.mjs';

const output = '/tmp/mobicodex-nav-flow';
const claudeSession = syntheticData.sessions.claude[0];
let server, browser, screen, sequence = 0, passed = 0, skipped = 0;
const header = () => screen.page.locator('.workspace-header');
const title = () => header().locator('.workspace-name strong');
const pickerRow = name => screen.page.locator('.agent-tile').filter({ has: screen.page.getByText(name, { exact: true }) });
const sessionRows = () => screen.page.locator('.agent-session-list .agent-session-row');

async function currentTitle() {
  return screen ? title().or(screen.page.locator('.computer-switch strong')).first().innerText({ timeout: 1500 }).catch(() => '（顶栏不可用）') : '（页面未启动）';
}
async function screenshot(name) {
  if (!screen || screen.page.isClosed()) return;
  await screen.page.screenshot({ path: path.join(output, `${String(sequence).padStart(2, '0')}-${name}.png`),
    fullPage: false, animations: 'disabled', caret: 'hide' });
}
async function assertHealthy() {
  assert.deepEqual(screen.errors, [], 'Browser/API errors');
  assert.deepEqual(server.errors, [], 'Static/SSE errors');
  const notices = await screen.page.locator('.system-notice').allTextContents();
  assert.doesNotMatch(notices.join('\n'), /未连接|离线|恢复连接|无法连接|失败|未知/u);
}
async function step(name, run) {
  sequence++;
  try {
    await run();
    await assertHealthy();
    await screenshot(name);
    passed++;
    console.log(`✓ ${name} | 顶栏：${await currentTitle()}`);
  } catch (error) {
    await screenshot(`${name}-失败`).catch(() => {});
    console.error(`✗ ${name} | 顶栏：${await currentTitle()} | ${error.message}`);
    throw error;
  }
}
async function assertNavigation(level, agentId, sessionId = null) {
  // Observe the production app's persisted state; never write or force navigation.
  await screen.page.waitForFunction(({ key, expected }) => {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value?.version === 1 && value.level === expected.level && value.agentId === expected.agentId && value.sessionId === expected.sessionId;
  }, { key: `mobileCodexNavigationV1:${screen.scope}`, expected: { level, agentId, sessionId } });
}
async function assertHeader(expectedTitle, leading) {
  await screen.page.waitForFunction(value => document.querySelector('.workspace-header .workspace-name strong')?.textContent === value, expectedTitle);
  const labels = await header().getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  assert.equal(labels.length, 3);
  assert.equal(labels[0], leading);
  assert.match(labels[1], /点按切换 Agent$/u);
  assert.equal(labels[2], '更多');
}
async function assertPicker() {
  await assertNavigation('picker', null);
  await screen.page.locator('.home-header').getByRole('button', { name: '设置', exact: true }).waitFor();
  await pickerRow('Claude Code').waitFor();
  assert.equal(await header().count(), 0, 'the home page has its own header');
}
async function assertClaudeList() {
  await assertNavigation('agent', 'claude');
  await assertHeader('Claude Code', '返回 Agent 列表');
  await sessionRows().first().waitFor();
  assert.equal(await screen.page.locator('.agent-chat').count(), 0);
}
async function assertClaudeSession() {
  await assertNavigation('session', 'claude', claudeSession.id);
  await assertHeader(claudeSession.title, '打开会话列表');
  await screen.page.locator('.agent-chat').waitFor();
  await screen.page.getByRole('region', { name: 'Claude Code 权限请求' }).waitFor();
  await screen.page.waitForFunction(() => {
    const button = [...document.querySelectorAll('.decision-card button')].find(node => node.textContent === '允许一次');
    return button && !button.disabled;
  });
}
async function productBack(expectedPrevented = true) {
  const result = await screen.page.evaluate(() => {
    const event = new Event('product-back', { cancelable: true });
    const dispatched = window.dispatchEvent(event);
    return { prevented: event.defaultPrevented, dispatched };
  });
  assert.deepEqual(result, { prevented: expectedPrevented, dispatched: !expectedPrevented });
}

try {
  await mkdir(output, { recursive: true });
  buildSyntheticApp();
  server = await startSyntheticServer();
  browser = await launchSyntheticBrowser();
  screen = await openSyntheticPage(browser, server); // Fresh context; no navigation/legacy keys seeded.
  await step('a-选择Agent', assertPicker);
  await step('a-首页电脑会话可点开且无内联审批', async () => {
    await screen.page.getByRole('heading', { name: '2 件事等你处理' }).waitFor();
    const waiting = screen.page.locator('.home-card').filter({ hasText: '核对城市搜索结果' });
    assert.match(await waiting.innerText(), /写入 cities\.json/u);
    assert.equal(await waiting.getByRole('button').count(), 1);
    assert.equal(await screen.page.getByRole('button', { name: '允许一次', exact: true }).count(), 1);
    assert.ok(screen.calls.has('GET /api/attention/sessions'));
    await waiting.getByRole('button').click();
    await assertNavigation('session', 'ccdesk', syntheticData.ccdesk.session.id);
    await assertHeader(syntheticData.ccdesk.session.title, '打开会话列表');
    await productBack();
    await assertNavigation('agent', 'ccdesk');
    await productBack();
    await assertPicker();
  });
  await step('b-Claude会话列表', async () => {
    await pickerRow('Claude Code').click();
    await assertClaudeList();
    await sessionRows().first().getByText('等你处理：pnpm test', { exact: true }).waitFor();
  });
  await step('b-Claude会话', async () => {
    await sessionRows().first().click();
    await assertClaudeSession();
    assert.ok(screen.calls.has(`POST /api/agents/claude/sessions/${claudeSession.id}/stream-token`));
  });
  await step('c-会话内全局设置', async () => {
    await header().getByRole('button', { name: '更多', exact: true }).click();
    await screen.page.getByRole('button', { name: '设置', exact: true }).click();
    await screen.page.locator('.settings-sheet.open').waitFor();
    await assertClaudeSession();
  });
  await step('c-返回仅关闭设置', async () => {
    await productBack();
    await screen.page.locator('.settings-sheet.open').waitFor({ state: 'detached' });
    await assertClaudeSession();
  });
  // #56: inside a session the top-left button opens this Agent's list as a drawer, like Codex.
  const drawer = () => screen.page.locator('.agent-session-drawer.open');
  const drawerRow = name => drawer().locator('.agent-session-row').filter({ has: screen.page.getByText(name, { exact: true }) });
  await step('c-会话内打开会话列表', async () => {
    await header().getByRole('button', { name: '打开会话列表', exact: true }).click();
    await drawerRow('整理城市列表').waitFor();
    await assertClaudeSession();
  });
  await step('c-返回先关会话列表', async () => {
    await productBack();
    await drawer().waitFor({ state: 'detached' });
    await assertClaudeSession();
  });
  await step('c-会话列表里切换会话', async () => {
    await header().getByRole('button', { name: '打开会话列表', exact: true }).click();
    await drawerRow('整理城市列表').click();
    await assertNavigation('session', 'claude', syntheticData.sessions.claude[1].id);
    await screen.page.getByText('城市列表已按拼音排序。').waitFor();
    assert.equal(await drawer().count(), 0, 'switching closes the drawer');
  });
  await step('c-切回原会话', async () => {
    await header().getByRole('button', { name: '打开会话列表', exact: true }).click();
    await drawerRow(claudeSession.title).click();
    await assertClaudeSession();
  });
  await step('d-返回会话列表', async () => { await productBack(); await assertClaudeList(); });
  await step('d-返回选择Agent', async () => { await productBack(); await assertPicker(); });
  // #85: every function is a page; back closes details, then the inner page, then the page.
  const home = name => screen.page.locator('.home-dock').getByRole('button', { name, exact: true });
  const dialog = name => screen.page.getByRole('dialog', { name, exact: true });
  await step('d-收件箱点开一条再逐层返回', async () => {
    await home('收件箱').click(); await dialog('收件箱').waitFor();
    await screen.page.getByRole('button', { name: '更多：示例链接', exact: true }).click();
    await dialog('示例链接').getByRole('button', { name: '删除这条', exact: true }).waitFor();
    await productBack(); await dialog('示例链接').waitFor({ state: 'detached' }); assert.equal(await dialog('收件箱').count(), 1);
    await productBack(); await dialog('收件箱').waitFor({ state: 'detached' }); await assertPicker();
  });
  await step('d-事项里新建再逐层返回', async () => {
    await home('事项').click(); await dialog('事项').getByRole('button', { name: '新建事项', exact: true }).click();
    await dialog('新建事项').waitFor();
    await productBack(); await dialog('新建事项').waitFor({ state: 'detached' }); assert.equal(await dialog('事项').count(), 1);
    await productBack(); await dialog('事项').waitFor({ state: 'detached' }); await assertPicker();
  });
  await step('d-设置二级页先回设置首页', async () => {
    const settings = screen.page.locator('.settings-sheet.open');
    await screen.page.locator('.home-header').getByRole('button', { name: '设置', exact: true }).click();
    for (const [row, heading] of [[/外观与触感/u, '外观与触感'], [/常用指令/u, '常用指令'], [/Codex 运行策略/u, 'Codex 运行策略'], [/高级/u, '高级'], [/电脑与配对/u, '电脑与配对']]) {
      await settings.getByRole('button', { name: row }).click();
      await settings.getByRole('heading', { name: heading, exact: true, level: 1 }).waitFor();
      await productBack(); await settings.getByRole('heading', { name: '设置', exact: true, level: 1 }).waitFor();
    }
    await productBack(); await settings.waitFor({ state: 'detached' }); await assertPicker();
  });
  await step('d-版本与更新页名', async () => {
    await screen.page.locator('.home-header').getByRole('button', { name: '设置', exact: true }).click();
    await screen.page.locator('.settings-sheet.open').getByRole('button', { name: /版本与更新/u }).click();
    await screen.page.getByRole('heading', { name: '版本与更新', exact: true, level: 1 }).waitFor();
    await productBack();
    const settings = screen.page.locator('.settings-sheet.open');
    await settings.getByRole('heading', { name: '设置', exact: true, level: 1 }).waitFor();
    await productBack();
    await settings.waitFor({ state: 'detached' });
    await assertPicker();
  });
  await step('d-根页不拦截返回', async () => { await productBack(false); await assertPicker(); });
  await step('e-Codex工作台', async () => {
    await pickerRow('Codex').click();
    await assertNavigation('agent', 'codex');
    await assertHeader('Codex', '打开线程列表');
    await screen.page.locator('.codex-shell .thread-sidebar.open').waitFor();
    await screen.page.locator('.thread-row').getByText('12 项测试通过，构建成功', { exact: true }).waitFor();
  });
  await step('e-Codex直接返回选择Agent', async () => { await productBack(); await assertPicker(); });
  await step('f-刷新恢复选择Agent', async () => { await screen.page.reload({ waitUntil: 'domcontentloaded' }); await assertPicker(); });
  // Also exercise a non-default destination: a broken restore must not pass just
  // because both a reset and a successful restore happen to show the picker.
  await step('f-准备会话恢复', async () => {
    await pickerRow('Claude Code').click(); await assertClaudeList();
    await sessionRows().first().click(); await assertClaudeSession();
  });
  await step('f-刷新恢复原会话', async () => {
    await screen.page.reload({ waitUntil: 'domcontentloaded' });
    await assertClaudeSession();
  });
  await step('f-冷启动进入选择Agent', async () => {
    // Opening the app gives a fresh WebView: sessionStorage is empty, the saved page and drafts stay.
    await screen.page.evaluate(() => sessionStorage.clear());
    await screen.page.reload({ waitUntil: 'domcontentloaded' });
    await assertPicker();
  });

  await step('f-360宽特大字号会话行', async () => {
    const { page } = screen;
    await page.setViewportSize({ width: 360, height: 844 });
    await page.locator('.home-header').getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.locator('.settings-sheet.open');
    await settings.getByRole('button', { name: /外观与触感/u }).click();
    await settings.getByRole('radio', { name: '特大', exact: true }).click();
    await productBack();
    await settings.getByRole('heading', { name: '设置', exact: true, level: 1 }).waitFor();
    await productBack();
    await settings.waitFor({ state: 'detached' });
    await pickerRow('CC Desk').click();
    await assertNavigation('agent', 'ccdesk');
    await page.getByText('正在运行：pnpm test', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--remote-chat-scale').trim()), '1.3');
    const rows = await sessionRows().evaluateAll(nodes => nodes.map(node => {
      const { x, right, height } = node.getBoundingClientRect();
      const detail = node.querySelector('.session-row-detail');
      return x >= 0 && right <= 360 && height >= 44 && (!detail || detail.scrollWidth <= detail.clientWidth);
    }));
    assert.ok(rows.length >= 10 && rows.every(Boolean), 'All rows fit and can be tapped at 360px');
    await productBack(); await assertPicker();
  });

  // attention.ts only registers Attention.open on native platforms. App has no
  // exported window notification entry in web builds. Do not invent one or use
  // a picker click/localStorage write as a pretend notification success.
  sequence++; skipped++;
  await screenshot('g-通知入口跳过');
  console.log(`- 跳过 g：网页端无可用 Attention.open，也未暴露同一通知入口；未验证通知跳转。合成目标：${syntheticData.attentionNotification.key} | 顶栏：${await currentTitle()}`);
  console.log(`完成：${passed} 项通过，${skipped} 项跳过。截图：${output}`);
} catch (error) {
  console.error(`✗ 导航检查失败 | 顶栏：${await currentTitle()} | ${error.message}`);
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
