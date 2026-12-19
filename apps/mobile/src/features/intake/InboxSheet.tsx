import { useEffect, useRef, useState } from "react";
import { useBackLayer } from "../../shared/BackLayers";
import { inboxStateLabel, inboxTime, type InboxItem } from "./inbox";
import { inboxEntryLimits } from "./inboxEntry";

/**
 * In-app「存收件箱」: paste or type a link or text, optionally add a request, save to the current computer's inbox.
 * Below the form,「最近存的」lists recent entries and how far the computer's tools got with them.
 */
export function InboxSheet({ computer, initialText, onSave, onPaste, loadHistory, focusHistory, onClose }: {
  computer: string; initialText: string;
  onSave: (text: string, request: string, signal: AbortSignal) => Promise<void>;
  /** Present only when the installed app can read the clipboard (0.4.8+). */
  onPaste?: () => Promise<string | null>;
  /** `GET /api/inbox`; without it the list is not shown. */
  loadHistory?: (signal: AbortSignal) => Promise<InboxItem[]>;
  /** Opened from「查看」: scroll to the list. */
  focusHistory?: boolean;
  onClose: () => void;
}) {
  const sheet = useRef<HTMLElement | null>(null), action = useRef<AbortController | null>(null);
  const [text, setText] = useState(initialText), [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const historyRef = useRef<HTMLElement | null>(null), historyAction = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<{ items: InboxItem[]; loading: boolean; error: string }>({ items: [], loading: Boolean(loadHistory), error: "" });
  async function refresh() {
    if (!loadHistory) return;
    historyAction.current?.abort();
    const controller = new AbortController(); historyAction.current = controller;
    setHistory(current => ({ ...current, loading: true, error: "" }));
    try {
      const items = await loadHistory(controller.signal);
      if (!controller.signal.aborted) setHistory({ items, loading: false, error: "" });
    } catch (caught) {
      if (!controller.signal.aborted) setHistory(current => ({ ...current, loading: false, error: caught instanceof Error ? caught.message : "没能读取收件箱记录，请重试" }));
    }
  }
  useEffect(() => {
    void refresh();
    return () => historyAction.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the sheet opens; 刷新 reloads
  }, []);
  useEffect(() => { if (focusHistory) historyRef.current?.scrollIntoView({ block: "start" }); }, [focusHistory]);
  useEffect(() => { setText(current => current || initialText); }, [initialText]);
  useEffect(() => {
    const previous = document.activeElement;
    sheet.current?.focus();
    return () => {
      action.current?.abort();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  function close() { action.current?.abort(); onClose(); }
  useBackLayer(true, close, 220);
  async function paste() {
    setError("");
    const value = await onPaste?.().catch(() => null);
    if (value?.trim()) setText(value.trim());
    else setError("剪贴板里没有文字，请长按输入框粘贴");
  }
  async function save() {
    if (action.current || !text.trim()) return;
    const controller = new AbortController(); action.current = controller; setBusy(true); setError("");
    try { await onSave(text, request, controller.signal); }
    catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "没能存进收件箱，请重试"); }
    finally { if (!controller.signal.aborted) { action.current = null; setBusy(false); } }
  }
  return <div className="voice-scrim intake-scrim" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={sheet} tabIndex={-1} className="voice-sheet intake-sheet" role="dialog" aria-modal="true" aria-labelledby="inbox-title" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
    }}>
      <header><strong id="inbox-title">存收件箱</strong></header>
      <p>存到「{computer}」的收件箱，电脑上的脚本会接着处理。只收文字和链接。</p>
      <div className="intake-inbox">
        <label className="intake-request"><span>链接或文字</span>
          <textarea value={text} rows={4} maxLength={inboxEntryLimits.text} disabled={busy} placeholder="长按粘贴链接或文字" onChange={event => setText(event.target.value)} />
        </label>
        {onPaste && <button type="button" className="text-action" disabled={busy} onClick={() => void paste()}>粘贴剪贴板</button>}
        <label className="intake-request"><span>附一句要求（可选）</span>
          <textarea value={request} rows={2} maxLength={1000} disabled={busy} placeholder="比如：照这个给我的课加一节" onChange={event => setRequest(event.target.value)} />
        </label>
      </div>
      <div className="intake-actions">
        <button type="button" className="action-button" disabled={busy || !text.trim()} onClick={() => void save()}>存进收件箱</button>
        <button type="button" className="action-button" onClick={close}>取消</button>
      </div>
      {busy && <p role="status">正在存…</p>}{error && <p role="alert">{error}</p>}
      {loadHistory && <section ref={historyRef} className="inbox-history" aria-labelledby="inbox-history-title">
        <div className="inbox-history-head"><strong id="inbox-history-title">最近存的</strong>
          <button type="button" className="text-action" disabled={history.loading} onClick={() => void refresh()}>刷新</button></div>
        {history.loading && <p role="status">正在读取…</p>}
        {history.error && <p role="alert">{history.error}</p>}
        {!history.loading && !history.error && history.items.length === 0 && <p>这台电脑的收件箱里还没有记录。</p>}
        {history.items.length > 0 && <InboxHistoryList items={history.items} />}
      </section>}
    </section>
  </div>;
}

/** 「最近存的」rows: preview, time, state (and 已建事项卡), the attached request and what the computer reported. */
export function InboxHistoryList({ items, now }: { items: InboxItem[]; now?: Date }) {
  return <ol className="inbox-history-list">{items.map(item => <li key={item.file} className={`inbox-history-item is-${item.state}`}>
    <span className="inbox-history-text">{item.preview || "（没有文字）"}</span>
    <span className="inbox-history-meta">{inboxTime(item.createdAt, now)} · <span className="inbox-history-state">{inboxStateLabel(item)}</span>{item.workItemUid ? " · 已建事项卡" : ""}</span>
    {item.request && <span className="inbox-history-note">要求：{item.request}</span>}
    {item.detail && <span className="inbox-history-note">{item.detail}</span>}
  </li>)}</ol>;
}
