import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, buildUrl, normalizeEndpoint } from "../connection/http";
import { profileDisplayName } from "../connection/profiles";
import type { ConnectionProfile } from "../../app/types";

/** F1: system notifications for work the phone sent to the computer (finished / needs approval). */
export type NotifySettings = { finished: boolean; approvals: boolean; offline: boolean };
export type AttentionTarget = { agentId: string; sessionId: string; title: string } | { kind: "connection" };
export type NotifyPermission = "granted" | "denied" | "prompt";
/** `banner` / `vibrate`: whether finished-task notifications pop up and vibrate; absent on builds before that check. */
type NativeState = { permission: NotifyPermission; running: boolean; banner?: boolean; vibrate?: boolean };
/** Settings hint for finished-task notifications: "off" when the system turned pop-up or vibration off, "check" otherwise. */
export type FinishedAlertHint = "off" | "check" | null;
type AttentionOpen = { key: string; title?: string | null; profileId?: string };
type AttentionNative = {
  configure(options: {
    endpoint: string; token: string;
    targets?: Array<{ profileId: string; name: string; endpoint: string; token: string }>;
    activeProfileId?: string;
  } & NotifySettings): Promise<NativeState>;
  start(): Promise<NativeState & { started: boolean }>;
  stop(): Promise<void>;
  setViewing(options: { key: string | null }): Promise<void>;
  permission(): Promise<NativeState>;
  requestPermission(): Promise<NativeState>;
  openSettings(): Promise<void>;
  openChannelSettings(): Promise<void>;
  addListener(event: "open" | "attentionOpen", listener: (value: AttentionOpen) => void): Promise<PluginListenerHandle>;
};
type AttentionItem = { key: string; running: boolean; requests: unknown[] };

export const Attention = registerPlugin<AttentionNative>("Attention");
export const notifySettingsKey = "mobicodexNotifyV1";
export const gatewayAttentionKey = "gateway";
const askedKey = "mobicodexNotifyAsked", changedEvent = "mobicodex-notify-settings";
export const defaultNotifySettings: NotifySettings = { finished: true, approvals: true, offline: true };

export function attentionAvailable() {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Attention");
}
export function loadNotifySettings(): NotifySettings {
  try {
    const value = JSON.parse(localStorage.getItem(notifySettingsKey) ?? "null") as Partial<NotifySettings> | null;
    return { finished: value?.finished !== false, approvals: value?.approvals !== false, offline: value?.offline !== false };
  } catch { return { ...defaultNotifySettings }; }
}
export function saveNotifySettings(value: NotifySettings) {
  try { localStorage.setItem(notifySettingsKey, JSON.stringify(value)); } catch { /* In-memory value still applies this session. */ }
  window.dispatchEvent(new Event(changedEvent));
}

/** Same keys as the gateway's attentionKey(). */
export function codexAttentionKey(threadId: string, desktop: boolean) { return `${desktop ? "desktop" : "live"}:${threadId}`; }
export function agentAttentionKey(agentId: string, sessionId: string) { return `agent:${agentId}:${sessionId}`; }
export function parseAttentionKey(key: string): { agentId: string; sessionId: string } | null {
  const [source, ...rest] = key.split(":");
  if ((source === "desktop" || source === "live") && rest.join(":")) return { agentId: "codex", sessionId: rest.join(":") };
  if (source === "agent" && rest.length >= 2 && rest[0] && rest.slice(1).join(":")) return { agentId: rest[0], sessionId: rest.slice(1).join(":") };
  return null;
}
export function setAttentionViewing(key: string | null) {
  if (attentionAvailable()) void Attention.setViewing({ key }).catch(() => undefined);
}

/** After the phone sends work: ask for permission once, then keep the stream open while it runs. */
export async function attentionAfterSend() {
  if (!attentionAvailable()) return;
  const settings = loadNotifySettings();
  if (!settings.finished && !settings.approvals && !settings.offline) return;
  try {
    let state = await Attention.permission();
    if (state.permission === "prompt" && !localStorage.getItem(askedKey)) {
      localStorage.setItem(askedKey, "1");
      state = await Attention.requestPermission();
    }
    if (state.permission === "granted") await Attention.start();
  } catch { /* Notifications are a convenience; sending already succeeded. */ }
}

/**
 * Outer app: keep the native service configured for the current connection, restart it on resume
 * when the computer still has work for this phone, and open the thread a notification was tapped for.
 */
