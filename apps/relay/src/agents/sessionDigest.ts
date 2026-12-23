import { permissionText } from "../attention/permissionText.js";
import { createFeedbackRedactor } from "../feedback/github.js";
import type { AgentMessage, AgentSession, AgentSessionSnapshot } from "./sessions.js";

const redact = createFeedbackRedactor();
type SessionDigest = Pick<AgentSession, "state" | "preview">;

export function previewText(text: string): string | undefined {
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|[-+*][ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/`+([^`\n]+)`+/g, "$1")
    .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(^|[^\w])([*_])(\S(?:.*?\S)?)\2(?!\w)/g, "$1$3")
    .replace(/\s+/g, " ").trim();
  if (!plain) return undefined;
  const safe = redact(plain).replace(/(^|[\s="'(])(?:~?[\\/](?![\\/])|[a-z]:[\\/])[^\s"'<>|;,)]*/gi, "$1<路径>");
  const characters = Array.from(safe);
  return characters.length > 80 ? `${characters.slice(0, 79).join("")}…` : characters.join("");
}

export function assistantPreview(messages: Pick<AgentMessage, "role" | "kind" | "phase" | "text">[], kind = "agent_message") {
  let latest: string | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const item = messages[index]!;
    if (item.role !== "assistant" || (item.kind !== kind && item.kind !== "agent_message")) continue;
    if (latest && item.phase !== "final_answer") continue;
    const preview = previewText(item.text);
    if (item.phase === "final_answer" && preview) return preview;
    latest ??= preview;
  }
  return latest;
}

export function digestSnapshot(snapshot: AgentSessionSnapshot): SessionDigest {
  const permission = snapshot.permissions.find(item => item.status === "pending");
  const question = snapshot.questions.find(item => item.status === "pending");
  if (permission || question) {
    const text = permission && permissionText(permission, snapshot.agentId, snapshot.session.directory).text;
    return { state: "waiting", preview: (text && previewText(text)) || previewText(question?.questions[0]?.question ?? "") };
  }
  const running = snapshot.status === "running" || Boolean(snapshot.activeTurnId);
  if (!running && snapshot.lastTurn?.status === "failed") return { state: "failed", preview: previewText(snapshot.lastTurn.reason.message ?? "") };
  // Claude CLI's existing transcript combines SDK text and synthetic tool summaries in one row.
  const messages = snapshot.agentId === "claude-cli" ? snapshot.messages.map(item => ({ ...item,
    text: item.text.replace(/^(?:工具调用：.*|工具执行(?:失败|结果))$/gm, ""),
  })) : snapshot.messages;
  return { state: running ? "running" : "idle", preview: assistantPreview(messages) };
}
