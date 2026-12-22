import { useEffect, useRef, useState } from "react";
import { useBackLayer } from "../../shared/BackLayers";
import { apiGet, apiPost, buildUrl } from "../connection/http";
import { inboxTime } from "../intake/inbox";
import { Page } from "../../shared/Page";
import { answerParts, knowledgeErrorText, loadKnowledgeHistory, noteWindow, saveKnowledgeHistory, splitSources,
  type KnowledgeAnswer, type KnowledgeHistoryItem, type KnowledgeNote, type KnowledgeSource } from "./knowledge";

/**
 * 「问知识库」: the local model on the current computer answers only from the notes it finds and marks each claim with [n].
 * Tapping a mark or a source card opens the note around the cited lines. The last 20 questions stay on this phone, per computer.
 */
export function KnowledgeSheet({ computer, endpoint, token, scope, onClose }: {
  computer: string; endpoint: string; token: string; scope: string; onClose: () => void;
}) {
  const sheet = useRef<HTMLElement | null>(null), action = useRef<AbortController | null>(null), noteAction = useRef<AbortController | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [history, setHistory] = useState<KnowledgeHistoryItem[]>(() => loadKnowledgeHistory(localStorage, scope));
  const [current, setCurrent] = useState<KnowledgeHistoryItem | null>(null);
  const [note, setNote] = useState<{ source: KnowledgeSource; note?: KnowledgeNote; error?: string } | null>(null);
  useEffect(() => {
    const previous = document.activeElement;
    sheet.current?.focus();
    return () => {
      action.current?.abort(); noteAction.current?.abort();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  function closeNote() { noteAction.current?.abort(); setNote(null); }
  useBackLayer(true, onClose, 220);
  useBackLayer(Boolean(note), closeNote, 225);
  async function ask() {
    const value = question.trim();
    if (!value || action.current) return;
    const controller = new AbortController(); action.current = controller; setBusy(true); setError("");
    try {
      const answer = await apiPost<KnowledgeAnswer>(buildUrl(endpoint, "/api/kb/ask"), token, { question: value }, controller.signal);
      if (controller.signal.aborted) return;
      const item: KnowledgeHistoryItem = { ...answer, question: value, askedAt: new Date().toISOString() };
      setCurrent(item); setQuestion("");
      setHistory(previous => saveKnowledgeHistory(localStorage, scope, [item, ...previous]));
    } catch (caught) {
      if (!controller.signal.aborted) setError(knowledgeErrorText(caught));
    } finally { if (action.current === controller) { action.current = null; setBusy(false); } }
  }
  async function openSource(source: KnowledgeSource) {
    noteAction.current?.abort();
    const controller = new AbortController(); noteAction.current = controller;
    setNote({ source });
    const { start, end } = noteWindow(source);
    try {
      const result = await apiGet<KnowledgeNote>(buildUrl(endpoint, `/api/kb/note?path=${encodeURIComponent(source.path)}&start=${start}&end=${end}`), token, controller.signal);
      if (!controller.signal.aborted) setNote({ source, note: result });
    } catch (caught) {
      if (!controller.signal.aborted) setNote({ source, error: knowledgeErrorText(caught) });
    }
  }
  function remove(item: KnowledgeHistoryItem) {
    setHistory(previous => saveKnowledgeHistory(localStorage, scope, previous.filter(row => row !== item)));
    if (current === item) setCurrent(null);
  }
  const sources = current ? splitSources(current) : null;
  return <div className="voice-scrim intake-scrim" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={sheet} tabIndex={-1} className="voice-sheet intake-sheet knowledge-sheet" role="dialog" aria-modal="true" aria-labelledby="knowledge-title" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); if (note) closeNote(); else onClose(); }
    }}>
      <Page title="问知识库" subtitle={`只根据「${computer}」的笔记回答`} onClose={onClose} className="knowledge-page">
      <p id="knowledge-title">每句回答后面会标出处。</p>
      <label className="intake-request"><span>想问什么</span>
        <textarea value={question} rows={3} maxLength={500} disabled={busy} placeholder="比如：SVM 的核函数怎么选" onChange={event => setQuestion(event.target.value)} />
      </label>
      <div className="intake-actions">
        <button type="button" className="action-button" disabled={busy || !question.trim()} onClick={() => void ask()}>{busy ? "正在查…" : "提问"}</button>
        <button type="button" className="action-button" onClick={onClose}>关闭</button>
      </div>
      {busy && <p role="status">正在查知识库，本地模型回答要半分钟左右…</p>}
      {error && <p role="alert">{error}</p>}
      {current && sources && <article className="knowledge-answer" aria-label="回答">
        <p className="knowledge-question">问：{current.question}</p>
        <p className="knowledge-answer-text">{answerParts(current.answer, current.sources.length).map((part, index) => "text" in part
          ? <span key={index}>{part.text}</span>
          : <sup key={index} className="knowledge-cite">{part.cite.map(n => <button type="button" key={n} aria-label={`看出处 ${n}`}
            onClick={() => { const source = current.sources.find(item => item.n === n); if (source) void openSource(source); }}>{n}</button>)}</sup>)}</p>
        <p className="knowledge-meta">{inboxTime(current.askedAt)} · 用时 {Math.max(1, Math.round(current.elapsedMs / 1000))} 秒</p>
        {sources.cited.length > 0 && <SourceList sources={sources.cited} cited onOpen={source => void openSource(source)} />}
        {sources.others.length > 0 && <details className="knowledge-others"><summary>其他相关笔记（{sources.others.length}）</summary>
          <SourceList sources={sources.others} onOpen={source => void openSource(source)} /></details>}
      </article>}
      {history.length > 0 && <section className="inbox-history" aria-labelledby="knowledge-history-title">
        <div className="inbox-history-head"><strong id="knowledge-history-title">最近问过</strong></div>
        <ol className="inbox-history-list">{history.map((item, index) => <li key={`${item.askedAt}:${index}`} className="inbox-history-item">
          <button type="button" className="knowledge-history-question" aria-current={item === current ? "true" : undefined}
            onClick={() => { setCurrent(item); setError(""); }}>{item.question}</button>
          <span className="inbox-history-meta">{inboxTime(item.askedAt)} · {item.cited.length ? `引用 ${item.cited.length} 处` : "没有引用"}</span>
          <button type="button" className="text-action inbox-history-delete" aria-label={`删除这条问答：${item.question}`} onClick={() => remove(item)}>删除</button>
        </li>)}</ol>
      </section>}
      </Page>
    </section>
    {note && <NoteView source={note.source} note={note.note} error={note.error} onClose={closeNote} />}
  </div>;
}

