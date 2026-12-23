import { cleanTitle } from "../threads/model";
import type { AgentSessionState } from "../threads/sessionList";

/** #84: what the home page shows from `GET /api/attention`; the shapes mirror the gateway's AttentionItem. */
export type HomeRequest = {
  id: string; kind: "approval" | "question"; title: string; detail: string;
  risks: string[]; canAllow: boolean; canDeny: boolean;
  /** `detail` is the whole command. Older gateways do not send it, and may show only the working directory. */
  complete?: boolean;
};
export type HomeItem = {
  key: string; title: string; running: boolean; requests: HomeRequest[];
  lastTurn: { status: "completed" | "failed" | "interrupted"; endedAt: string; reason: { message: string } } | null;
  updatedAt: string;
};

export type HomeSession = {
  key: string; agentId: string; sessionId: string; title: string; directory: string;
  state: AgentSessionState; preview?: string; updatedAt: string;
};
type HomeEntry = HomeItem & { session?: HomeSession };

function threadKey(key: string) {
  return key.startsWith("live:") ? `desktop:${key.slice(5)}` : key;
}

function attentionPriority(item: HomeItem) {
  return item.requests.length ? 3 : item.running ? 2 : 1;
}

/** Few enough that 全部会话 below stays on the first screen. */
const finishedShown = 3;

export function groupHomeItems(items: HomeItem[], sessions: HomeSession[] | null = null) {
  let entries: HomeEntry[] = items;
  if (sessions !== null) {
    const merged = new Map<string, HomeEntry>();
    for (const session of sessions) {
      const key = threadKey(session.key);
      const previous = merged.get(key);
      if (!previous || session.updatedAt > previous.updatedAt) {
        merged.set(key, { key: session.key, title: cleanTitle(session.title), updatedAt: session.updatedAt,
          running: session.state === "running", requests: [], lastTurn: null, session });
      }
    }
    for (const item of items) {
      if (!item.running && !item.requests.length && !item.lastTurn) continue;
      const key = threadKey(item.key), previous = merged.get(key);
      if (!previous || previous.session || attentionPriority(item) > attentionPriority(previous)
        || (attentionPriority(item) === attentionPriority(previous) && item.updatedAt > previous.updatedAt)) merged.set(key, item);
    }
    entries = [...merged.values()];
  }
  const recent = [...entries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const waiting = recent.filter(item => item.requests.length || item.session?.state === "waiting");
  const running = recent.filter(item => !item.requests.length && item.running);
  const finished = recent.filter(item => !item.requests.length && !item.running
    && (item.lastTurn || item.session?.state === "idle" || item.session?.state === "failed"));
  if (sessions !== null) finished.sort((a, b) => (b.lastTurn?.endedAt ?? b.updatedAt).localeCompare(a.lastTurn?.endedAt ?? a.updatedAt));
  return { waiting, running, finished: sessions === null ? finished : finished.slice(0, finishedShown) };
}

/**
 * The one request that may be decided without opening the session: a single approval, shown in full, that the
 * gateway found no risk in. Everything else only offers 查看.
 */
export function directApproval(item: HomeItem): HomeRequest | null {
  const [request] = item.requests;
  return item.requests.length === 1 && request.kind === "approval" && request.canAllow && request.canDeny
    && !request.risks.length && request.complete === true && Boolean(request.detail.trim()) ? request : null;
}

export function waitingLabel(item: HomeItem) {
  if (item.requests.length > 1) return `${item.requests.length} 项待处理`;
  return item.requests[0]?.kind === "question" ? "等你回答" : "等审批";
}

export function respondFailure(error: unknown) {
  const status = error && typeof error === "object" && "status" in error ? (error as { status?: unknown }).status : undefined;
  if (status === 404 || status === 410) return "这条已经处理过了";
  if (status === 409) return "这条要进会话里处理";
  return "没收到电脑的确认，请进会话核对，先不要重复点";
}
