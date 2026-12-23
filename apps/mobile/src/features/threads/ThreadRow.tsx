import type { ThreadSummary } from "../../app/types";
import { SessionRowContent } from "./SessionRowContent";
import { formatListTime } from "../../shared/format";
import { cleanTitle, sourceClass, threadSourceBadge, type SourceFilter } from "./model";

export function ThreadRow({ thread, selected, activeDesktop, sourceFilter, onOpen }: {
  thread: ThreadSummary; selected: boolean; activeDesktop: boolean; sourceFilter: SourceFilter; onOpen: () => void;
}) {
  const badge = threadSourceBadge(thread, sourceFilter);
  const source = badge ? <span className={`thread-source ${sourceClass(thread.source)}`}>{badge}</span> : null;
  const desktop = activeDesktop ? <span className="live-chip">当前桌面</span> : null;
  return <button type="button" className={`thread-row session-activity-row ${selected ? "active" : ""}`} onClick={onOpen}>
    <SessionRowContent title={cleanTitle(thread.threadName)} time={<time dateTime={thread.updatedAt}>{formatListTime(thread.updatedAt)}</time>}
      state={thread.state} preview={thread.preview} badges={source || desktop ? <>{source}{desktop}</> : null} />
  </button>;
}
