import { useEffect, useRef, useState } from "react";
import { useBackLayer } from "../../shared/BackLayers";
import { inboxDeletedMessage, inboxDeleteQuestion, inboxStateLabel, inboxTime, type InboxDeleted, type InboxItem } from "./inbox";
import { inboxEntryLimits } from "./inboxEntry";
import { Page, PageCard } from "../../shared/Page";

/**
 * In-app「存收件箱」: paste or type a link or text, optionally add a request, save to the current computer's inbox.
 * Below the form,「最近存的」lists recent entries and how far the computer's tools got with them; each can be deleted.
 */
export function InboxSheet({ computer, initialText, onSave, onPaste, loadHistory, onDelete, focusHistory, onClose }: {
  computer: string; initialText: string;
  onSave: (text: string, request: string, signal: AbortSignal) => Promise<void>;
  /** Present only when the installed app can read the clipboard (0.4.8+). */
  onPaste?: () => Promise<string | null>;
  /** `GET /api/inbox`; without it the list is not shown. */
  loadHistory?: (signal: AbortSignal) => Promise<InboxItem[]>;
  /** `DELETE /api/inbox/:file`; without it rows have no 删除. */
  onDelete?: (file: string, signal: AbortSignal) => Promise<InboxDeleted>;
  /** Opened from「查看」: scroll to the list. */
  focusHistory?: boolean;
  onClose: () => void;
}) {
  const sheet = useRef<HTMLElement | null>(null), action = useRef<AbortController | null>(null);
  const [text, setText] = useState(initialText), [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const historyRef = useRef<HTMLElement | null>(null), historyAction = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<{ items: InboxItem[]; loading: boolean; error: string }>({ items: [], loading: Boolean(loadHistory), error: "" });
  const removeAction = useRef<AbortController | null>(null);
  const [removal, setRemoval] = useState<{ file: string | null; text: string; error: boolean }>({ file: null, text: "", error: false });
  const [selected, setSelected] = useState<InboxItem | null>(null);
  async function remove(item: InboxItem) {
    if (!onDelete || removeAction.current) return;
    const controller = new AbortController(); removeAction.current = controller;
    setRemoval({ file: item.file, text: "", error: false });
    try {
      const result = await onDelete(item.file, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(current => ({ ...current, items: current.items.filter(row => row.file !== item.file) }));
      setRemoval({ file: null, text: inboxDeletedMessage(result), error: false });
    } catch (caught) {
      if (!controller.signal.aborted) setRemoval({ file: null, text: caught instanceof Error ? caught.message : "没能删除，请重试", error: true });
    } finally { if (removeAction.current === controller) removeAction.current = null; }
  }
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
    return () => { historyAction.current?.abort(); removeAction.current?.abort(); };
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
      <Page title="收件箱" subtitle={`存到「${computer}」`} onClose={close} className="intake-page">
      <p id="inbox-title">电脑上的脚本会接着处理，只收文字和链接。</p>
      <PageCard>
        <label className="intake-request"><span>链接或文字</span>
          <textarea value={text} rows={4} maxLength={inboxEntryLimits.text} disabled={busy} placeholder="长按粘贴链接或文字" onChange={event => setText(event.target.value)} />
        </label>
        {onPaste && <button type="button" className="text-action" disabled={busy} onClick={() => void paste()}>粘贴剪贴板</button>}
        <label className="intake-request"><span>附一句要求（可选）</span>
          <textarea value={request} rows={2} maxLength={1000} disabled={busy} placeholder="比如：照这个给我的课加一节" onChange={event => setRequest(event.target.value)} />
        </label>
      </PageCard>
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
        {removal.text && <p role={removal.error ? "alert" : "status"}>{removal.text}</p>}
        {history.items.length > 0 && <InboxHistoryList items={history.items} onOpen={setSelected} onDelete={onDelete ? item => void remove(item) : undefined} deleting={removal.file} />}
      </section>}
      </Page>
      {selected && <div className="inbox-detail-scrim" role="presentation" onClick={event => { if (event.target === event.currentTarget) setSelected(null); }}>
        <section className="inbox-detail" role="dialog" aria-modal="true" aria-labelledby="inbox-detail-title">
          <header><strong id="inbox-detail-title">收件箱详情</strong><button type="button" className="icon-button" onClick={() => setSelected(null)} aria-label="关闭详情">×</button></header>
          <p>{selected.preview || "（没有文字）"}</p>
          {selected.request && <p>要求：{selected.request}</p>}
          <p className="inbox-delete-consequence">{inboxDeleteQuestion(selected)}</p>
          {onDelete && <button type="button" className="action-button danger" disabled={Boolean(removal.file)} onClick={() => void remove(selected)}>{removal.file === selected.file ? "正在删除…" : "删除这条"}</button>}
        </section>
      </div>}
    </section>
  </div>;
}

/** 「最近存的」rows: preview, time, state (and 已建事项卡), the attached request, what the computer reported and 删除. */
export function InboxHistoryList({ items, now, onOpen, onDelete, deleting }: { items: InboxItem[]; now?: Date; onOpen?: (item: InboxItem) => void; onDelete?: (item: InboxItem) => void; deleting?: string | null }) {
  return <ol className="inbox-history-list">{items.map(item => <li key={item.file} className={`inbox-history-item is-${item.state}`}>
    <button type="button" className="inbox-history-open" onClick={() => onOpen?.(item)}><span className="inbox-history-text">{item.preview || "（没有文字）"}</span>
    <span className="inbox-history-meta">{inboxTime(item.createdAt, now)} · <span className="inbox-history-state">{inboxStateLabel(item)}</span>{item.workItemUid ? " · 已建事项卡" : ""}</span>
    {item.request && <span className="inbox-history-note">要求：{item.request}</span>}
    {item.detail && <span className="inbox-history-note">{item.detail}</span>}
    </button>
    {onOpen && <button type="button" className="text-action inbox-history-more" aria-label={`更多：${item.preview || "没有文字的一条"}`} onClick={() => onOpen(item)}>⋯</button>}
    {onDelete && <button type="button" className="text-action inbox-history-delete" disabled={Boolean(deleting)} aria-label={`删除：${item.preview || "没有文字的一条"}`} onClick={() => onDelete(item)}>删除</button>}
  </li>)}</ol>;
}
