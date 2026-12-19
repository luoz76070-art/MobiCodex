/** In-app inbox entries (#77): the header button, the clipboard offer and the launcher shortcut. */

/** Same byte limits as the gateway's `POST /api/inbox` (apps/relay/src/inbox/inbox.ts). */
export const inboxEntryLimits = { text: 64 * 1024, request: 4 * 1024 } as const;

const seenStorageKey = "mobicodex.inbox.clipboardSeen";
const seenLimit = 30;

export function inboxTextBody(text: string, request: string) {
  return { text: text.trim(), subject: null, request: request.trim() || null };
}

/** Clipboard text worth offering: it contains an http(s) link and fits the inbox. Plain text is never offered. */
export function clipboardLink(text: string | null | undefined): string | null {
  const value = text?.trim() ?? "";
  if (!value || new TextEncoder().encode(value).length > inboxEntryLimits.text) return null;
  return /https?:\/\/[^\s]+/i.test(value) ? value : null;
}

/** Short preview for the offer bar: the first link, shortened. */
export function clipboardPreview(text: string) {
  const link = text.match(/https?:\/\/[^\s]+/i)?.[0] ?? text;
  return link.length > 48 ? `${link.slice(0, 47)}…` : link;
}

/** FNV-1a; only used to remember which clipboard texts were already offered, so the text itself is never stored. */
export function clipboardKey(text: string) {
  let hash = 0x811c9dc5;
  for (const char of text.trim()) { hash ^= char.codePointAt(0) ?? 0; hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(36);
}

type KeyStore = Pick<Storage, "getItem" | "setItem">;

function seenKeys(storage: KeyStore): string[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(seenStorageKey) ?? "[]");
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
  } catch { return []; }
}

export function clipboardSeen(storage: KeyStore, text: string) {
  return seenKeys(storage).includes(clipboardKey(text));
}

export function rememberClipboard(storage: KeyStore, text: string) {
  const key = clipboardKey(text);
  const keys = [key, ...seenKeys(storage).filter(value => value !== key)].slice(0, seenLimit);
  try { storage.setItem(seenStorageKey, JSON.stringify(keys)); } catch { /* storage full or blocked: offer again next time */ }
}
