import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type KnowledgeBaseConfig = {
  searchUrl: string;
  source?: string;
  notePrefix: string;
  modelUrl: string;
  model: string;
  apiKeyFile?: string;
  reasoningEffort: "off" | "low" | "medium";
  k: number;
};

type SearchResult = {
  path: string;
  source?: string;
  title?: string;
  heading?: string;
  start_line: number;
  end_line: number;
  score?: number;
  snippet?: string;
};

type ReadResult = { path: string; start_line: number; end_line: number; text: string };

export type KnowledgeBlock = {
  path: string;
  title: string;
  heading: string;
  startLine: number;
  endLine: number;
  text: string;
  excerpt: string;
};

export const knowledgeSystemPrompt = "你是用户个人知识库的问答助手。只根据下面编号的笔记片段回答，用中文，简洁直接，尽量 300 字以内。每个结论后用 [编号] 标出依据的片段，可以多个。片段里没有答案时，直接说“知识库里没有找到相关内容”，并说明缺什么，不要编造，也不要用片段以外的常识补全。用纯文本回答，不要用 Markdown 符号（比如 ** 和 #），要分点就写「1.」「2.」。";

export function expandConfiguredPath(value: string) {
  return value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
}

function upstreamUrl(base: string, route: string) {
  return `${base.replace(/\/+$/u, "")}${route}`;
}

async function fetchJson<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, redirect: "error" });
    let value: unknown;
    try { value = await response.json(); } catch { value = null; }
    if (!response.ok) throw Object.assign(new Error("upstream_http_error"), { upstreamStatus: response.status });
    return value as T;
  } catch (error) {
    if ((error as { name?: string }).name === "AbortError") throw Object.assign(new Error("upstream_timeout"), { timeout: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function apiKey(config: KnowledgeBaseConfig) {
  if (!config.apiKeyFile) return undefined;
  try {
    const file = expandConfiguredPath(config.apiKeyFile);
    const stat = await fs.stat(file);
    if ((stat.mode & 0o077) !== 0) return undefined;
    const value = (await fs.readFile(file, "utf8")).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export async function searchKnowledge(config: KnowledgeBaseConfig, query: string) {
  return fetchJson<{ results?: SearchResult[] }>(upstreamUrl(config.searchUrl, "/search"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, source: config.source, k: config.k }),
  }, 15_000).then(value => Array.isArray(value.results) ? value.results : []);
}

export async function readKnowledge(config: KnowledgeBaseConfig, notePath: string, start: number, end: number) {
  const url = new URL(upstreamUrl(config.searchUrl, "/read"));
  url.searchParams.set("path", notePath);
  url.searchParams.set("start", String(start));
  url.searchParams.set("end", String(end));
  return fetchJson<ReadResult>(url.toString(), { method: "GET" }, 15_000);
}

export async function knowledgeStatus(config: KnowledgeBaseConfig) {
  try {
    await fetchJson<unknown>(upstreamUrl(config.searchUrl, "/status"), { method: "GET" }, 5_000);
    return true;
  } catch {
    return false;
  }
}

export async function callKnowledgeModel(config: KnowledgeBaseConfig, prompt: string) {
  const key = await apiKey(config);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const result = await fetchJson<{ choices?: Array<{ message?: { content?: unknown } }> }>(upstreamUrl(config.modelUrl, "/chat/completions"), {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: "system", content: knowledgeSystemPrompt }, { role: "user", content: prompt }],
      reasoning_effort: config.reasoningEffort,
      max_tokens: 900,
    }),
  }, 120_000);
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("model_invalid_response");
  return content;
}

/**
 * Joins touching or overlapping chunks of the same note into one block, then orders the blocks by their best search rank,
 * so the 9000-character budget drops the least relevant blocks, not the ones whose path sorts last.
 */
export function mergeSearchResults(results: SearchResult[]) {
  const sorted = results
    .map((item, rank) => ({ ...item, rank }))
    .filter(item => typeof item.path === "string" && Number.isInteger(item.start_line) && Number.isInteger(item.end_line))
    .map(item => ({ ...item, title: item.title || path.basename(item.path).replace(/\.[^.]+$/u, ""), heading: item.heading || "" }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.start_line - b.start_line || a.end_line - b.end_line);
  const merged: Array<SearchResult & { rank: number }> = [];
  for (const item of sorted) {
    const previous = merged.at(-1);
    if (previous && previous.path === item.path && item.start_line <= previous.end_line + 1) {
      previous.end_line = Math.max(previous.end_line, item.end_line);
      previous.rank = Math.min(previous.rank, item.rank);
      if (!previous.heading && item.heading) previous.heading = item.heading;
      continue;
    }
    merged.push({ ...item });
  }
  return merged.sort((a, b) => a.rank - b.rank).map(({ rank: _rank, ...item }) => item);
}

export async function loadKnowledgeBlocks(config: KnowledgeBaseConfig, results: SearchResult[]) {
  const blocks: KnowledgeBlock[] = [];
  let total = 0;
  for (const result of mergeSearchResults(results)) {
    if (total >= 9000) break;
    const read = await readKnowledge(config, result.path, result.start_line, result.end_line);
    if (typeof read?.text !== "string") continue;
    const remaining = 9000 - total;
    const text = read.text.slice(0, Math.min(1500, remaining));
    if (!text.trim()) continue;
    const startLine = Number.isInteger(read.start_line) ? read.start_line : result.start_line;
    // A cut block cites only the lines it kept.
    const endLine = text.length < read.text.length ? startLine + text.split("\n").length - 1 : Number.isInteger(read.end_line) ? read.end_line : result.end_line;
    blocks.push({ path: result.path, title: result.title || path.basename(result.path).replace(/\.[^.]+$/u, ""), heading: result.heading || "", startLine, endLine, text, excerpt: text.slice(0, 300) });
    total += text.length;
  }
  return blocks;
}

export function knowledgePrompt(question: string, blocks: KnowledgeBlock[]) {
  const notes = blocks.map((block, index) => `[${index + 1}] 《${block.title}》› ${block.heading || "正文"}（第 ${block.startLine}-${block.endLine} 行）\n${block.text}`).join("\n\n");
  return `问题：${question}\n\n笔记片段：\n\n${notes}`;
}

export function citedSources(answer: string, count: number) {
  const cited = new Set<number>();
  // "[1]", "[1][2]", "[1, 2]" and "[1、2]" all cite.
  for (const match of answer.matchAll(/\[(\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)\]/gu)) {
    for (const value of match[1].split(/\s*[,，、]\s*/u)) {
      const number = Number(value);
      if (number >= 1 && number <= count) cited.add(number);
    }
  }
  return [...cited].sort((a, b) => a - b);
}
