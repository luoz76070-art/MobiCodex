import { setTimeout as delay } from "node:timers/promises";
import type { AgentGateway } from "../agents/agentGateway.js";
import type { AgentSession, AgentSessionState } from "../agents/sessions.js";
import type { CodexStore } from "../store/codexStore.js";
import { attentionKey } from "./attentionHub.js";

export type HomeSession = {
  key: string; agentId: string; sessionId: string; title: string; directory: string;
  state: AgentSessionState; preview?: string; updatedAt: string;
};
type Cached = { value?: { rows: HomeSession[]; at: number }; pending?: Promise<HomeSession[] | undefined> };
const active = (row: HomeSession) => row.state === "running" || row.state === "waiting";

export class SessionSurvey {
  private readonly cache = new Map<string, Cached>();
  private stopped = false;

  constructor(private readonly gateway: Pick<AgentGateway, "snapshot" | "sessions">,
    private readonly codex: Pick<CodexStore, "listThreads" | "withThreadDigests">,
    private readonly now = Date.now, private readonly waitMs = 1500) {}

  stop() { this.stopped = true; this.cache.clear(); }

  async list(): Promise<HomeSession[]> {
    if (this.stopped) return [];
    const pages = [this.page("desktop", async () => {
      const threads = await this.codex.listThreads(12, 0, "", this.now() - 86_400_000);
      if (this.stopped) return [];
      return (await this.codex.withThreadDigests(threads)).flatMap(thread => homeSession("codex", {
        id: thread.id, title: thread.threadName, directory: thread.cwd ?? "", updatedAt: thread.updatedAt,
        state: thread.state, preview: thread.preview,
      }, true));
    })];
    for (const { id, state, sessionApi, enabled } of this.gateway.snapshot()) {
      if (state !== "connected" || !sessionApi || enabled === false) continue;
      pages.push(this.page(`agent:${id}`, async () => {
        const { sessions } = await this.gateway.sessions(id).listSessions(undefined, undefined, id === "deepseek" ? "recent" : undefined);
        return sessions.flatMap(row => homeSession(id, row));
      }, id === "ccdesk" ? 20_000 : 10_000));
    }
    const rows = (await Promise.all(pages)).flat();
    if (this.stopped) return [];
    const cutoff = this.now() - 12 * 60 * 60_000;
    const byUpdated = (a: HomeSession, b: HomeSession) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.key.localeCompare(b.key);
    rows.sort(byUpdated);
    return [...rows.filter(active).slice(0, 12), ...rows.filter(row => !active(row) && Date.parse(row.updatedAt) >= cutoff).slice(0, 8)].sort(byUpdated);
  }

  private async page(key: string, load: () => Promise<HomeSession[]>, ttl = 10_000) {
    const now = this.now();
    let entry = this.cache.get(key);
    if (!entry) { entry = {}; this.cache.set(key, entry); }
    if (entry.value && now - entry.value.at >= 60_000) delete entry.value;
    const previous = entry.value;
    if (previous && now - previous.at < ttl) return previous.rows;
    if (!entry.pending) {
      const target = entry;
      target.pending = Promise.resolve().then(async () => {
        try {
          if (this.stopped) return;
          const rows = await load();
          if (!this.stopped) target.value = { rows, at: this.now() };
          return rows;
        } catch { return undefined; }
        finally { delete target.pending; }
      });
    }
    if (previous) return previous.rows;
    const deadline = new AbortController();
    try {
      return await Promise.race([entry.pending, delay(this.waitMs, undefined, { signal: deadline.signal })]) ?? [];
    } finally { deadline.abort(); }
  }
}

function homeSession(agentId: string, row: AgentSession, desktop = false): HomeSession[] {
  const { id: sessionId, title, directory, updatedAt, state, preview } = row;
  if (!state || !Number.isFinite(Date.parse(updatedAt))) return [];
  const key = attentionKey(desktop ? { source: "desktop", threadId: sessionId } : { source: "agent", agentId, sessionId });
  return [{ key, agentId, sessionId, title, directory, updatedAt, state, ...(preview ? { preview } : {}) }];
}
