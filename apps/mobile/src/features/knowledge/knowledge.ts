/** 「问知识库」: answer and history shapes, and the pure helpers KnowledgeSheet and its tests share. */

export type KnowledgeSource = { n: number; title: string; heading: string; path: string; startLine: number; endLine: number; excerpt: string };
export type KnowledgeAnswer = { answer: string; sources: KnowledgeSource[]; cited: number[]; model: string; elapsedMs: number };
export type KnowledgeHistoryItem = KnowledgeAnswer & { question: string; askedAt: string };
export type KnowledgeNote = { path: string; title: string; startLine: number; endLine: number; text: string };
export type AnswerPart = { text: string } | { cite: number[] };

type HistoryStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const knowledgeHistoryLimit = 20;
/** Lines shown around a cited block; the gateway serves at most 120 lines at a time. */
const noteContext = 10, noteMaxLines = 120;

export function knowledgeHistoryKey(scope: string) { return `mobicodex.knowledge.history.${scope}`; }

function isHistoryItem(value: unknown): value is KnowledgeHistoryItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<KnowledgeHistoryItem>;
  return typeof item.question === "string" && typeof item.answer === "string" && typeof item.askedAt === "string"
    && Array.isArray(item.sources) && Array.isArray(item.cited);
}

/** The last 20 questions asked on this phone, per computer; a damaged entry is dropped, not shown. */
export function loadKnowledgeHistory(storage: HistoryStorage, scope: string): KnowledgeHistoryItem[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(knowledgeHistoryKey(scope)) ?? "[]");
    return Array.isArray(value) ? value.filter(isHistoryItem).slice(0, knowledgeHistoryLimit) : [];
  } catch { return []; }
}

export function saveKnowledgeHistory(storage: HistoryStorage, scope: string, items: KnowledgeHistoryItem[]) {
  const kept = items.slice(0, knowledgeHistoryLimit);
  try { storage.setItem(knowledgeHistoryKey(scope), JSON.stringify(kept)); } catch { /* Full storage only costs the history. */ }
  return kept;
}

const citation = /\[(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\]/gu;

/**
 * Splits an answer into text and citation marks: "[1]", "[1, 2]" and "[1、2]" link; a number with no source stays text.
 * The sheet shows plain text, so bold markers the model adds anyway are dropped.
 */
export function answerParts(raw: string, sourceCount: number): AnswerPart[] {
  const answer = raw.replace(/\*\*(?=\S)([^*\n]+?)\*\*/gu, "$1");
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const match of answer.matchAll(citation)) {
    const numbers = match[1].split(/\s*[,，、]\s*/u).map(Number), at = match.index ?? 0;
    if (!numbers.every(n => n >= 1 && n <= sourceCount)) continue;
    if (at > last) parts.push({ text: answer.slice(last, at) });
    parts.push({ cite: numbers });
    last = at + match[0].length;
  }
  if (last < answer.length) parts.push({ text: answer.slice(last) });
  return parts;
}

/** Sources the answer cites come first; the rest fold under「其他相关笔记」. */
export function splitSources(answer: Pick<KnowledgeAnswer, "sources" | "cited">) {
  const cited = new Set(answer.cited);
  return { cited: answer.sources.filter(source => cited.has(source.n)), others: answer.sources.filter(source => !cited.has(source.n)) };
}

/** The note lines opened from a source: the cited lines with 10 lines either side, at most 120 lines. */
export function noteWindow(source: Pick<KnowledgeSource, "startLine" | "endLine">) {
  const start = Math.max(1, source.startLine - noteContext);
  return { start, end: Math.max(start, Math.min(source.endLine + noteContext, start + noteMaxLines - 1)) };
}

export function knowledgeErrorText(error: unknown) {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  switch (code) {
    case "kb_not_configured": return "这台电脑没有配置知识库";
    case "kb_busy": return "上一个问题还在回答，稍等一下再问";
    case "kb_timeout": return "本地模型回答超时了，稍后再试，或者问得具体一点";
    case "kb_model_failed": return "本地模型没有回应，看看电脑上的模型服务开着没有";
    case "kb_search_failed": return "知识库检索服务没有响应";
    case "kb_note_forbidden": return "这篇笔记不在知识库里，不能打开";
    case "kb_note_not_found": return "电脑上找不到这篇笔记了";
  }
  if (status === 404) return "电脑端网关需要更新才能问知识库";
  return error instanceof Error && error.message && !/^HTTP \d+/u.test(error.message) ? error.message : "没能问知识库，请稍后再试";
}
