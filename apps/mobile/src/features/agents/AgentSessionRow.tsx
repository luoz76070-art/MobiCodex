import { formatListTime } from "../../shared/format";
import { SessionRowContent } from "../threads/SessionRowContent";
import { hasSessionActivity } from "../threads/sessionList";
import type { AgentSession } from "./types";

export function AgentSessionRow({ session, now, showActivityLayout = hasSessionActivity(session), onOpen }: {
  session: AgentSession; now?: number; showActivityLayout?: boolean; onOpen: () => void;
}) {
  const title = session.title.replace(/\s+/gu, " ").trim() || "未命名会话";
  const time = <time dateTime={session.updatedAt}>{formatListTime(session.updatedAt, now)}</time>;
  const badges = session.desktopOpen ? <span className="desktop">电脑上开着</span> : null;
  if (showActivityLayout) return <button type="button" className="agent-session-row agent-session-item session-activity-row" onClick={onOpen}>
    <SessionRowContent title={title} time={time} state={session.state} preview={session.preview} badges={badges} />
  </button>;
  return <button type="button" className="agent-session-row agent-session-item" onClick={onOpen}>
    <span className="agent-session-title">{title}</span>
    <span className="agent-session-meta">
      {time}
      {badges}
    </span>
  </button>;
}
