import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { lastWrittenClipboard, peekClipboard, readClipboard } from "../../shared/clipboard";
import { clipboardLink, clipboardSeen, rememberClipboard } from "./inboxEntry";

/**
 * When the app comes to the foreground and the clipboard holds a new link, offer to save it to the inbox (#77).
 * Only links are offered; the text is read only after a cheap peek says the clipboard changed.
 */
export function useClipboardOffer(enabled: boolean) {
  const [offer, setOffer] = useState<string | null>(null);
  const lastStamp = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !Capacitor.isNativePlatform()) return;
    let cancelled = false, timer = 0;
    const check = async () => {
      const peek = await peekClipboard();
      if (cancelled || !peek?.hasText) return;
      if (peek.timestamp !== null && peek.timestamp === lastStamp.current) return;
      lastStamp.current = peek.timestamp;
      const link = clipboardLink(await readClipboard());
      if (cancelled || !link || link === lastWrittenClipboard().trim() || clipboardSeen(window.localStorage, link)) return;
      setOffer(link);
    };
    // Android only lets the focused app read the clipboard, so wait a moment after resuming.
    const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void check(), 600); };
    const visible = () => { if (document.visibilityState === "visible") schedule(); };
    schedule();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", schedule);
    return () => {
      cancelled = true; window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", schedule);
    };
  }, [enabled]);
  const dismiss = useCallback((text: string) => {
    rememberClipboard(window.localStorage, text);
    setOffer(current => current === text ? null : current);
  }, []);
  return { offer, dismiss };
}

/** Clipboard text for the launcher shortcut; retried because the window may not have focus right after launch. */
export async function readClipboardSoon(delays = [0, 400, 1200]) {
  for (const delay of delays) {
    if (delay) await new Promise(resolve => window.setTimeout(resolve, delay));
    const text = await readClipboard();
    if (text?.trim()) return text.trim();
  }
  return null;
}
