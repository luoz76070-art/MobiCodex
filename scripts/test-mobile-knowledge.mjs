import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// 问知识库: answer marks, source order, note window, history and error wording.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-knowledge-'));
test.after(() => fs.rm(dir, { recursive: true, force: true }));
await build({
  stdin: { contents: `export * from './apps/mobile/src/features/knowledge/knowledge'; export { ensureHttpOk } from './apps/mobile/src/features/connection/http';`, resolveDir: process.cwd(), loader: 'ts' },
  outfile: path.join(dir, 'knowledge.cjs'), bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', nodePaths: [path.resolve('apps/mobile/node_modules')],
});
const m = createRequire(import.meta.url)(path.join(dir, 'knowledge.cjs'));
const read = file => fs.readFile(file, 'utf8');

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), values };
}
const source = n => ({ n, title: `笔记${n}`, heading: '', path: `~/notes/${n}.md`, startLine: 5, endLine: 8, excerpt: '' });
const item = (question, extra = {}) => ({ question, answer: '答 [1]', sources: [source(1)], cited: [1], model: 'm', elapsedMs: 1000, askedAt: '2026-12-21T10:00:00.000Z', ...extra });

test('answer marks link only to sources that exist, in every bracket style the model uses', () => {
  assert.deepEqual(m.answerParts('甲 [1]。乙 [2, 3]，丙 [1、2]', 3), [{ text: '甲 ' }, { cite: [1] }, { text: '。乙 ' }, { cite: [2, 3] }, { text: '，丙 ' }, { cite: [1, 2] }]);
  assert.deepEqual(m.answerParts('见 [4] 和 [1]', 3), [{ text: '见 [4] 和 ' }, { cite: [1] }]);
  assert.deepEqual(m.answerParts('知识库里没有找到相关内容。', 0), [{ text: '知识库里没有找到相关内容。' }]);
  assert.deepEqual(m.answerParts('**核函数的作用**：升维 [1]；2 ** 3 不动', 1), [{ text: '核函数的作用：升维 ' }, { cite: [1] }, { text: '；2 ** 3 不动' }]);
});

test('cited sources come first and the rest fold away', () => {
  const split = m.splitSources({ sources: [source(1), source(2), source(3)], cited: [3, 1] });
  assert.deepEqual(split.cited.map(s => s.n), [1, 3]);
  assert.deepEqual(split.others.map(s => s.n), [2]);
});

test('a note opens with 10 lines of context and never asks for more than 120 lines', () => {
  assert.deepEqual(m.noteWindow({ startLine: 3, endLine: 6 }), { start: 1, end: 16 });
  assert.deepEqual(m.noteWindow({ startLine: 50, endLine: 60 }), { start: 40, end: 70 });
  assert.deepEqual(m.noteWindow({ startLine: 20, endLine: 400 }), { start: 10, end: 129 });
});

test('history keeps the last 20 per computer and drops damaged entries', () => {
  const storage = memoryStorage();
  const items = Array.from({ length: 25 }, (_, index) => item(`问题 ${index}`));
  assert.equal(m.saveKnowledgeHistory(storage, 'mac-a', items).length, 20);
  assert.equal(m.loadKnowledgeHistory(storage, 'mac-a').length, 20);
  assert.deepEqual(m.loadKnowledgeHistory(storage, 'mac-b'), []);
  storage.setItem(m.knowledgeHistoryKey('mac-c'), JSON.stringify([item('好的'), { question: 1 }, null]));
  assert.deepEqual(m.loadKnowledgeHistory(storage, 'mac-c').map(row => row.question), ['好的']);
  storage.setItem(m.knowledgeHistoryKey('mac-d'), '{坏');
  assert.deepEqual(m.loadKnowledgeHistory(storage, 'mac-d'), []);
  assert.doesNotThrow(() => m.saveKnowledgeHistory({ getItem: () => null, setItem() { throw new Error('full'); } }, 'x', items));
});

test('gateway error codes reach the sheet and read as plain Chinese', () => {
  const caught = (status, error) => { try { m.ensureHttpOk(status, { error }); } catch (value) { return value; } };
  assert.equal(caught(429, 'kb_busy').code, 'kb_busy');
  assert.equal(m.knowledgeErrorText(caught(429, 'kb_busy')), '上一个问题还在回答，稍等一下再问');
  assert.equal(m.knowledgeErrorText(caught(503, 'kb_not_configured')), '这台电脑没有配置知识库');
  assert.equal(m.knowledgeErrorText(caught(504, 'kb_timeout')), '本地模型回答超时了，稍后再试，或者问得具体一点');
  assert.equal(m.knowledgeErrorText(caught(404, 'Not Found')), '电脑端网关需要更新才能问知识库');
  assert.equal(m.knowledgeErrorText(caught(500, 'kb_unavailable')), '没能问知识库，请稍后再试');
  assert.equal(m.knowledgeErrorText(new Error('连不上电脑')), '连不上电脑');
});

test('the sheet is wired to the Agent picker header and to the back button', async () => {
  const sheet = await read('apps/mobile/src/features/knowledge/KnowledgeSheet.tsx');
  assert.match(sheet, /useBackLayer\(true, onClose, 220\)/u);
  assert.match(sheet, /useBackLayer\(Boolean\(note\), closeNote, 225\)/u, 'the note closes before the sheet');
  const header = await read('apps/mobile/src/shared/WorkspaceHeader.tsx');
  assert.match(header, /aria-label="问知识库"/u);
  const css = await read('apps/mobile/src/styles.css');
  assert.match(css, /\.workspace-header\.with-inbox\.with-knowledge \{ grid-template-columns: 44px minmax\(0, 1fr\) repeat\(4, 44px\); \}/u);
});
