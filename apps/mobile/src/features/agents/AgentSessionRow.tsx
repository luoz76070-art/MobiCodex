import { formatListTime } from "../../shared/format";
import { SessionRowContent } from "../threads/SessionRowContent";
import type { AgentSession } from "./types";

/** #39, #86: one session in any Agent's list, laid out like a Codex thread. The title is cut, not wrapped. */
export function AgentSessionRow({ session, now, onOpen }: { session: AgentSession; now?: number; onOpen: () => void }) {
  return <button type="button" className="agent-session-row agent-session-item session-activity-row" onClick={onOpen}>
    <SessionRowContent title={session.title.replace(/\s+/gu, " ").trim() || "未命名会话"} state={session.state} preview={session.preview}
      time={<time dateTime={session.updatedAt}>{formatListTime(session.updatedAt, now)}</time>}
      badges={session.desktopOpen ? <span className="desktop">电脑上开着</span> : null} />
  </button>;
}
