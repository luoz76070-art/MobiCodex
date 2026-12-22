import { Check, ChevronDown, Monitor, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useBackLayer } from "../../shared/BackLayers";
import { apiGet, buildUrl, toFriendlyFetchError } from "./http";
import { profileDisplayName } from "./profiles";
import type { ConnectionCheck, ConnectionProfiles } from "./useConnectionProfiles";

type Props = { manager: ConnectionProfiles; onSelect: (id: string) => Promise<void>; onAdd: () => void };

export function ComputerSwitcher({ manager, onSelect, onAdd }: Props) {
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<{ id: string; online: boolean } | null>(null);
  const { active, recordComputer } = manager;
  const state = !active.token ? "unpaired" : checked?.id !== active.id ? "checking" : checked.online ? "online" : "offline";
  useBackLayer(open, () => setOpen(false), 50);
  useEffect(() => {
    if (!active.token) return;
    const controller = new AbortController();
    void apiGet<ConnectionCheck>(buildUrl(active.endpoint, "/api/connection"), active.token, controller.signal)
      .then(data => { recordComputer(active, data); if (!controller.signal.aborted) setChecked({ id: active.id, online: Boolean(data?.ok && data.authenticated) }); })
      .catch(() => { if (!controller.signal.aborted) setChecked({ id: active.id, online: false }); });
    return () => controller.abort();
    // Updating the display name must not restart the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id, active.endpoint, active.token, recordComputer]);
  return <>
    <button type="button" className="computer-switch" aria-label={`电脑：${profileDisplayName(active)}，点按切换`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <span className="computer-switch-name"><strong>{profileDisplayName(active)}</strong><ChevronDown size={16} aria-hidden="true" /></span>
      <small className={`computer-switch-state ${state}`}>{{ unpaired: "还没有配对", checking: "正在连接…", online: "已连接", offline: "连不上" }[state]}</small>
    </button>
    {open && createPortal(<ComputerSheet manager={manager} onSelect={onSelect} onAdd={onAdd} close={() => setOpen(false)} />, document.body)}
  </>;
}

function ComputerSheet({ manager, onSelect, onAdd, close }: Props & { close: () => void }) {
  const [status, setStatus] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Snapshot once per opening. Saving a newly discovered name changes manager.profiles.
  const [sources] = useState(manager.profiles);
  const { recordComputer } = manager;
  useEffect(() => {
    const cleanups = sources.map(profile => {
      const controller = new AbortController();
      const finish = (online: boolean) => {
        if (controller.signal.aborted) return;
        window.clearTimeout(timer);
        setStatus(previous => ({ ...previous, [profile.id]: online ? "在线" : "离线" }));
      };
      const timer = window.setTimeout(() => { finish(false); controller.abort(); }, 3000);
      if (!profile.token.trim()) finish(false);
      else void apiGet<ConnectionCheck>(buildUrl(profile.endpoint, "/api/connection"), profile.token, controller.signal)
        .then(data => {
          if (controller.signal.aborted) return;
          finish(data?.ok && data.authenticated);
          recordComputer(profile, data);
        }).catch(() => finish(false));
      return () => { window.clearTimeout(timer); controller.abort(); };
    });
    return () => cleanups.forEach(cleanup => cleanup());
  }, [sources, recordComputer]);
  async function select(id: string) {
    if (id === manager.active.id) { close(); return; }
    setBusy(true);
    try { await onSelect(id); close(); }
    catch (caught) { setError(toFriendlyFetchError(caught)); setBusy(false); }
  }
  return <div className="voice-scrim" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="voice-sheet page-sheet" role="dialog" aria-modal="true" aria-label="选择电脑">
      <header><strong>选择电脑</strong><button className="icon-button" aria-label="关闭" onClick={close}><X size={18} /></button></header>
      <div className="page-card">{manager.profiles.map(profile => <button type="button" key={profile.id} className="page-row computer-option" disabled={busy}
        aria-pressed={profile.id === manager.active.id} onClick={() => void select(profile.id)}>
        <Monitor size={20} aria-hidden="true" />
        <span className="page-row-main"><strong>{profileDisplayName(profile)}</strong><small className={`computer-state${status[profile.id] === "在线" ? " online" : ""}`}>{status[profile.id] ?? "检测中"}</small></span>
        {profile.id === manager.active.id && <Check size={20} aria-label="当前电脑" />}
      </button>)}</div>
      {error && <p className="page-note error" role="alert">{error}</p>}
      <div className="page-card"><button type="button" className="page-row computer-option" disabled={busy} onClick={() => { close(); onAdd(); }}><Plus size={20} aria-hidden="true" />添加电脑</button></div>
    </section>
  </div>;
}
