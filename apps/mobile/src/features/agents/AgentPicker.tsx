import { BrandMark } from "../../shared/BrandMark";
import { EmptyState } from "../../shared/EmptyState";
import { useEffect, useRef, useState } from "react";
import { BookOpen, Inbox, ListTodo, Settings } from "lucide-react";
import { PullToRefresh } from "../../shared/PullToRefresh";
import { ListSkeleton } from "../../shared/Skeleton";
import { SystemNotice } from "../../shared/SystemNotice";
import { AgentPickRow } from "./AgentPickRow";
import { HomeAttention } from "./HomeAttention";
import { availableAgents, codexAgent, type Agent } from "./catalog";
import { checkingSummary, disabledSummary, offlineSummary, summarizeSessions, type AgentSummary } from "./agentSummary";
import { apiGet, buildUrl } from "../connection/http";
import { useDeviceRevoked } from "../connection/useDeviceRevoked";
import { deviceRevokedMessage } from "../connection/authorization";
import type { AgentSession } from "./types";

/** #84: the home page — what needs a decision first, then what is running, then every Agent. */
export function AgentPicker({ endpoint, token, scope, onSelect, onOpenSession, onOpenItems, onOpenSettings, onOpenInbox, onOpenKnowledge, computerSwitcher }: {
  computerSwitcher: React.ReactNode;
  endpoint: string; token: string; scope: string; onSelect: (agentId: string) => void; onOpenSession: (agentId: string, sessionId: string) => void; onOpenItems: () => void; onOpenSettings: () => void; onOpenInbox?: () => void; onOpenKnowledge?: () => void;
}) {
  const [agents, setAgents] = useState<Agent[]>([codexAgent]);
  const [summaries, setSummaries] = useState<Record<string, AgentSummary>>({});
  const [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const revoked = useDeviceRevoked(endpoint, token);
  useEffect(() => {
    void loadAgents();
    return () => controller.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, token, scope]);
  async function loadAgents() {
    controller.current?.abort(); const current = new AbortController(); controller.current = current;
    setLoading(true); setError("");
    try {
      const data = await apiGet<{ agents: Agent[] }>(buildUrl(endpoint, "/api/agents"), token, current.signal);
      if (current.signal.aborted) return;
      if (!Array.isArray(data.agents)) throw new Error("invalid agents");
      const available = [codexAgent, ...availableAgents(data.agents)];
      setAgents(available);
      setSummaries(Object.fromEntries(available.map(item => [item.id, checkingSummary])));
      await Promise.all(available.map(async item => {
        if (item.enabled === false) { setSummaries(previous => ({ ...previous, [item.id]: disabledSummary })); return; }
        try {
          if (item.id === "codex") {
            const { threads, hasMore } = await apiGet<{ threads: { updatedAt: string }[]; hasMore?: boolean }>(buildUrl(endpoint, "/api/threads?limit=120"), token, current.signal);
            if (!Array.isArray(threads)) throw new Error("invalid threads");
            if (!current.signal.aborted) setSummaries(previous => ({ ...previous, codex: summarizeSessions(threads, hasMore === true) }));
            return;
          }
          const data = await apiGet<{ sessions: AgentSession[]; cursor: string | null }>(buildUrl(endpoint, `/api/agents/${item.id}/sessions${item.id === "deepseek" ? "?range=recent" : ""}`), token, current.signal);
          if (!Array.isArray(data.sessions)) throw new Error("invalid sessions");
          if (!current.signal.aborted) setSummaries(previous => ({ ...previous, [item.id]: summarizeSessions(data.sessions, Boolean(data.cursor)) }));
        } catch { if (!current.signal.aborted) setSummaries(previous => ({ ...previous, [item.id]: offlineSummary })); }
      }));
    } catch {
      if (!current.signal.aborted) { setError("无法连接 Agent，请确认电脑上的网关与 Agent 服务正在运行。"); setSummaries(previous => ({ ...previous, codex: offlineSummary })); }
    } finally { if (!current.signal.aborted) setLoading(false); }
  }
  return <main className="agent-workspace">
    <header className="home-header glass-surface">
      <span className="home-mark"><BrandMark size={34} /></span>
      {computerSwitcher}
      <button type="button" className="icon-button" onClick={onOpenSettings} aria-label="设置" title="设置"><Settings size={22} /></button>
    </header>
    {(revoked || error) && <SystemNotice error>{revoked ? deviceRevokedMessage : error}</SystemNotice>}
    <PullToRefresh className="home-scroll" onRefresh={() => { setRefresh(value => value + 1); return loadAgents(); }}>
      {!revoked && <HomeAttention endpoint={endpoint} token={token} agents={agents} refresh={refresh} onOpen={onOpenSession} />}
      <section className="home-section"><h2>全部会话</h2>
        <div className="home-agents">{agents.map(agent => <AgentPickRow key={agent.id} id={agent.id} label={agent.label} summary={summaries[agent.id]} recentOnly={agent.id === "deepseek" || agent.id === "codex"} onOpen={() => onSelect(agent.id)}
          description={agent.errorMessage || agent.notice || (agent.id === "codex" ? "电脑桌面会话与手机工作台" : agent.id === "deepseek" ? "查看电脑会话与历史，继续原线程和处理提问" : agent.id === "ccdesk" ? "查看 CC Desk 会话，发消息、审批与中断" : agent.id === "claude-cli" ? "查看允许目录中的会话，新建、继续、排队与中断" : agent.id === "claude" ? "打开已加载插件的会话，查看输出、排队输入与中断" : "打开现有会话，查看输出与处理提问")} />)}</div>
        {!loading && agents.length === 1 && !error && <EmptyState compact title="还没有接入其他 Agent">配置 DeepSeek Harness、Claude Code 插件、CC Desk 或 OpenCode 服务后，下拉刷新此页。</EmptyState>}
        {loading && agents.length === 1 && <ListSkeleton label="正在读取…" />}
      </section>
    </PullToRefresh>
    <nav className="home-dock" aria-label="工具">
      <button type="button" onClick={onOpenItems}><ListTodo size={18} aria-hidden="true" />事项</button>
      {onOpenInbox && <button type="button" onClick={onOpenInbox}><Inbox size={18} aria-hidden="true" />收件箱</button>}
      {onOpenKnowledge && <button type="button" onClick={onOpenKnowledge}><BookOpen size={18} aria-hidden="true" />问知识库</button>}
    </nav>
  </main>;
}