function SourceList({ sources, cited, onOpen }: { sources: KnowledgeSource[]; cited?: boolean; onOpen: (source: KnowledgeSource) => void }) {
  return <ol className="knowledge-sources">{sources.map(source => <li key={source.n}>
    <button type="button" className={`knowledge-source${cited ? " is-cited" : ""}`} onClick={() => onOpen(source)}>
      <strong>[{source.n}] {source.title}</strong>
      <span className="knowledge-meta">{source.heading || "正文"} · 第 {source.startLine}–{source.endLine} 行</span>
      <span className="knowledge-excerpt">{source.excerpt}</span>
    </button>
  </li>)}</ol>;
}

/** The note around a cited block, cited lines highlighted and scrolled into view. */
function NoteView({ source, note, error, onClose }: { source: KnowledgeSource; note?: KnowledgeNote; error?: string; onClose: () => void }) {
  const first = useRef<HTMLSpanElement | null>(null);
  useEffect(() => { first.current?.scrollIntoView({ block: "center" }); }, [note]);
  return <div className="voice-scrim intake-scrim knowledge-note-scrim" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="voice-sheet knowledge-note" role="dialog" aria-modal="true" aria-labelledby="knowledge-note-title">
      <header><strong id="knowledge-note-title">{source.title}</strong><button type="button" className="text-action" onClick={onClose}>关闭</button></header>
      <p className="knowledge-meta">{source.heading || "正文"} · 第 {source.startLine}–{source.endLine} 行</p>
      {!note && !error && <p role="status">正在打开笔记…</p>}
      {error && <p role="alert">{error}</p>}
      {note && <pre className="knowledge-note-text">{note.text.split("\n").map((line, index) => {
        const number = note.startLine + index, cited = number >= source.startLine && number <= source.endLine;
        return <span key={index} ref={cited && number === Math.max(source.startLine, note.startLine) ? first : undefined}
          className={`knowledge-note-line${cited ? " is-cited" : ""}`}>{line}{"\n"}</span>;
      })}</pre>}
    </section>
  </div>;
}
