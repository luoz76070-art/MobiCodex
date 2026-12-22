import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CircleAlert, Clipboard, Clock, MessageSquare, MoreHorizontal, RefreshCw } from "lucide-react";
import { useBackLayer } from "../../shared/BackLayers";
import { BottomSheet, FullPage, Page, PageCard, PageRow } from "../../shared/Page";
import { inboxDeleteConsequence, inboxDeletedMessage, inboxListTime, inboxStateLabel, inboxTime, type InboxDeleted, type InboxItem } from "./inbox";
import { inboxEntryLimits } from "./inboxEntry";

/**
 * 「收件箱」page: paste or type a link or text, optionally add a request, save to the current computer's inbox.
 * 「最近存的」lists recent entries and how far the computer's tools got with them; a row or its ⋯ opens details and 删除这条.
 */
export function InboxSheet({ computer, initialText, onSave, onPaste, loadHistory, onDelete, focusHistory, notice, onWithdraw, onClose }: {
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
  /** Result of the last save or 撤回; a new one also reloads the list. */
  notice?: { text: string; error: boolean } | null;
  onWithdraw?: () => void;
  onClose: () => void;
}) {
  const action = useRef<AbortController | null>(null);
  const [text, setText] = useState(initialText), [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const historyRef = useRef<HTMLElement | null>(null), historyAction = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<{ items: InboxItem[]; loading: boolean; error: string }>({ items: [], loading: Boolean(loadHistory), error: "" });
  const removeAction = useRef<AbortController | null>(null);
  const [opened, setOpened] = useState<InboxItem | null>(null);
  const [removal, setRemoval] = useState<{ file: string | null; text: string; error: boolean }>({ file: null, text: "", error: false });
  async function remove(item: InboxItem) {
    if (!onDelete || removeAction.current) return;
    const controller = new AbortController(); removeAction.current = controller;
    setRemoval({ file: item.file, text: "", error: false });
    try {
      const result = await onDelete(item.file, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(current => ({ ...current, items: current.items.filter(row => row.file !== item.file) }));
      setOpened(null); setRemoval({ file: null, text: inboxDeletedMessage(result), error: false });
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
    return () => { action.current?.abort(); historyAction.current?.abort(); removeAction.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the page opens; 刷新 and a new notice reload
  }, []);
  useEffect(() => {
    if (notice && !notice.error) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new save or 撤回 changes the list
  }, [notice]);
  useEffect(() => { if (focusHistory) historyRef.current?.scrollIntoView({ block: "start" }); }, [focusHistory]);
  useEffect(() => { setText(current => current || initialText); }, [initialText]);
  function close() { action.current?.abort(); onClose(); }
  function closeDetails() { setOpened(null); setRemoval(current => current.file ? current : { file: null, text: "", error: false }); }
  useBackLayer(true, close, 220);
  useBackLayer(Boolean(opened), closeDetails, 225);
  async function paste() {
    setError("");
    const value = await onPaste?.().catch(() => null);
    if (value?.trim()) setText(value.trim());
    else setError("剪贴板里没有文字，请长按输入框粘贴");
  }
  async function save() {
    if (action.current || !text.trim()) return;
    const controller = new AbortController(); action.current = controller; setBusy(true); setError("");
    try {
      await onSave(text, request, controller.signal);
      if (!controller.signal.aborted) { setText(""); setRequest(""); }
    }
    catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "没能存进收件箱，请重试"); }
    finally { if (!controller.signal.aborted) { action.current = null; setBusy(false); } }
  }
  const loading = history.loading;
  return <FullPage label="收件箱" onClose={close}>
    <Page title="收件箱" subtitle={`存到「${computer}」，电脑会接着处理`} onBack={close}
      action={loadHistory && <button type="button" className="icon-button" aria-label="刷新收件箱" disabled={loading} onClick={() => void refresh()}><RefreshCw size={20} className={loading ? "spin" : undefined} aria-hidden="true" /></button>}
      footer={notice && <div className={`page-toast${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}><span>{notice.text}</span>
        {onWithdraw && <button type="button" onClick={onWithdraw}>撤回</button>}</div>}>
      <PageCard>
        <textarea className="inbox-text" aria-label="链接或文字" value={text} rows={3} maxLength={inboxEntryLimits.text} disabled={busy} placeholder="长按粘贴链接或文字" onChange={event => setText(event.target.value)} />
        {onPaste && <PageRow icon={<Clipboard size={18} />} disabled={busy} trailing={null} onClick={() => void paste()}>粘贴剪贴板里的内容</PageRow>}
        <label className="page-row inbox-request"><span className="page-row-icon" aria-hidden="true"><MessageSquare size={18} /></span>
          <textarea aria-label="附一句要求（可选）" value={request} rows={1} maxLength={inboxEntryLimits.request} disabled={busy} placeholder="附一句要求，比如：照这个加一节（可不填）" onChange={event => setRequest(event.target.value)} /></label>
        <div className="inbox-save"><button type="button" className="page-button wide" disabled={busy || !text.trim()} onClick={() => void save()}>{busy ? "正在存…" : "存进收件箱"}</button></div>
      </PageCard>
      {error && <p className="page-note error" role="alert">{error}</p>}
      {loadHistory && <section ref={historyRef} className="inbox-history" aria-labelledby="inbox-history-title">
        <div className="page-group-title"><h2 id="inbox-history-title">最近存的</h2></div>
        {removal.text && !opened && <p className={`page-note${removal.error ? " error" : ""}`} role={removal.error ? "alert" : "status"}>{removal.text}</p>}
        {history.error && <p className="page-note error" role="alert">{history.error}</p>}
        {loading && history.items.length === 0 && <p className="page-empty" role="status">正在读取…</p>}
        {!loading && !history.error && history.items.length === 0 && <p className="page-empty">这台电脑的收件箱里还没有记录。</p>}
        {history.items.length > 0 && <InboxHistoryList items={history.items} onOpen={setOpened} />}
      </section>}
    </Page>
    {opened && <InboxDetails item={opened} onDelete={onDelete ? () => void remove(opened) : undefined} deleting={removal.file === opened.file} error={removal.error ? removal.text : ""} onClose={closeDetails} />}
  </FullPage>;
}

const itemTitle = (item: InboxItem) => item.preview || "（没有文字）";

function StateIcon({ state }: { state: InboxItem["state"] }) {
  if (state === "processing") return <span className="running-ring" />;
  if (state === "done") return <Check size={18} />;
  if (state === "failed") return <CircleAlert size={18} />;
  if (state === "forwarded" || state === "moved") return <ArrowRight size={18} />;
  return <Clock size={18} />;
}

/** 「最近存的」rows: state, text, what the computer reported (or the request while it waits) and time. */
export function InboxHistoryList({ items, now, onOpen }: { items: InboxItem[]; now?: Date; onOpen: (item: InboxItem) => void }) {
  return <PageCard><ol className="page-items">{items.map(item => <li key={item.file} className={`page-item is-${item.state}`}>
    <button type="button" className="page-item-main" onClick={() => onOpen(item)}>
      <span className="page-item-icon" aria-hidden="true"><StateIcon state={item.state} /></span>
      <span className="page-item-text"><strong>{itemTitle(item)}</strong>
        <small>{[inboxStateLabel(item), item.detail || (item.request && `要求：${item.request}`), item.workItemUid && "已建事项卡"].filter(Boolean).join(" · ")}</small></span>
      <time dateTime={item.createdAt}>{inboxListTime(item.createdAt, now)}</time>
    </button>
    <button type="button" className="icon-button" aria-label={`更多：${itemTitle(item)}`} onClick={() => onOpen(item)}><MoreHorizontal size={20} aria-hidden="true" /></button>
  </li>)}</ol></PageCard>;
}

/** One entry in full, with 删除这条 and what it does. Without `onDelete` (old gateway) there is no button. */
export function InboxDetails({ item, now, onDelete, deleting, error, onClose }: { item: InboxItem; now?: Date; onDelete?: () => void; deleting: boolean; error: string; onClose: () => void }) {
  return <BottomSheet title={itemTitle(item)} onClose={onClose}>
    <dl className="page-facts">
      <div><dt>状态</dt><dd>{inboxStateLabel(item)}</dd></div>
      {item.detail && <div><dt>结果</dt><dd>{item.detail}</dd></div>}
      {item.request && <div><dt>要求</dt><dd>{item.request}</dd></div>}
      {item.workItemUid && <div><dt>事项</dt><dd>已建事项卡，在「事项」里看</dd></div>}
      <div><dt>存入</dt><dd>{inboxTime(item.createdAt, now)}</dd></div>
    </dl>
    {error && <p className="page-note error" role="alert">{error}</p>}
    {onDelete ? <><button type="button" className="page-button danger wide" disabled={deleting} onClick={onDelete}>{deleting ? "正在删除…" : "删除这条"}</button>
      <p className="page-note">{inboxDeleteConsequence(item)}</p></>
      : <button type="button" className="page-button quiet wide" onClick={onClose}>关闭</button>}
  </BottomSheet>;
}
