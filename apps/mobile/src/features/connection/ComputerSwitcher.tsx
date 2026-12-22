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
  const { active, recordComputer } = manager;
  useBackLayer(open, () => setOpen(false), 50);
  useEffect(() => {
    if (!active.token) return;
    const controller = new AbortController();
    void apiGet<ConnectionCheck>(buildUrl(active.endpoint, "/api/connection"), active.token, controller.signal)
      .then(data => recordComputer(active, data)).catch(() => undefined);
    return () => controller.abort();
    // Updating the display name must not restart the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id, active.endpoint, active.token, recordComputer]);
  return <>
    <button type="button" className="computer-switch" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Monitor size={17} /><span>电脑：{profileDisplayName(active)}</span><ChevronDown size={16} />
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
    <section className="voice-sheet" role="dialog" aria-modal="true" aria-label="选择电脑">
      <header><strong>选择电脑</strong><button className="icon-button" aria-label="关闭" onClick={close}><X size={18} /></button></header>
      {manager.profiles.map(profile => <button type="button" key={profile.id} className="computer-option" disabled={busy}
        aria-pressed={profile.id === manager.active.id} onClick={() => void select(profile.id)}>
        <span>{profileDisplayName(profile)}</span><small>{status[profile.id] ?? "检测中"}</small>
        {profile.id === manager.active.id && <Check size={18} />}
      </button>)}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="computer-option" disabled={busy} onClick={() => { close(); onAdd(); }}><Plus size={18} />添加电脑</button>
    </section>
  </div>;
}
