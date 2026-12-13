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
