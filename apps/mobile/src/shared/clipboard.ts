import { registerPlugin, Capacitor } from "@capacitor/core";
import { type ClipboardPlugin } from "../app/types";

export const NativeClipboard = registerPlugin<ClipboardPlugin>("Clipboard");

let lastWritten = "";
let readSupport: boolean | null = null;

/** What MobiCodex itself last copied, so the clipboard offer does not suggest the app's own text back. */
export function lastWrittenClipboard() { return lastWritten; }

/** Known only after the first native read: older installs (before 0.4.8) cannot read the clipboard. */
export function clipboardReadSupported() { return readSupport === true; }

function unimplemented(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  return code === "UNIMPLEMENTED" || /not implemented/i.test(error instanceof Error ? error.message : String(error));
}

async function nativeRead(options: { peek?: boolean }) {
  if (!Capacitor.isNativePlatform() || readSupport === false) return null;
  try {
    const result = await NativeClipboard.read(options);
    readSupport = true;
    return result;
  } catch (error) {
    if (unimplemented(error)) readSupport = false;
    return null;
  }
}

export async function peekClipboard(): Promise<{ hasText: boolean; timestamp: number | null } | null> {
  const result = await nativeRead({ peek: true });
  return result ? { hasText: Boolean(result.hasText), timestamp: typeof result.timestamp === "number" ? result.timestamp : null } : null;
}

export async function readClipboard(): Promise<string | null> {
  const result = await nativeRead({});
  return typeof result?.text === "string" ? result.text : null;
}

export async function writeClipboard(text: string) {
  lastWritten = text;
  if (Capacitor.isNativePlatform()) {
    await NativeClipboard.write({ string: text });
    return;
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) throw new Error("clipboard unavailable");
}
