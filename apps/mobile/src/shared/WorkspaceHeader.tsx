import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronLeft, Ellipsis, LayoutGrid, ListTodo, Menu, Settings } from "lucide-react";
import { AgentIcon } from "../features/agents/AgentIcon";
import { useBackLayer } from "./BackLayers";

type WorkspaceHeaderProps = {
  agentId: string;
  title: string;
  subtitle: string;
  project?: string;
  connection?: { label: string; state: "idle" | "testing" | "ok" | "error" };
  leading: "menu" | "back";
  leadingLabel: string;
  onLeading: () => void;
  onSwitchAgent?: () => void;
  onOpenItems: () => void;
  onOpenSettings: () => void;
  /** What this Agent's sessions can do from the phone; folded inside 更多. */
  about?: ReactNode;
};

export function WorkspaceHeader({ agentId, title, subtitle, project, connection, leading, leadingLabel, onLeading, onSwitchAgent, onOpenItems, onOpenSettings, about }: WorkspaceHeaderProps) {
  const [more, setMore] = useState(false);
  const titleContent = <>
    <span className="agent-glyph" data-agent={agentId}><AgentIcon id={agentId} size={19} /></span>
    <span className="workspace-switch-text">
      <span className="workspace-name"><strong>{title}</strong>{connection && connection.state !== "ok" && <span className={`status-dot ${connection.state}`} />}</span>
      <small>{[project, subtitle].filter(Boolean).join(" · ")}</small>
    </span>
    {onSwitchAgent && <ChevronDown className="workspace-switch-arrow" size={14} aria-hidden="true" />}
  </>;
  return <header className="topbar workspace-header glass-surface">
    <button type="button" className="icon-button" onClick={onLeading} aria-label={leadingLabel} title={leadingLabel}>
      {leading === "menu" ? <Menu size={22} /> : <ChevronLeft size={21} />}
    </button>
    <div className="workspace-title">{onSwitchAgent
      ? <button type="button" className="workspace-switch" onClick={onSwitchAgent} title="切换 Agent"
        aria-label={`${title}${connection ? `，${connection.label}` : ""}${project ? `，项目 ${project}` : ""}，点按切换 Agent`}>{titleContent}</button>
      : <div className="workspace-switch static">{titleContent}</div>}</div>
    <button type="button" className="icon-button" onClick={() => setMore(true)} aria-label="更多" title="更多" aria-haspopup="dialog" aria-expanded={more}><Ellipsis size={22} /></button>
    {more && createPortal(<MoreSheet close={() => setMore(false)} onSwitchAgent={onSwitchAgent} onOpenItems={onOpenItems} onOpenSettings={onOpenSettings} about={about} />, document.body)}
  </header>;
}

export function MoreSheet({ close, onSwitchAgent, onOpenItems, onOpenSettings, about }: Pick<WorkspaceHeaderProps, "onSwitchAgent" | "onOpenItems" | "onOpenSettings" | "about"> & { close: () => void }) {
  useBackLayer(true, close, 45);
  const pick = (action: () => void) => () => { close(); action(); };
  return <div className="voice-scrim" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="voice-sheet more-sheet" role="dialog" aria-modal="true" aria-label="更多" onKeyDown={event => { if (event.key === "Escape") close(); }}>
      <div className="more-list">
        <button type="button" autoFocus onClick={pick(onOpenItems)}><ListTodo size={19} aria-hidden="true" />事项</button>
        {onSwitchAgent && <button type="button" onClick={pick(onSwitchAgent)}><LayoutGrid size={19} aria-hidden="true" />切换 Agent</button>}
        <button type="button" onClick={pick(onOpenSettings)}><Settings size={19} aria-hidden="true" />设置</button>
      </div>
      {about && <details className="agent-capabilities"><summary>会话能力与同步范围</summary>{about}</details>}
      <button type="button" className="more-close" onClick={close}>关闭</button>
    </section>
  </div>;
}
