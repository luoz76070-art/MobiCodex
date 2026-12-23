import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert } from "lucide-react";
import { SystemNotice } from "../../shared/SystemNotice";
import { haptic } from "../../shared/haptics";
import { apiGet, apiPost, buildUrl } from "../connection/http";
import { parseAttentionKey } from "../notify/attention";
import { AgentIcon } from "./AgentIcon";
import { relativeActivity } from "./agentSummary";
import type { Agent } from "./catalog";
import { directApproval, groupHomeItems, respondFailure, waitingLabel, type HomeItem, type HomeRequest, type HomeSession } from "./homeModel";

const refreshMs = 4_000;
const sessionRefreshMs = 10_000;
/** A decided request may still be listed for a moment while the session catches up. */
const settleMs = 8_000;

type Props = {
  endpoint: string; token: string; agents: Agent[];
  /** Changes when the page is pulled to refresh. */
  refresh: number;
  onOpen: (agentId: string, sessionId: string) => void;
};

/** 等你处理 / 正在跑 / 刚完成. Gateways without `/api/attention` simply show none of it. */
export function HomeAttention({ endpoint, token, agents, refresh, onOpen }: Props) {
  const [items, setItems] = useState<HomeItem[] | null>(null);
  const [sessions, setSessions] = useState<HomeSession[] | null>(null);
  const reloadSessions = useRef<() => void>(() => {});
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const acting = useRef(false), decided = useRef(new Map<string, number>());
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let timer = 0, loading = false, unsupported = false;
    const load = async () => {
      window.clearTimeout(timer);
      if (loading || unsupported || controller.signal.aborted) return;
      loading = true;
      try {
        if (!document.hidden) {
          const data = await apiGet<{ items: HomeItem[] }>(buildUrl(endpoint, "/api/attention"), token, controller.signal);
          if (controller.signal.aborted) return;
          if (!Array.isArray(data.items)) throw new Error("invalid attention list");
          const now = Date.now();
          setItems(data.items.map(item => ({ ...item, requests: item.requests.filter(request => (decided.current.get(request.id) ?? 0) < now) })));
          setOffline(false);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        unsupported = (error as { status?: number } | null)?.status === 404;
        if (unsupported) setItems(null); else setOffline(true);
      } finally { loading = false; }
      if (!unsupported) timer = window.setTimeout(() => void load(), refreshMs);
    };
    const visible = () => { if (!document.hidden) void load(); };
    reload.current = () => void load();
    void load();
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [endpoint, token]);
  useEffect(() => { if (refresh) reload.current(); }, [refresh]);

  useEffect(() => {
    setSessions(null);
    if (!token) return;
    const controller = new AbortController();
    let timer = 0, loading = false, unsupported = false;
    const load = async () => {
      window.clearTimeout(timer);
      if (loading || unsupported || controller.signal.aborted || document.hidden) return;
      loading = true;
      try {
        const data = await apiGet<{ sessions: HomeSession[] }>(buildUrl(endpoint, "/api/attention/sessions"), token, controller.signal);
        if (!controller.signal.aborted && Array.isArray(data.sessions)) setSessions(data.sessions);
      } catch (error) {
        if (controller.signal.aborted) return;
        unsupported = (error as { status?: number } | null)?.status === 404;
        if (unsupported) setSessions(null);
      } finally {
        loading = false;
        if (!unsupported && !controller.signal.aborted && !document.hidden) timer = window.setTimeout(() => void load(), sessionRefreshMs);
      }
    };
    const onVisibility = () => void load();
    reloadSessions.current = onVisibility;
    void load();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [endpoint, token]);
  useEffect(() => { if (refresh) reloadSessions.current(); }, [refresh]);

  async function respond(item: HomeItem, request: HomeRequest, decision: "allow" | "deny") {
    if (acting.current || offline) return;
    acting.current = true; setBusy(true); setNotice("");
    haptic(decision === "deny" ? "warn" : "confirm");
    try {
      await apiPost(buildUrl(endpoint, "/api/attention/respond"), token, { key: item.key, requestId: request.id, decision });
      decided.current.set(request.id, Date.now() + settleMs);
      setItems(current => current && current.map(entry => entry.key === item.key
        ? { ...entry, running: true, requests: entry.requests.filter(other => other.id !== request.id) } : entry));
      setNotice(`${decision === "allow" ? "已允许" : "已拒绝"}：${item.title}`);
    } catch (error) { setNotice(respondFailure(error)); }
    finally { acting.current = false; setBusy(false); reload.current(); }
  }

  if (!items && !sessions) return null;
  const { waiting, running, finished } = groupHomeItems(items ?? [], sessions);
  const row = (item: HomeItem, detail: string, end: ReactNode) => {
    const target = parseAttentionKey(item.key), agentId = target?.agentId ?? "codex";
    const agent = agents.find(entry => entry.id === agentId)?.label ?? agentId;
    return <button type="button" className="home-row" onClick={() => { if (target) onOpen(target.agentId, target.sessionId); }}>
      <span className="agent-glyph" data-agent={agentId}><AgentIcon id={agentId} size={19} /></span>
      <span className="home-row-text"><strong>{item.title}</strong><small>{[agent, detail].filter(Boolean).join(" · ")}</small></span>
      {end}
    </button>;
  };
  return <>
    <h1 className="home-title">{waiting.length ? `${waiting.length} 件事等你处理` : "现在没有要你处理的事"}</h1>
    {offline && <SystemNotice error>连不上电脑，下面是断开前的状态。</SystemNotice>}
    {notice && <p className="home-notice" role="status">{notice}</p>}
    {waiting.map(item => {
      const direct = directApproval(item), [first] = item.requests;
      if (item.session) return <article className="home-card" key={item.key}>
        {row(item, item.session.preview || "点开会话处理", <span className="attention-tag">等你处理</span>)}
      </article>;
      return <article className="home-card" key={item.key}>
        {row(item, relativeActivity(item.updatedAt), <span className="attention-tag">{waitingLabel(item)}</span>)}
        {direct ? <>
          <pre className="home-command">{direct.detail}</pre>
          <div className="decision-row">
            <button type="button" className="decision-button" disabled={busy || offline} onClick={() => void respond(item, direct, "deny")}>拒绝</button>
            <button type="button" className="decision-button allow" disabled={busy || offline} onClick={() => void respond(item, direct, "allow")}>允许一次</button>
          </div>
        </> : <p className="home-ask">{first.risks.length > 0 ? `${first.risks.join("、")}，点开看全后再决定` : first.detail || first.title}</p>}
      </article>;
    })}
    {running.length > 0 && <section className="home-section"><h2>正在跑</h2>
      <div className="home-card">{running.map(item => <Fragment key={item.key}>{row(item, item.session?.preview || relativeActivity(item.updatedAt), <span className="running-ring" role="img" aria-label="正在运行" />)}</Fragment>)}</div>
    </section>}
    {finished.length > 0 && <section className="home-section"><h2>刚完成</h2>
      <div className="home-card">{finished.map(item => {
        const turn = item.lastTurn;
        const time = relativeActivity(turn?.endedAt ?? item.updatedAt);
        const reason = turn && turn.status !== "completed" ? turn.reason.message.replace(/。$/u, "") : "";
        const icon = turn?.status === "completed" ? <Check className="home-state ok" size={18} aria-label="已完成" />
          : turn || item.session?.state === "failed" ? <CircleAlert className="home-state bad" size={18} aria-label="没有正常完成" /> : null;
        const preview = item.session?.preview || reason;
        const detail = sessions === null ? [preview, time].filter(Boolean).join(" · ") : preview;
        return <Fragment key={item.key}>{row(item, detail, <>
          {icon}{sessions !== null && <time className="home-row-time" dateTime={turn?.endedAt ?? item.updatedAt}>{time}</time>}
        </>)}</Fragment>;
      })}</div>
    </section>}
  </>;
}