export function attentionTargets(profiles: ConnectionProfile[], activeProfileId: string) {
  const available = profiles.filter(p => p.token.trim());
  const active = available.find(p => p.id === activeProfileId);
  const ordered = active ? [active, ...available.filter(p => p !== active)] : available;
  return ordered.slice(0, 4).map(profile => ({ profileId: profile.id, name: profileDisplayName(profile),
    endpoint: normalizeEndpoint(profile.endpoint), token: profile.token }));
}

export function useAttention(endpoint: string, token: string, open: (target: AttentionTarget, profileId?: string) => void,
  profiles: ConnectionProfile[], activeProfileId: string) {
  const latestOpen = useRef(open); latestOpen.current = open;
  useEffect(() => {
    if (!attentionAvailable()) return;
    let cancelled = false;
    const targets = attentionTargets(profiles, activeProfileId);
    const configure = () => { void Attention.configure({ endpoint, token, targets, activeProfileId, ...loadNotifySettings() }).catch(() => undefined); };
    const resume = async () => {
      if (document.visibilityState !== "visible") return;
      let starting = false;
      await Promise.all(targets.map(async target => {
        try {
          const { items } = await apiGet<{ items: AttentionItem[] }>(buildUrl(target.endpoint, "/api/attention"), target.token);
          const settings = loadNotifySettings();
          if (!starting && !cancelled && (settings.finished || settings.approvals || settings.offline) && items.some(item => item.running || item.requests.length)) {
            starting = true;
            if ((await Attention.permission()).permission === "granted" && !cancelled) await Attention.start();
          }
        } catch { /* Older gateways have no /api/attention; nothing to resume. */ }
      }));
    };
    configure(); void resume();
    window.addEventListener(changedEvent, configure);
    document.addEventListener("visibilitychange", resume);
    return () => { cancelled = true; window.removeEventListener(changedEvent, configure); document.removeEventListener("visibilitychange", resume); };
  }, [endpoint, token, profiles, activeProfileId]);
  useEffect(() => {
    if (!attentionAvailable()) return;
    const handles: PluginListenerHandle[] = [];
    let active = true;
    const receive = (value: AttentionOpen) => {
      if (!active) return;
      if (value.key === gatewayAttentionKey) { latestOpen.current({ kind: "connection" }, value.profileId); return; }
      const target = parseAttentionKey(value.key);
      if (target) latestOpen.current({ ...target, title: value.title || "" }, value.profileId);
    };
    // Older APKs publish the same intent as "open".
    for (const event of ["attentionOpen", "open"] as const) {
      Attention.addListener(event, receive).then(handle => {
        if (active) handles.push(handle); else void handle.remove();
      }).catch(() => undefined);
    }
    return () => { active = false; for (const handle of handles) void handle.remove(); };
  }, []);
}

export function finishedAlertHint(state: Pick<NativeState, "permission" | "banner" | "vibrate"> | null, finished: boolean): FinishedAlertHint {
  if (!finished || state?.permission !== "granted" || state.banner === undefined) return null;
  return state.banner === false || state.vibrate === false ? "off" : "check";
}

/** Settings page: notification switches and the system permission state. */
export function useNotifySettings() {
  const [settings, setSettings] = useState(loadNotifySettings);
  const [native, setNative] = useState<NativeState | null>(null);
  const permission = native?.permission ?? null;
  const refresh = useCallback(() => {
    if (attentionAvailable()) void Attention.permission().then(setNative).catch(() => undefined);
  }, []);
  useEffect(() => {
    refresh();
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [refresh]);
  const change = useCallback((patch: Partial<NotifySettings>) => {
    setSettings(current => { const next = { ...current, ...patch }; saveNotifySettings(next); return next; });
  }, []);
  const allow = useCallback(async () => {
    if (!attentionAvailable()) return;
    try {
      if (permission === "denied") { await Attention.openSettings(); return; }
      localStorage.setItem(askedKey, "1");
      setNative(await Attention.requestPermission());
    } catch { refresh(); }
  }, [permission, refresh]);
  /** The "任务完成" channel's system page (pop-up, vibration); the app's notification page on builds without it. */
  const openAlertSettings = useCallback(async () => {
    if (!attentionAvailable()) return;
    try { await Attention.openChannelSettings(); } catch { await Attention.openSettings().catch(() => undefined); }
  }, []);
  return { available: attentionAvailable(), settings, change, permission, allow, alertHint: finishedAlertHint(native, settings.finished), openAlertSettings };
}
