import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import type { SessionListActivity } from "./sessionList";

export function SessionRowContent({ title, time, state, preview, badges }: SessionListActivity & {
  title: string; time: ReactNode; badges?: ReactNode;
}) {
  const label = state === "running" ? "正在运行" : state === "waiting" ? "等你处理" : state === "failed" ? "没有正常完成" : "";
  const description = preview ? (state === "running" || state === "waiting" ? `${label}：${preview}` : preview) : label;
  return <>
    <span className="session-row-status">
      {state === "running" && <span className="running-ring" role="img" aria-label={label} />}
      {state === "waiting" && <span className="session-waiting-dot" role="img" aria-label={label} />}
      {state === "failed" && <CircleAlert className="home-state bad" size={16} role="img" aria-label={label} />}
    </span>
    <span className="session-row-content">
      <span className="session-row-heading"><span className="session-row-title">{title}</span>{time}</span>
      {(description || badges) && <span className="session-row-detail">
        {description && <span className="session-row-preview" data-state={state}>{description}</span>}{badges}
      </span>}
    </span>
  </>;
}
