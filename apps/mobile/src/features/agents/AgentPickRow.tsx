import { AgentIcon } from "./AgentIcon";
import { agentStatusLabels, summaryLine, type AgentSummary } from "./agentSummary";

/** One Agent on the home page: icon, name and how many sessions, or why it cannot be used right now. */
export function AgentPickRow({ id, label, description, summary, recentOnly = false, now, onOpen }: {
  id: string; label: string; description: string; summary: AgentSummary | undefined; recentOnly?: boolean; now?: number; onOpen: () => void;
}) {
  const status = summary?.status ?? "checking", known = status === "online" && summary?.count !== null;
  return <button type="button" className="agent-tile" title={description} onClick={onOpen}
    aria-label={[label, agentStatusLabels[status], summaryLine(summary, recentOnly, now)].filter(Boolean).join("，")}>
    <span className="agent-glyph" data-agent={id}><AgentIcon id={id} size={19} /></span>
    <strong>{label}</strong>
    <small className={`agent-tile-status ${status}`}>{known ? `${summary!.count}${summary!.more ? "+" : ""} 个会话` : agentStatusLabels[status]}</small>
  </button>;
}
