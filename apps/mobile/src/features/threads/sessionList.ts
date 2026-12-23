export type AgentSessionState = "running" | "waiting" | "failed" | "idle";

export type SessionListActivity = { state?: AgentSessionState; preview?: string };

export function withoutSessionActivity<T extends SessionListActivity>(session: T): T {
  const { state: _state, preview: _preview, ...summary } = session;
  return summary as T;
}

export function hasSessionActivity(session: SessionListActivity) {
  return session.state !== undefined || Boolean(session.preview);
}

export function mergeSessionList<T extends SessionListActivity & { id: string }>(
  current: T[], received: T[], silent: boolean, keep: (session: T) => boolean,
) {
  const byId = new Map(current.filter(session => !silent || keep(session))
    .map(session => [session.id, silent ? withoutSessionActivity(session) : session]));
  for (const session of received) byId.set(session.id, session);
  return [...byId.values()];
}
