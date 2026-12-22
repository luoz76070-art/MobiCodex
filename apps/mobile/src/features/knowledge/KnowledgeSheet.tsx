import { useEffect, useRef, useState } from "react";
import { ArrowUp, History, MoreHorizontal } from "lucide-react";
import { useBackLayer } from "../../shared/BackLayers";
import { BottomSheet, FullPage, Page, PageCard, PageRow } from "../../shared/Page";
import { apiGet, apiPost, buildUrl } from "../connection/http";
import { inboxListTime, inboxTime } from "../intake/inbox";
import { answerParts, knowledgeErrorText, loadKnowledgeHistory, noteWindow, saveKnowledgeHistory, splitSources,
  type KnowledgeAnswer, type KnowledgeHistoryItem, type KnowledgeNote, type KnowledgeSource } from "./knowledge";

/**
 * 「问知识库」: the local model on the current computer answers only from the notes it finds and marks each claim with [n].
 * Tapping a mark or a source card opens the note around the cited lines. The last 20 questions stay on this phone, per computer.
 */
export function KnowledgeSheet({ computer, endpoint, token, scope, onClose }: {
  computer: string; endpoint: string; token: string; scope: string; onClose: () => void;
}) {
  const action = useRef<AbortController | null>(null), noteAction = useRef<AbortController | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [history, setHistory] = useState<KnowledgeHistoryItem[]>(() => loadKnowledgeHistory(localStorage, scope));
  const [current, setCurrent] = useState<KnowledgeHistoryItem | null>(null);
  const [note, setNote] = useState<{ source: KnowledgeSource; note?: KnowledgeNote; error?: string } | null>(null);
  const [asked, setAsked] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false), [opened, setOpened] = useState<KnowledgeHistoryItem | null>(null);
  useEffect(() => () => { action.current?.abort(); noteAction.current?.abort(); }, []);
  function closeNote() { noteAction.current?.abort(); setNote(null); }
  useBackLayer(true, onClose, 220);
  useBackLayer(historyOpen, () => setHistoryOpen(false), 222);
  useBackLayer(Boolean(opened), () => setOpened(null), 224);
  useBackLayer(Boolean(note), closeNote, 225);
  async function ask() {
    const value = question.trim();
    if (!value || action.current) return;
    const controller = new AbortController(); action.current = controller; setBusy(true); setError(""); setAsked(value); setQuestion("");
    try {
      const answer = await apiPost<KnowledgeAnswer>(buildUrl(endpoint, "/api/kb/ask"), token, { question: value }, controller.signal);
      if (controller.signal.aborted) return;
      const item: KnowledgeHistoryItem = { ...answer, question: value, askedAt: new Date().toISOString() };
      setCurrent(item);
      setHistory(previous => saveKnowledgeHistory(localStorage, scope, [item, ...previous]));
    } catch (caught) {
      // The question goes back into the box so a retry does not need retyping.
      if (!controller.signal.aborted) { setError(knowledgeErrorText(caught)); setQuestion(text => text || value); }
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
    setOpened(null);
  }
  const sources = current ? splitSources(current) : null;
  const shownQuestion = busy ? asked : current?.question;
  return <FullPage label="问知识库" onClose={onClose}>
    {historyOpen ? <Page title="最近问过" subtitle="点一条看当时的回答" onBack={() => setHistoryOpen(false)}>
      {history.length === 0 ? <p className="page-empty">还没有问过。</p> : <PageCard><ol className="page-items">{history.map((item, index) => <li key={`${item.askedAt}:${index}`} className="page-item">
        <button type="button" className="page-item-main" onClick={() => { setCurrent(item); setError(""); setHistoryOpen(false); }}>
          <span className="page-item-text"><strong>{item.question}</strong><small>{item.cited.length ? `引用 ${item.cited.length} 处` : "没有引用"}</small></span>
          <time dateTime={item.askedAt}>{inboxListTime(item.askedAt)}</time>
        </button>
        <button type="button" className="icon-button" aria-label={`更多：${item.question}`} onClick={() => setOpened(item)}><MoreHorizontal size={20} aria-hidden="true" /></button>
      </li>)}</ol></PageCard>}
    </Page> : <Page title="问知识库" subtitle={`只根据「${computer}」上的笔记回答`} onBack={onClose}
      action={history.length > 0 && <button type="button" className="icon-button" aria-label="最近问过" onClick={() => setHistoryOpen(true)}><History size={22} aria-hidden="true" /></button>}
      footer={<form className="knowledge-composer" onSubmit={event => { event.preventDefault(); void ask(); }}>
        <textarea aria-label="想问什么" value={question} rows={1} maxLength={500} disabled={busy} placeholder={current ? "再问一个问题" : "比如：SVM 的核函数怎么选"} onChange={event => setQuestion(event.target.value)} />
        <button type="submit" aria-label="提问" disabled={busy || !question.trim()}><ArrowUp size={20} aria-hidden="true" /></button>
      </form>}>
      {shownQuestion && <p className="knowledge-question">{shownQuestion}</p>}
      {busy && <p className="page-note" role="status">正在查知识库，本地模型回答要半分钟左右…</p>}
      {error && <p className="page-note error" role="alert">{error}</p>}
      {!busy && !current && !error && <p className="page-empty">每句回答后面都标出处，点编号能看到原文。</p>}
      {!busy && current && sources && <article className="knowledge-answer" aria-label="回答">
        <p className="knowledge-answer-text">{answerParts(current.answer, current.sources.length).map((part, index) => "text" in part
          ? <span key={index}>{part.text}</span>
          : <span key={index} className="knowledge-cite">{part.cite.map(n => <button type="button" key={n} aria-label={`看出处 ${n}`}
            onClick={() => { const source = current.sources.find(item => item.n === n); if (source) void openSource(source); }}>{n}</button>)}</span>)}</p>
        <p className="knowledge-meta">{inboxTime(current.askedAt)} · 用时 {Math.max(1, Math.round(current.elapsedMs / 1000))} 秒</p>
        {sources.cited.length > 0 && <><div className="page-group-title"><h2>出处</h2></div>
          <SourceList sources={sources.cited} onOpen={source => void openSource(source)} /></>}
        {sources.others.length > 0 && <details className="knowledge-others"><summary>其他相关笔记（{sources.others.length}）</summary>
          <SourceList sources={sources.others} onOpen={source => void openSource(source)} /></details>}
      </article>}
    </Page>}
    {opened && <BottomSheet title={opened.question} subtitle={`${inboxTime(opened.askedAt)} · ${opened.cited.length ? `引用 ${opened.cited.length} 处` : "没有引用"}`} onClose={() => setOpened(null)}>
      <button type="button" className="page-button danger wide" onClick={() => remove(opened)}>删除这条</button>
      <p className="page-note">只删除这台手机上的问答记录，笔记不受影响。</p>
    </BottomSheet>}
    {note && <NoteView source={note.source} note={note.note} error={note.error} onClose={closeNote} />}
  </FullPage>;
}

