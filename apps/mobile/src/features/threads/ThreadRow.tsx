import type { ThreadSummary } from "../../app/types";
import { SessionRowContent } from "./SessionRowContent";
import { hasSessionActivity } from "./sessionList";
import { formatDate, formatListTime } from "../../shared/format";
import { cleanTitle, sourceClass, threadSourceBadge, type SourceFilter } from "./model";

export function ThreadRow({ thread, selected, activeDesktop, sourceFilter, showActivityLayout = hasSessionActivity(thread), onOpen }: {
  thread: ThreadSummary; selected: boolean; activeDesktop: boolean; sourceFilter: SourceFilter; showActivityLayout?: boolean; onOpen: () => void;
}) {
  const badge = threadSourceBadge(thread, sourceFilter);
  const source = badge ? <span className={`thread-source ${sourceClass(thread.source)}`}>{badge}</span> : null;
  const desktop = activeDesktop ? <span className="live-chip">当前桌面</span> : null;
  const title = cleanTitle(thread.threadName);
  const rowClass = `thread-row ${selected ? "active" : ""}`;
  if (showActivityLayout) return <button type="button" className={`${rowClass} session-activity-row`} onClick={onOpen}>
    <SessionRowContent title={title} time={<time dateTime={thread.updatedAt}>{formatListTime(thread.updatedAt)}</time>}
      state={thread.state} preview={thread.preview} badges={source || desktop ? <>{source}{desktop}</> : null} />
  </button>;
  return <button className={rowClass} onClick={onOpen}>
    <span className="thread-name">{title}</span>
    <span className="thread-time">{formatDate(thread.updatedAt)}</span>
    {source}
    {desktop}
  </button>;
}
