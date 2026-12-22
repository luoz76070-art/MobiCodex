import type { AgentPermission } from "../agents/sessions.js";

/** Input fields that change nothing about what a shown command does. */
const incidental = new Set(["command", "description", "timeout"]);

function toolInput(detail: string): Record<string, unknown> | null {
  // The raw JSON input is the whole detail or its last block; nested objects are indented, so only the top level starts a line.
  const start = detail.startsWith("{") ? 0 : detail.lastIndexOf("\n{") + 1;
  if (detail[start] !== "{") return null;
  try { return JSON.parse(detail.slice(start)) as Record<string, unknown>; } catch { return null; }
}

/**
 * What an agent asks to do, for places that show it in one short line (home page, notifications).
 * Claude, CC Desk and DeepSeek put the working directory in `resources` and the tool input in `detail`;
 * OpenCode lists the commands or paths in `resources`.
 * `whole` means the text is all there is to judge: no other input field, no other directory, nothing cut by the adapter.
 */
export function permissionText(item: Pick<AgentPermission, "resources" | "detail" | "inputTruncated" | "workingDirectory">, agentId: string, directory: string) {
  const input = toolInput(item.detail), command = input?.command;
  if (input && typeof command === "string") {
    const elsewhere = agentId !== "opencode" && [...item.resources, item.workingDirectory ?? directory].some(value => value !== directory);
    return { text: command, whole: !item.inputTruncated && !elsewhere && Object.keys(input).every(key => incidental.has(key)) };
  }
  const detail = item.detail.trim() === "{}" ? "" : item.detail.trim();
  if (!detail) return { text: item.resources.join("\n"), whole: item.resources.length === 1 && item.resources[0] !== directory && !item.inputTruncated };
  return { text: agentId === "opencode" && item.resources.length ? item.resources.join("\n") : detail, whole: false };
}