function SourceList({ sources, onOpen }: { sources: KnowledgeSource[]; onOpen: (source: KnowledgeSource) => void }) {
  return <PageCard>{sources.map(source => <PageRow key={source.n} className="knowledge-source" icon={<span className="knowledge-source-number">{source.n}</span>} onClick={() => onOpen(source)}>
    <strong>{source.title}</strong>
    <small>{source.heading || "正文"} · 第 {source.startLine}–{source.endLine} 行</small>
    <small className="knowledge-excerpt">{source.excerpt}</small>
  </PageRow>)}</PageCard>;
}

/** The note around a cited block, cited lines highlighted and scrolled into view. */
function NoteView({ source, note, error, onClose }: { source: KnowledgeSource; note?: KnowledgeNote; error?: string; onClose: () => void }) {
  const first = useRef<HTMLSpanElement | null>(null);
  useEffect(() => { first.current?.scrollIntoView({ block: "center" }); }, [note]);
  return <BottomSheet title={source.title} subtitle={`${source.heading || "正文"} · 第 ${source.startLine}–${source.endLine} 行`} onClose={onClose}>
    {!note && !error && <p className="page-note" role="status">正在打开笔记…</p>}
    {error && <p className="page-note error" role="alert">{error}</p>}
    {note && <pre className="knowledge-note-text">{note.text.split("\n").map((line, index) => {
      const number = note.startLine + index, cited = number >= source.startLine && number <= source.endLine;
      return <span key={index} ref={cited && number === Math.max(source.startLine, note.startLine) ? first : undefined}
        className={`knowledge-note-line${cited ? " is-cited" : ""}`}>{line}{"\n"}</span>;
    })}</pre>}
    <button type="button" className="page-button quiet wide" onClick={onClose}>关闭</button>
  </BottomSheet>;
}
