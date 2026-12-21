import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const sheet = await fs.readFile('apps/mobile/src/features/knowledge/KnowledgeSheet.tsx', 'utf8');
test('knowledge sheet exposes question, citations, history and note reader', () => {
  for (const text of ['问知识库', '正在查知识库', '/api/kb/ask', '/api/kb/note', 'localStorage', 'kb_busy', '删除这条问答']) assert.ok(sheet.includes(text), text);
});
