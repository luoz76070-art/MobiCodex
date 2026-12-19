import { useEffect, useRef, useState } from "react";
import { useBackLayer } from "../../shared/BackLayers";
import { inboxEntryLimits } from "./inboxEntry";

/** In-app「存收件箱」: paste or type a link or text, optionally add a request, save to the current computer's inbox. */
export function InboxSheet({ computer, initialText, onSave, onPaste, onClose }: {
  computer: string; initialText: string;
  onSave: (text: string, request: string, signal: AbortSignal) => Promise<void>;
  /** Present only when the installed app can read the clipboard (0.4.8+). */
  onPaste?: () => Promise<string | null>;
  onClose: () => void;
}) {
  const sheet = useRef<HTMLElement | null>(null), action = useRef<AbortController | null>(null);
  const [text, setText] = useState(initialText), [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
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
    </section>
  </div>;
}
