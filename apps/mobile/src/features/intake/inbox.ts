import { shareText, type SharePayload } from "./plugin";

/** `POST /api/inbox` answer; see docs/plans/2026-12-13-share-inbox.md. */
export type InboxSaved = { id: string; fileName: string; workItemUid: string | null };

export function inboxBody(payload: SharePayload, request: string) {
  return { text: shareText(payload), subject: payload.subject?.trim() || null, request: request.trim() || null };
}

export function inboxSavedMessage(computer: string, saved: InboxSaved) {
  return `已存进「${computer}」的收件箱${saved.workItemUid ? "，并建了一张事项卡" : ""}`;
}

/** 404 = gateway older than the inbox; 409 is only ever inbox_full on this route. */
export function inboxFailure(error: unknown): Error {
  const status = error && typeof error === "object" && "status" in error ? (error as { status?: unknown }).status : undefined;
  if (status === 404) return new Error("这台电脑的网关还不支持收件箱，请先更新电脑端");
  if (status === 409) return new Error("收件箱已满（500 条未处理），请先在电脑上处理");
  return error instanceof Error ? error : new Error("没能存进收件箱，请重试");
}

/** `GET /api/inbox` item: a recent entry and how far the computer's own tools got with it. */
export type InboxState = "pending" | "forwarded" | "processing" | "done" | "failed" | "moved";
export type InboxItem = {
  file: string; createdAt: string; preview: string; request: string | null; workItemUid: string | null;
  state: InboxState; folder: string | null; detail: string | null; updatedAt: string;
};

const stateLabels: Record<InboxState, string> = { pending: "等待处理", forwarded: "已转交", processing: "处理中", done: "已处理", failed: "处理失败", moved: "已移走" };

export function inboxStateLabel(item: Pick<InboxItem, "state" | "folder">) {
  if (item.state === "moved" && item.folder) return `已移到 ${item.folder}`;
  return stateLabels[item.state] ?? "状态未知";
}

/** 404 = gateway older than the inbox list (0.4.7-web.4). */
export function inboxListFailure(error: unknown): Error {
  const status = error && typeof error === "object" && "status" in error ? (error as { status?: unknown }).status : undefined;
  if (status === 404) return new Error("这台电脑的网关还不支持查看收件箱记录，请先更新电脑端");
  return error instanceof Error ? error : new Error("没能读取收件箱记录，请重试");
}

/** 今天 08:43 / 昨天 21:10 / 12月17日 08:43 / 2025年12月17日 08:43, in the phone's time zone. */
export function inboxTime(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0"), clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return `今天 ${clock}`;
  if (days === 1) return `昨天 ${clock}`;
  return `${at.getFullYear() === now.getFullYear() ? "" : `${at.getFullYear()}年`}${at.getMonth() + 1}月${at.getDate()}日 ${clock}`;
}
