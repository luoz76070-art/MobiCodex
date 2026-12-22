/** #84: what the home page shows from `GET /api/attention`; the shapes mirror the gateway's AttentionItem. */
export type HomeRequest = {
  id: string; kind: "approval" | "question"; title: string; detail: string;
  risks: string[]; canAllow: boolean; canDeny: boolean;
};
export type HomeItem = {
  key: string; title: string; running: boolean; requests: HomeRequest[];
  lastTurn: { status: "completed" | "failed" | "interrupted"; endedAt: string; reason: { message: string } } | null;
  updatedAt: string;
};

export function groupHomeItems(items: HomeItem[]) {
  const recent = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    waiting: recent.filter(item => item.requests.length > 0),
    running: recent.filter(item => !item.requests.length && item.running),
    finished: recent.filter(item => !item.requests.length && !item.running && item.lastTurn),
  };
}

/** The gateway cuts long details at 240 characters and marks the cut with an ellipsis. */
const completeDetail = (text: string) => text.trim().length > 0 && text.length < 240 && !text.endsWith("…");

/**
 * The one request that may be decided without opening the session: a single approval, shown in full, that the
 * gateway found no risk in. Everything else only offers 查看.
 */
export function directApproval(item: HomeItem): HomeRequest | null {
  const [request] = item.requests;
  return item.requests.length === 1 && request.kind === "approval" && request.canAllow && request.canDeny
    && !request.risks.length && completeDetail(request.detail) ? request : null;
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
