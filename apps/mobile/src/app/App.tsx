import { FeedbackHost } from '../features/feedback/FeedbackHost';
import { SessionTargetError, sessionTargetNavigation, type SessionTarget, type OpenSessionTarget } from "./sessionTargets";
import type { Agent } from "../features/agents/catalog";
import { AgentPicker } from "../features/agents/AgentPicker";
import { agentList, agentPicker, agentSession, continuesLaunch, handleNavigationBack, initialNavigation, loadNavigation, saveNavigation, requestNavigationBack, type Navigation } from "./navigation";
import { BackLayer, BackLayersContext, createBackLayers, useBackLayer } from "../shared/BackLayers";
import { WorkspaceHeader } from "../shared/WorkspaceHeader";
import { GlobalSettings, type CodexPreferences, type CodexSettingsTools } from "./GlobalSettings";
import { SystemNotice } from "../shared/SystemNotice";
import { PullToRefresh } from "../shared/PullToRefresh";
import { EmptyState } from "../shared/EmptyState";
import { ListSkeleton, MessageSkeleton } from "../shared/Skeleton";
import { WorkItemsPage } from "../features/workItems/WorkItemsPage";
import { NewThreadProjectPicker } from "../features/threads/NewThreadProjectPicker";
import { hasSessionActivity, withoutSessionActivity } from "../features/threads/sessionList";
import { ThreadRow } from "../features/threads/ThreadRow";
import { SidebarScrim } from "../features/threads/SidebarScrim";
import type { HandoffTarget } from '../../../../shared/handoff';
import { CapturePanel } from '../features/capture/CapturePanel';
import { Intake, intakeAvailable, shareFiles, shareText, type SharePayload, type ShortcutPayload } from '../features/intake/plugin';
import { useIntake } from '../features/intake/useIntake';
import { ShareSheet, type ShareAction } from '../features/intake/ShareSheet';
import { inboxBody, inboxDeletedMessage, inboxDeleteFailure, inboxFailure, inboxListFailure, inboxSavedMessage, type InboxDeleted, type InboxItem, type InboxSaved } from '../features/intake/inbox';
import { InboxSheet } from '../features/intake/InboxSheet';
import { KnowledgeSheet } from '../features/knowledge/KnowledgeSheet';
import { clipboardPreview, inboxTextBody, rememberClipboard } from '../features/intake/inboxEntry';
import { readClipboardSoon, useClipboardOffer } from '../features/intake/useClipboardOffer';
import { useDeviceRevoked } from "../features/connection/useDeviceRevoked";
import { deviceRevokedMessage } from "../features/connection/authorization";
import { ComposerSessionStatus } from "../features/chat/SessionStatus";
import { codexSessionStatus, readActivityEvidence, resultStatus } from "../features/chat/sessionStatusModel";
import { createPortal } from "react-dom";
import { ProductRemoteShell } from "../features/product/ProductRemoteShell";
import { attentionAfterSend, codexAttentionKey, parseAttentionKey, setAttentionViewing, useAttention, type AttentionTarget } from "../features/notify/attention";
import { productBeforeNavigate } from "../features/product/host";
import { loadReadingPositions, saveReadingPositions } from "../features/chat/readingPositions";
import { loadWorkspaceCache, saveWorkspaceCache } from "../features/threads/cache";
import React, { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { type ConnectionProfile, type SplitMode, type ApprovalPolicy, type SandboxMode, type ThreadSummary, type ThreadRuntime, type RelayStatus, type LoadThreadsOptions, type DesktopActiveResponse, type CodexMessage, type LiveTurnSnapshot, type SendRoute, type PendingAttachment, type DesktopControlResponse, type UploadResponse, type DesktopStreamSnapshot, type LiveApproval, type LiveApprovalDecision, type UserInputRequest } from "./types";
import { defaultSplitMode, defaultApprovalPolicy, defaultSandboxMode, defaultSidePaneSize, defaultTopPaneSize, newThreadId, appVersionCode, desktopPollActiveMs, desktopPollIdleMs, liveSnapshotThrottleMs, livePollFallbackMs, statusKeepaliveMs } from "./config";
import { loadThreadRuntimeCache, readThreadMessageCacheForDiagnostics, defaultRuntime, getRuntime, saveThreadRuntimeCache, turnProgressPatch, desktopSendControl, desktopRejectedSendPatch, desktopControlOfflinePatch, desktopControlResponsePatch, desktopMessageReceived, desktopInterruptResponsePatch, approvalResponsePatch, threadCacheSaveNotice, type ThreadCacheSaveResult } from "../features/chat/runtime";
import { makeMessageDiagnostics, readDiagnosticDom } from "../features/chat/messageDiagnostics";
import { readDiagnosticEnvironment, makeDiagnosticsExport, saveDiagnosticFile } from "../features/chat/diagnosticExport";
import { createConnectionJournal } from "../features/connection/diagnosticJournal";
import { createPollScope } from "../features/chat/sync";
import { createRuntimeSync } from "../features/chat/runtimeSync";
import { messagesForRender, capMessages, mergeMessages, mergeMessagesById, turnStatusText, desktopActionText, canUseEventSource } from "../features/chat/messages";
import { groupThreadsByProject, projectGroupLabel, mergeThreads, isDesktopSource, firstLine, sourceClass, sourceLabel, retainCodexThread, sessionInRange, sessionListRefreshMs, type SessionRange, type SourceFilter } from "../features/threads/model";
import { ProjectGroups } from "../features/threads/ProjectGroups";
import { SessionRangeControl } from "../features/threads/SessionRangeControl";
import { profileDisplayName, profileScope, saveConnectionSettings } from "../features/connection/profiles";
import { ComputerSwitcher } from "../features/connection/ComputerSwitcher";
import { useConnectionProfiles, type ConnectionCheck } from "../features/connection/useConnectionProfiles";
import { loadThreadList, loadActiveTurns, threadFromLiveTurn, readThread } from "../features/connection/queries";
import { toFriendlyFetchError, apiGet as requestGet, buildUrl, normalizeEndpoint, apiPost as requestPost, apiDelete as requestDelete } from "../features/connection/http";
import { Capacitor } from "@capacitor/core";
import { NativeHotUpdate } from "../features/updates/native";
import { composeMessageWithAttachments, attachmentSummaryText, fileToBase64, mimeTypeFromName, revokeAttachmentPreviews } from "../features/chat/attachments";
import { isNearBottom, scrollMessagesToBottom } from "../features/chat/viewport";
import { clamp } from "../shared/preferences";
import { stageHotUpdate } from "../features/updates/hotUpdate";
import { Mic, RefreshCcw, Settings, PanelLeft, X, Search, Sparkles, Monitor, Copy, Activity, AlertCircle, ChevronDown } from "lucide-react";
import { UserInputCard } from "../features/chat/UserInputCard";
import { QuotaSwitchCard } from "../features/quota/QuotaSwitchCard";
import { dismissQuota, loadSwitchRecords, needsQuotaSwitch, quotaDismissed, rejectedSwitchDetail, saveSwitchRecord, standInNotice, switchNotReadyDetail, switchPrompt, switchUncertainDetail, type QuotaSwitchOptions } from "../features/quota/quotaSwitch";
import { MessageBubble, MessageTimeline, ApprovalCard, AttachmentTray } from "../features/chat/components";
import { MessageMediaProvider } from "../features/chat/MessageImage";
import { ComputerComposer } from "../features/chat/ComputerComposer";
import { uploadAttachments } from "../features/chat/uploadAttachments";
import { clipboardReadSupported, readClipboard, writeClipboard } from "../shared/clipboard";
import { registerVoiceCodexDrafts } from "../features/voice/draftRecovery";
import type { VoiceRecoveryPort } from "../features/voice/useVoiceRecovery";
import { useVoiceRecovery } from "../features/voice/useVoiceRecovery";
import { VoiceInput } from "../features/voice/VoiceInput";

import { createSnapshotReducer } from "../features/connection/snapshotPatch";
import { releasedStreamState, subscribeEvents, type SubscriptionState } from "../features/connection/subscription";
const AgentWorkspace = React.lazy(() => import("../features/agents/AgentWorkspace"));

type SessionEntryRequest = { target: OpenSessionTarget } & (
  | { kind: "notification" | "target" }
  | { kind: "share"; payload: SharePayload }
  | { kind: "shortcut"; payload: ShortcutPayload }
);
type SessionEntry = SessionEntryRequest & { id: number; scope: string; ready?: boolean };
type IntakeShortcut = { id: number; payload: ShortcutPayload };

type CaptureInitialDraft = NonNullable<React.ComponentProps<typeof CapturePanel>["initialDraft"]>;

// Decided once per page load, before the first render (StrictMode renders twice).
const resumedLaunch = continuesLaunch();

export function App() {
  const [addingComputer, setAddingComputer] = useState(false);
  const onApply = useCallback(() => setAddingComputer(false), []);
  const manager = useConnectionProfiles(onApply);
  const connection = manager.active;
  const scope = profileScope(connection);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [splitMode, setSplitMode] = useState<SplitMode>(defaultSplitMode);
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>(defaultApprovalPolicy);
  const [sandboxMode, setSandboxMode] = useState<SandboxMode>(defaultSandboxMode);
  const preferences = { splitMode, setSplitMode, approvalPolicy, setApprovalPolicy, sandboxMode, setSandboxMode };
  const [codexSettings, setCodexSettings] = useState<CodexSettingsTools | null>(null);
  const [openedTarget, setOpenedTarget] = useState<{ scope: string; target: SessionTarget } | null>(null);
  const handoffTarget = openedTarget?.scope === scope ? openedTarget.target : null;
  const targetOpened = useCallback(() => setOpenedTarget(null), []);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [inboxSheet, setInboxSheet] = useState<{ text: string; history?: boolean } | null>(null);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [inboxNotice, setInboxNotice] = useState<{ text: string; error: boolean; view?: boolean; withdraw?: InboxTarget } | null>(null);

  // App-wide, not per page: since #42 a cold start opens the Agent picker, and a UI update that never
  // confirms itself here is rolled back by the native side on the next launch.
  useEffect(() => {
    let failed = false;
    const onError = () => { failed = true; };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onError);
    const readyTimer = window.setTimeout(() => {
      if (!failed && Capacitor.isNativePlatform()) void NativeHotUpdate.markReady().catch(() => undefined);
    }, 5000);
    const stageTimer = window.setTimeout(() => void stageHotUpdate(appVersionCode), 8000);
    return () => {
      window.clearTimeout(readyTimer);
      window.clearTimeout(stageTimer);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onError);
    };
  }, []);
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const entrySequence = useRef(0);
  const seenShares = useRef(new Set<string>());
  const [entryNotice, setEntryNotice] = useState<{ scope: string; id: number; text: string } | null>(null);
  const [entryRetry, setEntryRetry] = useState(0);
  const [initialDraft, setInitialDraft] = useState<CaptureInitialDraft | undefined>();
  const finishIntakeShare = useCallback((id: string) => {
    setEntries(current => current.filter(entry => entry.kind !== "share" || entry.payload.id !== id));
    if (intakeAvailable()) void Intake.clear({ id }).catch(() => undefined);
  }, []);
  const shortcutOpened = useCallback((id: number) => {
    setEntries(current => current.filter(entry => entry.id !== id));
  }, []);
  const captureIntake = useCallback((draft: CaptureInitialDraft) => {
    setOpenItemUid(null); setInitialDraft(draft); setCaptureOpen(true);
  }, []);
  const [itemsOpen, setItemsOpen] = useState(false), [openItemUid, setOpenItemUid] = useState<string | null>(null);
  const recoveredVoice = useVoiceRecovery(scope, normalizeEndpoint(connection.endpoint), connection.token);
  const [navigationState, setNavigationState] = useState(() => ({ scope, value: initialNavigation(scope, resumedLaunch) }));
  let currentNavigation = navigationState;
  if (navigationState.scope !== scope) {
    currentNavigation = { scope, value: loadNavigation(scope, false) };
    setNavigationState(currentNavigation);
  }
  const navigation = currentNavigation.value;
  const navigationRef = useRef(currentNavigation); navigationRef.current = currentNavigation;
  const backLayers = useMemo(createBackLayers, []);
  const navigate = useCallback((next: Navigation, internal = false) => {
    const current = navigationRef.current;
    // Async work from a previous connection must never move the new connection's page.
    if (current.scope !== scope) return false;
    if (current.value.level === next.level && current.value.agentId === next.agentId && current.value.sessionId === next.sessionId) return true;
    if (!internal && !window.dispatchEvent(new Event(productBeforeNavigate, { cancelable: true }))) return false;
    const updated = { scope, value: next };
    navigationRef.current = updated; setNavigationState(updated);
    return true;
  }, [scope]);
  useEffect(() => saveNavigation(scope, navigation), [scope, navigation]);
  const enqueue = useCallback((value: SessionEntryRequest, destination = scope) => {
    const entry = { ...value, id: ++entrySequence.current, scope: destination };
    setEntries(current => [...current, entry]);
  }, [scope]);
  const pendingEntry = entries.find(entry => entry.scope === scope);
  const intakeShare = pendingEntry?.ready && pendingEntry.kind === "share" ? pendingEntry.payload : null;
  const intakeShortcut = useMemo(() => pendingEntry?.ready && pendingEntry.kind === "shortcut"
    ? { id: pendingEntry.id, payload: pendingEntry.payload } : null, [pendingEntry]);
  const openSessionTarget = useCallback(async (entry: SessionEntry, signal: AbortSignal) => {
    const startedAt = navigationRef.current;
    try {
      const next = await sessionTargetNavigation(entry.target, startedAt.value, scope, async () => {
        const data = await requestGet<{ agents: Agent[] }>(buildUrl(normalizeEndpoint(connection.endpoint), "/api/agents"), connection.token, signal);
        if (!Array.isArray(data.agents)) throw new Error("无法读取当前连接的 Agent 列表，请稍后重试。");
        return data.agents;
      });
      if (signal.aborted || navigationRef.current.scope !== entry.scope) return;
      if (navigationRef.current !== startedAt) throw new SessionTargetError("当前页面已变化，入口已保留，请重试打开。");
      // Flush even for the same destination: a new-task shortcut may reset its draft.
      if (!window.dispatchEvent(new Event(productBeforeNavigate, { cancelable: true }))) {
        throw new SessionTargetError("当前上传未结束或草稿未能保存，入口已保留，请稍后重试打开。");
      }
      if (!navigate(next, true)) return;
      setSettingsOpen(false); setCaptureOpen(false); setItemsOpen(false); setEntryNotice(null);
      setOpenedTarget(entry.target.sessionId !== null && entry.target.sessionId !== newThreadId ? { scope, target: entry.target } : null);
      setEntries(current => entry.kind === "share" || entry.kind === "shortcut"
        ? current.map(value => value.id === entry.id ? { ...value, ready: true } : value)
        : current.filter(value => value.id !== entry.id));
    } catch (caught) {
      if (!signal.aborted && navigationRef.current.scope === entry.scope) {
        const text = caught instanceof SessionTargetError ? caught.message : "无法核对目标 Agent，请检查连接后重试。";
        setEntryNotice({ scope: entry.scope, id: entry.id, text });
      }
    }
  }, [scope, connection.endpoint, connection.token, navigate]);
  useEffect(() => {
    if (!pendingEntry || pendingEntry.ready) return;
    const controller = new AbortController();
    void openSessionTarget(pendingEntry, controller.signal);
    return () => controller.abort();
  }, [pendingEntry, openSessionTarget, entryRetry]);
  const openComputerSettings = useCallback(() => { setAddingComputer(false); setSettingsOpen(true); }, []);
  async function switchComputer(id: string) {
    const profile = await manager.selectConnectionProfile(id);
    setNavigationState({ scope: profileScope(profile), value: agentPicker() });
  }
  useEffect(() => {
    const back = (event: Event) => {
      if (event.defaultPrevented) return;
      if (handleNavigationBack({ dismissLayer: backLayers.dismiss, current: navigationRef.current.value,
        beforeLeave: () => window.dispatchEvent(new Event(productBeforeNavigate, { cancelable: true })),
        navigate: next => { navigate(next, true); } })) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    window.addEventListener("product-back", back, { capture: true });
    return () => window.removeEventListener("product-back", back, { capture: true });
  }, [backLayers, navigate]);
  async function openFromNotification(target: AttentionTarget, profileId?: string) {
    try {
      const destination = profileId !== undefined && profileId !== connection.id
        ? await manager.selectConnectionProfile(profileId) : connection;
      if ("kind" in target) { openComputerSettings(); return; }
      enqueue({ kind: "notification", target: { ...target, cwd: "" } }, profileScope(destination));
    } catch {
      setEntryNotice({ scope, id: -1, text: "无法切换到通知对应的电脑，请检查连接档案和当前草稿。" });
    }
  }
  useAttention(normalizeEndpoint(connection.endpoint), connection.token, openFromNotification, manager.profiles, connection.id);
  // In-app inbox entries (#77): header button, clipboard offer, launcher shortcut. All save to the current computer.
  const { offer: clipboardLinkOffer, dismiss: dismissClipboard } = useClipboardOffer(Boolean(connection.token) && !inboxSheet);
  useEffect(() => {
    if (!inboxNotice) return;
    const timer = window.setTimeout(() => setInboxNotice(null), inboxNotice.error || inboxNotice.view ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [inboxNotice]);
  // Saved from any entry (sheet, clipboard, shortcut, share sheet): offer 查看, and 撤回 on the computer it went to.
  const inboxSaved = useCallback((saved: InboxSaved) => {
    setInboxNotice({ text: inboxSavedMessage(profileDisplayName(connection), saved), error: false, view: true,
      withdraw: { endpoint: normalizeEndpoint(connection.endpoint), token: connection.token, file: saved.fileName } });
  }, [connection]);
  const withdrawInbox = useCallback((target: InboxTarget) => {
    setInboxNotice({ text: "正在撤回…", error: false });
    void deleteInboxEntry(target, new AbortController().signal)
      .then(result => setInboxNotice({ text: inboxDeletedMessage(result, "已撤回"), error: false }))
      .catch(error => setInboxNotice({ text: `${error instanceof Error ? error.message : "没能撤回"}。可以在「最近存的」里删除`, error: true }));
  }, []);
  const deleteInbox = useCallback((file: string, signal: AbortSignal) =>
    deleteInboxEntry({ endpoint: normalizeEndpoint(connection.endpoint), token: connection.token, file }, signal), [connection]);
  const saveInbox = useCallback(async (text: string, request: string, signal: AbortSignal) => {
    const body = inboxTextBody(text, request);
    if (!body.text) throw new Error("请先填写链接或文字");
    let saved: InboxSaved;
    try { saved = await requestPost<InboxSaved>(buildUrl(normalizeEndpoint(connection.endpoint), "/api/inbox"), connection.token, body, signal); }
    catch (error) { throw inboxFailure(error); }
    signal.throwIfAborted();
    rememberClipboard(window.localStorage, body.text);
    inboxSaved(saved);
  }, [connection, inboxSaved]);
  const loadInboxHistory = useCallback(async (signal: AbortSignal) => {
    try { return (await requestGet<{ items?: InboxItem[] }>(buildUrl(normalizeEndpoint(connection.endpoint), "/api/inbox"), connection.token, signal)).items ?? []; }
    catch (error) { throw inboxListFailure(error); }
  }, [connection]);
  const saveClipboardOffer = useCallback((text: string) => {
    dismissClipboard(text);
    void saveInbox(text, "", new AbortController().signal)
      .catch(error => setInboxNotice({ text: error instanceof Error ? error.message : "没能存进收件箱，请重试", error: true }));
  }, [dismissClipboard, saveInbox]);
  const openInboxFromClipboard = useCallback(async () => {
    setInboxSheet({ text: "" });
    const text = await readClipboardSoon();
    if (text) setInboxSheet(current => current && !current.text ? { text } : current);
  }, []);
  useIntake({
    onShare: payload => {
      if (seenShares.current.has(payload.id)) return;
      seenShares.current.add(payload.id);
      enqueue({ kind: "share", target: { agentId: "codex", sessionId: null }, payload });
    },
    onShortcut: payload => {
      if (payload.target === "inbox") { void openInboxFromClipboard(); return; }
      if (payload.target === "thread") {
        const target = parseAttentionKey(payload.key ?? "");
        if (!target) { setEntryNotice({ scope, id: -1, text: "快捷方式的会话入口无效，无法打开。" }); return; }
        enqueue({ kind: "notification", target: { ...target, title: payload.title ?? "", cwd: "" } });
      } else {
        enqueue({ kind: "shortcut", target: { agentId: "codex", sessionId: newThreadId, title: "新任务", cwd: "" }, payload });
      }
    },
  });
  function openHandoffTarget(target: HandoffTarget) {
    enqueue({ kind: "target", target });
  }
  const withdrawTarget = inboxNotice?.withdraw;
  const inboxNotices = <>
    {clipboardLinkOffer && !inboxSheet && <SystemNotice>剪贴板里有链接：{clipboardPreview(clipboardLinkOffer)}
      <button type="button" className="text-action" onClick={() => saveClipboardOffer(clipboardLinkOffer)}>存进收件箱</button>
      <button type="button" className="text-action" onClick={() => { dismissClipboard(clipboardLinkOffer); setInboxSheet({ text: clipboardLinkOffer }); }}>附要求</button>
      <button type="button" className="text-action" onClick={() => dismissClipboard(clipboardLinkOffer)}>忽略</button>
    </SystemNotice>}
    {inboxNotice && !inboxSheet && <SystemNotice error={inboxNotice.error}>{inboxNotice.text}
      {inboxNotice.view && <button type="button" className="text-action" onClick={() => { setInboxNotice(null); setInboxSheet({ text: "", history: true }); }}>查看</button>}
      {withdrawTarget && <button type="button" className="text-action" onClick={() => withdrawInbox(withdrawTarget)}>撤回</button>}
    </SystemNotice>}
  </>;
  return <BackLayersContext.Provider value={backLayers}><ProductRemoteShell notice={<>{entryNotice?.scope === scope && <SystemNotice error>{entryNotice.text}
      {pendingEntry?.id === entryNotice.id && !pendingEntry.ready && <button type="button" className="text-action" onClick={() => setEntryRetry(value => value + 1)}>重试打开</button>}
      {(pendingEntry?.id !== entryNotice.id || pendingEntry.kind !== "share") && <button type="button" className="text-action" onClick={() => {
        setEntries(current => current.filter(entry => entry.id !== entryNotice.id)); setEntryNotice(null);
      }}>关闭提示</button>}
    </SystemNotice>}{inboxNotices}</>}>
    <BackLayer open={itemsOpen} close={() => setItemsOpen(false)} priority={205}><WorkItemsPage open={itemsOpen} onClose={() => setItemsOpen(false)} onNew={() => { setOpenItemUid(null); setCaptureOpen(true); }} onOpenItem={uid => { setOpenItemUid(uid); setCaptureOpen(true); }} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} /></BackLayer>
    <BackLayer open={captureOpen} close={() => { setCaptureOpen(false); setInitialDraft(undefined); }} priority={210}><CapturePanel initialDraft={initialDraft} itemUid={openItemUid} onOpenTarget={openHandoffTarget} open={captureOpen} onClose={() => { setCaptureOpen(false); setInitialDraft(undefined); }} key={`capture:${scope}:${connection.token}`} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} scope={scope} /></BackLayer>
    {navigation.level === "picker"
      ? <AgentPicker key={scope} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} scope={scope} onSelect={id => navigate(agentList(id))} onOpenSession={(agentId, sessionId) => navigate(agentSession(agentId, sessionId))} onOpenItems={() => setItemsOpen(true)} onOpenSettings={openComputerSettings} onOpenInbox={() => setInboxSheet({ text: "" })} onOpenKnowledge={() => setKnowledgeOpen(true)}
          computerSwitcher={<ComputerSwitcher manager={manager} onSelect={switchComputer} onAdd={() => { setAddingComputer(true); setSettingsOpen(true); }} />} />
      : navigation.agentId !== "codex"
        ? <React.Suspense fallback={<main className="agent-workspace"><p className="inline-loading">正在打开 Agent…</p></main>}><AgentWorkspace navigation={navigation} onNavigate={navigate} onBack={requestNavigationBack} onOpenAgents={() => navigate(agentPicker())} onOpenSettings={openComputerSettings} handoffTarget={handoffTarget} onTargetOpened={targetOpened} onCapture={() => setItemsOpen(true)} voiceRecovery={recoveredVoice.recovery} key={`${scope}:${navigation.agentId}`} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} scope={scope} /></React.Suspense>
        : <Workspace navigation={navigation} onSelectSession={(id, internal) => navigate(id ? agentSession("codex", id) : agentList("codex"), internal)} settingsOpen={settingsOpen} preferences={preferences} onOpenSettings={openComputerSettings} onSettingsTools={setCodexSettings} intakeShare={intakeShare} onShareDone={finishIntakeShare} onInboxSaved={inboxSaved} onCaptureIntake={captureIntake} intakeShortcut={intakeShortcut} onShortcutOpened={shortcutOpened} handoffTarget={handoffTarget} onTargetOpened={targetOpened} onCapture={() => setItemsOpen(true)} voiceRecovery={recoveredVoice.recovery} key={scope} connection={connection} recordComputer={manager.recordComputer} scope={scope} onOpenAgents={() => navigate(agentPicker())} />}
    <FeedbackHost key={`feedback:${scope}`} scope={scope} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} navigation={navigation} page={settingsOpen ? "设置" : navigation.level === "picker" ? "首页" : navigation.level === "session" ? "会话" : "会话列表"} />
    <BackLayer open={settingsOpen} close={() => setSettingsOpen(false)} priority={50}><GlobalSettings key={`settings:${scope}`} manager={manager} addingComputer={addingComputer} settingsOpen={settingsOpen} onClose={() => setSettingsOpen(false)} preferences={preferences} codex={navigation.agentId === "codex" ? codexSettings : null} /></BackLayer>
    <BackLayer open={Boolean(recoveredVoice.notice)} close={recoveredVoice.dismiss} priority={100}>{recoveredVoice.notice && createPortal(<div className="voice-scrim"><section className="voice-sheet" role="dialog" aria-modal="true" aria-label="语音结果已取回">
        <header><strong>语音结果已取回</strong></header>
        <p>{recoveredVoice.notice.message}</p>
        {recoveredVoice.notice.text && <textarea aria-label="取回的语音结果" readOnly value={recoveredVoice.notice.text} rows={4} />}
        <button type="button" className="action-button" onClick={recoveredVoice.dismiss}>关闭提示</button>
      </section></div>, document.body)}</BackLayer>
    {inboxSheet && createPortal(<InboxSheet computer={profileDisplayName(connection)} initialText={inboxSheet.text} onSave={saveInbox}
      onPaste={clipboardReadSupported() ? readClipboard : undefined} loadHistory={loadInboxHistory} onDelete={deleteInbox} focusHistory={inboxSheet.history} notice={inboxNotice} onWithdraw={withdrawTarget && (() => withdrawInbox(withdrawTarget))} onClose={() => setInboxSheet(null)} />, document.body)}
    {knowledgeOpen && createPortal(<KnowledgeSheet computer={profileDisplayName(connection)} endpoint={normalizeEndpoint(connection.endpoint)} token={connection.token} scope={scope} onClose={() => setKnowledgeOpen(false)} />, document.body)}</ProductRemoteShell></BackLayersContext.Provider>;
}

const desktopViewOnlyText = "电脑上的 Codex 没有开放手机控制，这个桌面会话暂时只能查看";

/** The computer an inbox entry went to and its file: 撤回 must reach that computer even after switching. */
type InboxTarget = { endpoint: string; token: string; file: string };

/** `DELETE /api/inbox/:file` on the given computer. */
async function deleteInboxEntry(target: InboxTarget, signal: AbortSignal) {
  try { return await requestDelete<InboxDeleted>(buildUrl(target.endpoint, `/api/inbox/${encodeURIComponent(target.file)}`), target.token, signal); }
  catch (error) { throw inboxDeleteFailure(error); }
}

function Workspace({ navigation, onSelectSession, settingsOpen, preferences, onOpenSettings, onSettingsTools, intakeShare, onShareDone, onInboxSaved, onCaptureIntake, intakeShortcut, onShortcutOpened, handoffTarget, onTargetOpened, onCapture, voiceRecovery, connection, recordComputer, scope, onOpenAgents }: { navigation: Navigation; onSelectSession: (id: string | null, internal?: boolean) => boolean; settingsOpen: boolean; preferences: CodexPreferences; onOpenSettings: () => void; onSettingsTools: (tools: CodexSettingsTools | null) => void; intakeShare: SharePayload | null; onShareDone: (id: string) => void; onInboxSaved: (saved: InboxSaved) => void; onCaptureIntake: (draft: CaptureInitialDraft) => void; intakeShortcut: IntakeShortcut | null; onShortcutOpened: (id: number) => void; handoffTarget: SessionTarget | null; onTargetOpened: () => void; onCapture: () => void; voiceRecovery: VoiceRecoveryPort; connection: ConnectionProfile; recordComputer: (source: ConnectionProfile, data: ConnectionCheck) => void; scope: string; onOpenAgents: () => void }) {
  const scopeAbortRef = useRef(new AbortController());
  const diagnosticJournalRef = useRef(createConnectionJournal());
  const diagnosticEpochRef = useRef(0);
  const desktopPollRef = useRef<AbortController | null>(null);
  const livePollRef = useRef<AbortController | null>(null);
  const threadListRequestRef = useRef<AbortController | null>(null);
  const userInputSubmissionsRef = useRef(new Set<string>());
  const approvalSubmissionsRef = useRef(new Set<string>());
  const desktopInterruptRef = useRef<{ threadId: string; controlToken: string; expectedTurnId: string; clientMessageId: string } | null>(null);
  const endpoint = normalizeEndpoint(connection.endpoint);
  const token = connection.token;
  const deviceRevoked = useDeviceRevoked(endpoint, token);
  const apiGet = <T,>(url: string, auth?: string, signal = scopeAbortRef.current.signal) => requestGet<T>(url, auth, signal);
  const apiPost = <T,>(url: string, auth: string, body: unknown) => requestPost<T>(url, auth, body, scopeAbortRef.current.signal);
  useEffect(() => {
    const controller = new AbortController();
    scopeAbortRef.current = controller;
    return () => { controller.abort(); threadListRequestRef.current?.abort(); };
  }, []);
  const { splitMode, setSplitMode, approvalPolicy, sandboxMode } = preferences;
  const [quotaSwitch, setQuotaSwitch] = useState<{ key: string; options: QuotaSwitchOptions | null; loading: boolean; busy: boolean; error: string; unsupported?: boolean } | null>(null);
  const [switchRecords, setSwitchRecords] = useState(loadSwitchRecords);
  const [switchingChannel, setSwitchingChannel] = useState(false);
  const [voiceOpenRequest, setVoiceOpenRequest] = useState(0);
  const recentThreadsRef = useRef("");
  const voiceRequestSequence = useRef(0);
  const consumedShortcut = useRef<number | null>(null);
  const cancelIntakeShare = useCallback(() => { if (intakeShare) onShareDone(intakeShare.id); }, [intakeShare, onShareDone]);
  const channelAttemptRef = useRef<{ key: string; clientMessageId: string } | null>(null);
  const [sidePaneSize, setSidePaneSize] = useState(defaultSidePaneSize);
  const [topPaneSize, setTopPaneSize] = useState(defaultTopPaneSize);
  const [resizingPane, setResizingPane] = useState<"side" | "top" | null>(null);
  const workspaceCache = useMemo(() => loadWorkspaceCache(scope), [scope]);
  const [threads, setThreads] = useState<ThreadSummary[]>(workspaceCache.threads);
  const [showThreadActivityLayout, setShowThreadActivityLayout] = useState(false);
  const [threadState, setThreadState] = useState<Record<string, ThreadRuntime>>(() => loadThreadRuntimeCache(scope));
  const [cacheSaveResult, setCacheSaveResult] = useState<ThreadCacheSaveResult>({ status: "saved" });
  const newThreadProjectRef = useRef(threadState[newThreadId]?.newThreadCwd);
  useEffect(() => { newThreadProjectRef.current = threadState[newThreadId]?.newThreadCwd; }, [threadState]);
  const [projectPicker, setProjectPicker] = useState<string | null>(null);
  const projectChoiceRef = useRef<{ promise: Promise<string | null>; resolve: (cwd: string | null) => void } | null>(null);
  useEffect(() => () => { projectChoiceRef.current?.resolve(null); projectChoiceRef.current = null; }, []);
  const [selectedDetails, setSelectedDetails] = useState<ThreadSummary | null>(null);
  const isNewThread = navigation.sessionId === newThreadId;
  const selected = navigation.level === "session" && !isNewThread
    ? threads.find(thread => thread.id === navigation.sessionId) ?? (selectedDetails?.id === navigation.sessionId ? selectedDetails : {
      id: navigation.sessionId, threadName: "线程", cwd: null, updatedAt: "", source: "vscode", originator: "desktop",
    } satisfies ThreadSummary) : null;
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [threadPage, setThreadPage] = useState({ offset: 0, hasMore: false, search: "" });
  const [threadRange, setThreadRange] = useState<SessionRange>("recent");
  const [status, setStatus] = useState("准备连接");
  const [liveStatus, setLiveStatus] = useState("live 未检测");
  const [desktopControlStatus, setDesktopControlStatus] = useState("desktop control 未检测");
  const [connectionState, setConnectionState] = useState<"idle" | "testing" | "ok" | "error">("idle");
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => !selected && !isNewThread);
  const previousSplitMode = useRef(splitMode);
  const [copyingMessageDiagnostics, setCopyingMessageDiagnostics] = useState(false);
  const [messageDiagnosticsStatus, setMessageDiagnosticsStatus] = useState("");
  const messageDiagnosticsLock = useRef(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [submittingMessage, setSubmittingMessage] = useState(false);
  const [queueCancelling, setQueueCancelling] = useState<string | null>(null);
  const [activeDesktopThreadId, setActiveDesktopThreadId] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<SubscriptionState>("connecting");
  const [liveStreamFallbackTurnId, setLiveStreamFallbackTurnId] = useState<string | null>(null);
  const [relayStatus, setRelayStatus] = useState<RelayStatus | null>(null);
  const [uploading, setUploading] = useState(false);

  const messagesRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceGridRef = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const listRefreshReady = useRef(false);
  const scrollPositionsRef = useRef<Record<string, number>>(loadReadingPositions(scope));
  const selectedRef = useRef<ThreadSummary | null>(null);
  const activeRuntimeRef = useRef<ThreadRuntime>(defaultRuntime());
  const sendLockRef = useRef(false);
  const forceBottomRef = useRef(false);
  const atBottomRef = useRef(!selected || scrollPositionsRef.current[selected.id] === undefined);
  const activeThreadKey = selected?.id ?? (isNewThread ? newThreadId : "");
  useEffect(() => { diagnosticEpochRef.current++; setMessageDiagnosticsStatus(""); }, [activeThreadKey, settingsOpen]);
  const settingsActions = useRef({ exportMessageDiagnostics, refreshThreads: () => { void loadThreads(); } });
  settingsActions.current = { exportMessageDiagnostics, refreshThreads: () => { void loadThreads(); } };
  useEffect(() => {
    onSettingsTools({ available: Boolean(selected?.id), busy: copyingMessageDiagnostics, message: messageDiagnosticsStatus,
      exportDiagnostics: mode => settingsActions.current.exportMessageDiagnostics(mode), refreshThreads: () => settingsActions.current.refreshThreads() });
    return () => onSettingsTools(null);
  }, [onSettingsTools, selected?.id, copyingMessageDiagnostics, messageDiagnosticsStatus]);
  const activeRuntime = getRuntime(threadState, activeThreadKey);
  const pendingInputId = activeRuntime.userInputs?.[0]?.id;
  const messages = activeRuntime.messages;
  const visibleMessages = useMemo(() => messagesForRender(messages), [messages]);
  const draft = activeRuntime.draft;
  const attachments = activeRuntime.attachments;
  const sending = activeRuntime.sending;
  const loadingMessages = activeRuntime.loading;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const candidates = threads.filter(thread => (sessionInRange(thread.updatedAt, threadRange) || retainCodexThread(thread.id, selected?.id ?? null, getRuntime(threadState, thread.id)))
      && (sourceFilter === "all" || (sourceFilter === "desktop" ? isDesktopSource(thread) : !isDesktopSource(thread))));
    if (!needle) return candidates;
    return candidates.filter((thread) =>
      [thread.threadName, thread.cwd, thread.originator, thread.source]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [threads, query, sourceFilter, threadRange, selected?.id, threadState]);
  const groupedFiltered = useMemo(() => groupThreadsByProject(filtered), [filtered]);

  const workspaceTitle = selected?.threadName || (isNewThread ? "新线程" : "Codex");
  const workspaceCwd = selected?.cwd || (isNewThread ? activeRuntime.newThreadCwd : undefined);
  const workspaceProject = workspaceCwd ? projectGroupLabel(workspaceCwd) : "";
  const workspaceConnectionLabel = connectionState === "ok" ? "已连接" : connectionState === "testing" ? "正在连接" : connectionState === "error" ? "连接不上" : "未连接";
  const workspaceSubtitle =
    selected?.cwd ||
    (connectionState === "ok" ? "已连接电脑" : connectionState === "testing" ? "正在检测连接" : "打开设置连接电脑");
  const chatSubtitle = workspaceCwd || (isNewThread ? "请选择新会话项目" : workspaceSubtitle);
  const isDesktopWatch = activeRuntime.watchMode === "desktop-tail";
  const desktopCapability = activeRuntime.desktopControl;
  const desktopSend = desktopSendControl(activeRuntime, relayStatus?.desktopControl?.mode);
  const nativeDesktop = desktopSend.native;
  const canUseDesktopIpc = Boolean(isDesktopWatch && selected?.id && (desktopCapability ? desktopCapability.token : !nativeDesktop && activeDesktopThreadId === selected.id));
  const canInterrupt = isDesktopWatch ? Boolean(desktopCapability?.canInterrupt && desktopCapability.token && desktopCapability.activeTurnId) : Boolean(activeRuntime.activeTurnId);
  const isDesktopHistoryOnly = Boolean(isDesktopWatch && selected?.id && !canUseDesktopIpc);
  // #63: nothing on the computer accepts desktop control, so this is not a sync delay.
  const desktopViewOnly = isDesktopHistoryOnly && relayStatus?.desktopControl?.reason === "desktop_ipc_missing";
  const isLiveTurnActive = activeRuntime.turnStatus === "starting" || activeRuntime.turnStatus === "inProgress";
  const quotaTurnId = activeRuntime.lastTurn?.turnId ?? "";
  const quotaKey = selected?.id && needsQuotaSwitch(activeRuntime.lastTurn, isLiveTurnActive) && !quotaDismissed(selected.id, quotaTurnId) ? `${selected.id}|${quotaTurnId}` : null;
  const canQueue = Boolean(nativeDesktop && desktopCapability?.queue?.available);
  const desktopQueue = desktopCapability?.queue?.items ?? [];
  const queueSummary = desktopQueue.some(item => item.status === "uncertain") ? "结果待确认，请勿重发"
    : desktopQueue.some(item => item.status === "paused") ? "已暂停"
    : desktopQueue.some(item => item.status === "sending") ? "正在提交" : "任务结束后执行";
  useEffect(() => { setQueueCancelling(null); }, [activeThreadKey]);
  useEffect(() => {
    if (!quotaKey) return;
    const threadId = quotaKey.slice(0, quotaKey.indexOf("|"));
    let cancelled = false;
    setQuotaSwitch({ key: quotaKey, options: null, loading: true, busy: false, error: "" });
    apiGet<QuotaSwitchOptions>(buildUrl(endpoint, `/api/codex/threads/${encodeURIComponent(threadId)}/switch-options`), token)
      .then(options => { if (!cancelled) setQuotaSwitch(current => current?.key === quotaKey ? { ...current, options, loading: false } : current); })
      .catch(error => {
        if (cancelled) return;
        // 404: an older gateway without channel switching, or a thread it cannot read; the failure status still shows.
        const unsupported = (error as { status?: number }).status === 404;
        setQuotaSwitch(current => current?.key === quotaKey ? { ...current, loading: false, unsupported, error: unsupported ? "" : toFriendlyFetchError(error) } : current);
      });
    return () => { cancelled = true; };
  }, [quotaKey, endpoint, token]); // eslint-disable-line react-hooks/exhaustive-deps -- apiGet is recreated every render
  const latestAssistantMessage = [...visibleMessages].reverse().find((message) => message.role === "assistant");
  const latestAssistantMessageId = latestAssistantMessage?.id ?? "";
  const smoothLatestAssistant = Boolean(latestAssistantMessageId && activeRuntime.smoothMessageId === latestAssistantMessageId);
  const smoothPending = Boolean(smoothLatestAssistant && (activeRuntime.sending || isLiveTurnActive));
  const pendingApprovals = activeRuntime.approvals.filter((approval) => ["pending", "submitting", "submitted", "uncertain"].includes(approval.status));
  const sessionStatus = codexSessionStatus(activeRuntime, connectionState === "ok");
  const canControlSelected = Boolean(isNewThread || selected);
  const hasMessageContent = Boolean(draft.trim() || attachments.length > 0);
  const canSubmitMessage = hasMessageContent && canControlSelected && !submittingMessage && (!sending || isLiveTurnActive) && (!(selected && isDesktopSource(selected)) || desktopSend.ready);
  const canSend = canSubmitMessage && !(isLiveTurnActive && nativeDesktop && !canQueue);
  const controlText = canUseDesktopIpc
    ? activeRuntime.sending
      ? nativeDesktop ? "运行中，可选择引导或排队" : "运行中，可继续引导或打断"
      : "发送到所选桌面会话"
    : desktopViewOnly
      ? desktopViewOnlyText
    : isDesktopHistoryOnly
      ? "正在同步桌面控制状态"
    : isLiveTurnActive
      ? "运行中，可发送引导或打断"
    : selected
      ? "发送到当前会话"
      : "发送后创建手机线程";
  const layoutClass = `mode-${splitMode}`;
  const shellStyle = {
    "--side-pane": `${Math.round(sidePaneSize)}px`,
    "--top-pane": `${Math.round(topPaneSize)}px`,
  } as React.CSSProperties;

  function updateRuntime(key: string, updater: (runtime: ThreadRuntime) => ThreadRuntime) {
    if (!key) return;
    setThreadState((current) => ({
      ...current,
      [key]: updater(current[key] ?? defaultRuntime()),
    }));
  }

  function patchRuntime(key: string, patch: Partial<ThreadRuntime>) {
    updateRuntime(key, (runtime) => ({ ...runtime, ...patch }));
  }

  function removeRuntime(key: string) {
    setThreadState((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function loadThreads(options: LoadThreadsOptions = {}) {
    if (options.silent && threadListRequestRef.current) return;
    threadListRequestRef.current?.abort();
    const controller = new AbortController(); threadListRequestRef.current = controller;
    const parent = scopeAbortRef.current.signal, abort = () => controller.abort();
    parent.addEventListener("abort", abort, { once: true });
    if (parent.aborted) controller.abort();
    if (!options.silent) { setLoading(true); setStatus("同步线程中"); }
    try {
      saveConnectionSettings(endpoint, token);
      const search = options.search ?? threadPage.search;
      const range = options.range ?? threadRange;
      const data = await loadThreadList(endpoint, token, controller.signal, options.append ? threadPage.offset : 0, search, range);
      const activeTurns = options.silent ? [] : await loadActiveTurns(endpoint, token, controller.signal).catch(() => []);
      if (controller.signal.aborted) return;
      if (!options.silent || threadPage.offset <= 120) setThreadPage({ offset: data.nextOffset ?? 0, hasMore: data.hasMore ?? false, search });
      const currentWorkspace = workspaceCacheRef.current;
      const retainedThreads = currentWorkspace.threads.filter(thread => retainCodexThread(thread.id, currentWorkspace.selectedId, getRuntime(cacheStateRef.current, thread.id)));
      const activityById = new Map(data.threads.map(thread => [thread.id, { state: thread.state, preview: thread.preview }]));
      if (data.threads.some(hasSessionActivity)) setShowThreadActivityLayout(true);
      const mergedThreads = mergeThreads(
        activeTurns.map((turn) => threadFromLiveTurn(turn)).filter((thread): thread is ThreadSummary => Boolean(thread)),
        data.threads,
        options.append || options.silent ? currentWorkspace.threads : retainedThreads,
      ).filter(thread => sessionInRange(thread.updatedAt, range) || retainCodexThread(thread.id, currentWorkspace.selectedId, getRuntime(cacheStateRef.current, thread.id)))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      setThreads(mergedThreads.map(thread => options.append && !activityById.has(thread.id)
        ? thread : { ...withoutSessionActivity(thread), ...activityById.get(thread.id) }));
      setStatus(`已同步 ${mergedThreads.length} 个线程`);
      if (!options.silent) void refreshActiveDesktopThread();
      for (const turn of activeTurns) {
        applyLiveTurnSnapshot(turn.threadId, turn);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setThreads(current => current.map(withoutSessionActivity));
        setStatus(toFriendlyFetchError(error));
      }
    } finally {
      parent.removeEventListener("abort", abort);
      if (threadListRequestRef.current === controller) { threadListRequestRef.current = null; if (!controller.signal.aborted) setLoading(false); }
    }
  }

  useEffect(() => {
    if (deviceRevoked) return;
    const refresh = () => {
      const sidebar = sidebarRef.current;
      if (!document.hidden && sidebar && (sidebar.classList.contains("open") || (getComputedStyle(sidebar).visibility !== "hidden" && sidebar.getBoundingClientRect().right > 0))) void loadThreads({ silent: true });
    };
    if (listRefreshReady.current) refresh();
    listRefreshReady.current = true;
    const timer = window.setInterval(refresh, sessionListRefreshMs);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); window.removeEventListener("focus", refresh); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarOpen, splitMode, selected?.id, isNewThread, threadRange, threadPage.search, threadPage.offset, deviceRevoked]);

  useEffect(() => {
    if (handoffTarget?.agentId !== 'codex') return;
    const target = handoffTarget; onTargetOpened();
    const known = threads.find(thread => thread.id === target.sessionId);
    void openThread(known ?? { id: target.sessionId, threadName: target.title, cwd: target.cwd || null, updatedAt: new Date().toISOString(), source: 'vscode', originator: 'desktop' });
  }, [handoffTarget, onTargetOpened]);
  useEffect(() => {
    if (!intakeShortcut || consumedShortcut.current === intakeShortcut.id) return;
    const shortcut = intakeShortcut;
    consumedShortcut.current = shortcut.id;
    void startNewThread(newThreadProjectRef.current).then(started => {
      if (scopeAbortRef.current.signal.aborted) return;
      if (started && shortcut.payload.target === "voice") setVoiceOpenRequest(++voiceRequestSequence.current);
      onShortcutOpened(shortcut.id);
    });
    // The shortcut is a one-shot command, independent of subsequent workspace updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intakeShortcut, onShortcutOpened]);
  useEffect(() => {
    if (!intakeAvailable()) return;
    const recent = [...threads].sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || "")).slice(0, 3)
      .map(thread => ({ key: codexAttentionKey(thread.id, isDesktopSource(thread)), title: thread.threadName || "线程" }));
    const serialized = JSON.stringify(recent);
    if (recentThreadsRef.current === serialized) return;
    recentThreadsRef.current = serialized;
    void Intake.setRecentThreads({ threads: recent }).catch(() => { if (recentThreadsRef.current === serialized) recentThreadsRef.current = ""; });
  }, [threads]);
  // F1: no notification for the thread that is on screen.
  useEffect(() => { setAttentionViewing(selected ? codexAttentionKey(selected.id, isDesktopSource(selected)) : null); }, [selected?.id, selected?.source, selected?.originator]);
  useEffect(() => () => setAttentionViewing(null), []);

  async function openThread(thread: ThreadSummary, options: { closeSidebar?: boolean } = {}) {
    if (!onSelectSession(thread.id)) return;
    setSelectedDetails(thread);
    setThreads(current => mergeThreads([thread], current));
    setVoiceOpenRequest(0);
    setStatus("读取线程中");
    forceBottomRef.current = scrollPositionsRef.current[thread.id] === undefined;
    atBottomRef.current = forceBottomRef.current;
    patchRuntime(thread.id, { loading: true, lastAccessedAt: Date.now(), status: "读取线程中" });
    try {
      const shouldUseDesktopTail = isDesktopSource(thread);
      const data = await readThread(endpoint, token, thread, scopeAbortRef.current.signal);
      updateRuntime(thread.id, (runtime) => {
        const reset = Boolean(runtime.generation && data.generation && runtime.generation !== data.generation);
        const historyBrowsing = Boolean(runtime.historyBrowsing && !reset);
        const mergedMessages = capMessages(mergeMessages(reset ? [] : runtime.messages, data.messages), { historyBrowsing });
        return {
          ...runtime,
          ...turnProgressPatch(reset ? { ...runtime, lastTurn: null, turnStatus: "idle", activity: undefined, sending: false, activeTurnId: null, activityEvidence: null, statusTurnId: null } : runtime, { ...data, activityEvidence: data.activityEvidence ?? null, activeTurnId: data.activeTurnId ?? null }),
          sourceConnected: true,
          messages: mergedMessages,
          loaded: true,
          cursor: data.cursor ?? runtime.cursor,
          generation: data.generation,
          historyBefore: historyBrowsing ? runtime.historyBefore : data.windowStart,
          historyBrowsing,
          watchMode: shouldUseDesktopTail ? "desktop-tail" : "none",
          watching: shouldUseDesktopTail,
          readonlyReason: shouldUseDesktopTail
            ? "当前通过桌面 session 日志实时读取；发送会优先进入电脑 Codex。Windows 走 Desktop IPC，macOS 走可见 UI 注入。"
            : "",
          status: shouldUseDesktopTail
            ? `桌面实时监听中，保留 ${messagesForRender(mergedMessages).length} 条记录`
            : `已打开 ${messagesForRender(mergedMessages).length} 条记录`,
        };
      });
      patchRuntime(thread.id, {
        loaded: true,
        loading: false,
      });
      setStatus(data.messages.length > 0 ? "已同步最新记录，原有记录已保留" : "已打开线程，原有记录已保留");
      if (options.closeSidebar) setSidebarOpen(false);
      if (scrollPositionsRef.current[thread.id] !== undefined) requestAnimationFrame(() => {
        if (selectedRef.current?.id === thread.id && messagesRef.current) messagesRef.current.scrollTop = scrollPositionsRef.current[thread.id];
      });
    } catch (error) {
      setStatus(toFriendlyFetchError(error));
      patchRuntime(thread.id, { status: toFriendlyFetchError(error) });
    } finally {
      patchRuntime(thread.id, { loading: false });
    }
  }

  async function checkLiveStatus() {
    try {
      const data = await apiGet<{ ok: boolean; mode: string; error?: string }>(buildUrl(endpoint, "/api/live/health"), token);
      setLiveStatus(data.ok ? `live 已连接：${data.mode}` : `live 不可用：${data.error ?? "未知错误"}`);
    } catch (error) {
      setLiveStatus(`live 不可用：${toFriendlyFetchError(error)}`);
    }
    try {
      const data = await apiGet<{ ok: boolean; mode: string; error?: string }>(buildUrl(endpoint, "/api/desktop/control/health"), token);
      setDesktopControlStatus(data.ok ? `desktop control 已连接：${data.mode}` : `desktop control 不可用：${data.error ?? "未知错误"}`);
    } catch (error) {
      setDesktopControlStatus(`desktop control 不可用：${toFriendlyFetchError(error)}`);
    }
  }

  async function refreshRelayStatus(): Promise<RelayStatus> {
    const data = await apiGet<RelayStatus>(buildUrl(endpoint, "/api/status"), token);
    setRelayStatus(data);
    if (data.live) {
      setLiveStatus(data.live.ok ? `live 已连接：${data.live.mode}` : `live 不可用：${data.live.error ?? "未知错误"}`);
    }
    if (data.desktopControl) {
      setDesktopControlStatus(
        data.desktopControl.ok ? `desktop control 已连接：${data.desktopControl.mode}` : `desktop control 不可用：${data.desktopControl.error ?? "未知错误"}`,
      );
    }
    if (data.activeDesktopThread?.id) setActiveDesktopThreadId(data.activeDesktopThread.id);
    return data;
  }

  async function refreshActiveDesktopThread() {
    try {
      const data = await apiGet<DesktopActiveResponse>(buildUrl(endpoint, "/api/desktop/active"), token);
      setActiveDesktopThreadId(data.thread?.id ?? null);
    } catch {
      setActiveDesktopThreadId(null);
    }
  }

  async function openActiveDesktopThread() {
    setStatus("定位桌面当前窗口");
    try {
      const data = await apiGet<{ thread: ThreadSummary | null }>(buildUrl(endpoint, "/api/desktop/active"), token);
      if (!data.thread) {
        setStatus("未找到桌面线程");
        return;
      }
      setActiveDesktopThreadId(data.thread.id);
      const existing = threads.find((thread) => thread.id === data.thread?.id) ?? data.thread;
      await openThread(existing, { closeSidebar: true });
    } catch (error) {
      setStatus(toFriendlyFetchError(error));
    }
  }

  function chooseNewThreadProject(cwd: string | null) {
    const pending = projectChoiceRef.current;
    projectChoiceRef.current = null;
    setProjectPicker(null);
    pending?.resolve(cwd);
  }

  function requestNewThreadProject(): Promise<string | null> {
    if (projectChoiceRef.current) return projectChoiceRef.current.promise;
    let resolve!: (cwd: string | null) => void;
    const promise = new Promise<string | null>(done => { resolve = done; });
    projectChoiceRef.current = { promise, resolve };
    setProjectPicker(selected?.cwd ?? newThreadProjectRef.current ?? "");
    return promise;
  }

  async function startNewThread(cwd?: string) {
    const project = cwd || await requestNewThreadProject();
    if (!project || scopeAbortRef.current.signal.aborted || !onSelectSession(newThreadId)) return false;
    newThreadProjectRef.current = project;
    setVoiceOpenRequest(0);
    patchRuntime(newThreadId, { messages: [], newThreadCwd: project, loaded: true, status: "新线程" });
    setSidebarOpen(false);
    setStatus("新线程");
    return true;
  }

  function editDraft(value: string) {
    if (!activeThreadKey && !onSelectSession(newThreadId)) return;
    patchRuntime(activeThreadKey || newThreadId, { draft: value, desktopSendFeedback: undefined });
    if (!selected && !newThreadProjectRef.current) void startNewThread();
  }

  async function openNewThreadVoice() {
    if (!await startNewThread(newThreadProjectRef.current)) return;
    setVoiceOpenRequest(++voiceRequestSequence.current);
  }

  async function openUploadFiles() {
    if (!selected && !newThreadProjectRef.current && !await startNewThread()) return;
    uploadInputRef.current?.click();
  }

  async function sendMessage(delivery?: "steer" | "queue") {
    if (sendLockRef.current || !(delivery === "steer" ? canSubmitMessage : canSend)) return;
    sendLockRef.current = true;
    setSubmittingMessage(true);
    try { await submitMessage(delivery); }
    finally { sendLockRef.current = false; setSubmittingMessage(false); }
  }

  async function submitMessage(delivery?: "steer" | "queue") {
    const threadKey = activeThreadKey;
    const runtime = getRuntime(threadState, threadKey);
    const userText = runtime.draft.trim();
    const pendingAttachments = runtime.attachments;
    const message = composeMessageWithAttachments(userText, pendingAttachments);
    if (!threadKey || !message) return;
    if (!selected && !runtime.newThreadCwd) { void startNewThread(); return; }
    const clientMessageId = runtime.pendingMessageText === message && runtime.pendingMessageId ? runtime.pendingMessageId : crypto.randomUUID();
    patchRuntime(threadKey, { pendingMessageId: clientMessageId, pendingMessageText: message });
    const control = desktopSendControl(runtime, relayStatus?.desktopControl?.mode);
    const mode = control.native ? delivery ?? (control.guard?.expectedTurnId ? "queue" : "start") : "auto";
    const sendRoute = await resolveSendRoute();
    if (sendRoute === "desktop") {
      const result = await sendDesktopMessage(threadKey, message, userText, pendingAttachments, clientMessageId, mode, control.guard);
      if (result === "sent") {
        return;
      }
    }
    if (sending && activeRuntime.activeTurnId && selected?.id) {
      await steerActiveTurn(threadKey, selected.id, activeRuntime.activeTurnId, message, userText, pendingAttachments, clientMessageId);
      return;
    }
    if (sending) {
      return;
    }
    const targetThread = selected;
    patchRuntime(threadKey, {
      sending: true,
      draft: "",
      attachments: [],
      status: "启动 Codex turn",
      turnStatus: "starting", activityEvidence: null, statusTurnId: null, sourceConnected: true,
      lastTurnError: "",
    });
    setStatus("启动 Codex turn");
    forceBottomRef.current = true;
    const optimistic: CodexMessage = {
      id: `local-${Date.now()}`,
      timestamp: new Date().toISOString(),
      role: "user",
      text: message,
      kind: "local",
      attachments: pendingAttachments,
    };
    updateRuntime(threadKey, (runtime) => ({ ...runtime, messages: [...runtime.messages, optimistic] }));
    try {
      const data = await apiPost<LiveTurnSnapshot>(
        buildUrl(endpoint, "/api/live/turns"),
        token,
        {
          threadId: targetThread?.id,
          message,
          clientMessageId,
          cwd: targetThread?.cwd ?? runtime.newThreadCwd,
          approvalPolicy,
          sandbox: sandboxMode,
        },
      );
      void attentionAfterSend();
      const createdThread = data.thread ?? {
        id: data.threadId,
        threadName: `手机: ${firstLine(userText) || attachmentSummaryText(pendingAttachments) || "新线程"}`,
        updatedAt: new Date().toISOString(),
        cwd: targetThread?.cwd ?? runtime.newThreadCwd ?? null,
        source: "appServer",
        originator: "Codex app-server",
      };
      const baseMessages = threadKey === data.threadId ? [...getRuntime(threadState, threadKey).messages, optimistic] : [optimistic];
      patchRuntime(data.threadId, {
        pendingMessageId: undefined, pendingMessageText: undefined,
        messages: capMessages(mergeMessagesById(baseMessages, data.messages)),
        loaded: true,
        watchMode: "none",
        watching: false,
        readonlyReason: "已由手机 Relay 接管；后续发送、引导、打断都会走手机控制通道。",
        status: turnStatusText(data.status),
        sending: data.status === "starting" || data.status === "inProgress",
        activeTurnId: data.status === "starting" || data.status === "inProgress" ? data.turnId : null,
        turnStatus: data.status, statusTurnId: data.turnId, sourceConnected: data.connected !== false,
        activityEvidence: readActivityEvidence(data.activityEvidence),
        ...(data.lastTurn !== undefined ? { lastTurn: data.lastTurn } : {}),
        lastEventCount: data.eventCount,
        lastTurnError: data.error ?? "",
        approvals: data.approvals ?? [],
      });
      if (threadKey !== data.threadId) {
        removeRuntime(threadKey);
      }
      setStatus(resultStatus(data.lastTurn)?.label ?? "已启动本轮");
      if (!targetThread || targetThread.id !== data.threadId) {
        setSelectedDetails(createdThread);
        setThreads(current => mergeThreads([createdThread], current));
        onSelectSession(createdThread.id, true);
      }
      void loadThreads();
    } catch (error) {
      const unknownProject = !targetThread && (error as { code?: string }).code === "unknown_project";
      if (unknownProject) {
        newThreadProjectRef.current = undefined;
        void startNewThread();
      }
      setStatus(toFriendlyFetchError(error));
      updateRuntime(threadKey, current => ({ ...current,
        ...(unknownProject ? { newThreadCwd: undefined, pendingMessageId: undefined, pendingMessageText: undefined,
          messages: current.messages.filter(item => item.id !== optimistic.id) } : {}),
        sending: false,
        draft: unknownProject ? [runtime.draft, current.draft].filter(Boolean).join("\n\n") : userText,
        attachments: unknownProject ? [...pendingAttachments, ...current.attachments.filter(item => !pendingAttachments.some(previous => previous.id === item.id))] : pendingAttachments,
        status: toFriendlyFetchError(error),
        turnStatus: "failed",
        lastTurnError: toFriendlyFetchError(error),
      }));
    }
  }

  /**
   * F6: continue this same thread on another channel, or go back to the original one. Desktop threads
   * get the turn through the desktop (visible there); otherwise the gateway resumes the thread.
   */
  async function switchChannel(model: string, kind: "quota" | "return") {
    const source = selected;
    if (!source?.id || switchingChannel) return;
    const threadKey = source.id, record = switchRecords[threadKey], options = kind === "quota" ? quotaSwitch?.options ?? null : null;
    const goingHome = kind === "return" || model === record?.homeModel;
    const toLabel = goingHome ? record?.homeLabel ?? model : options?.alternatives.find(item => item.slug === model)?.channelLabel ?? model;
    const fromLabel = kind === "quota" ? options?.channelLabel ?? null : record?.toLabel ?? null;
    const message = switchPrompt(goingHome && kind === "return" ? "return" : "quota", fromLabel, toLabel);
    const key = `${kind}|${threadKey}|${activeRuntime.lastTurn?.turnId ?? ""}|${model}`;
    const attempt = channelAttemptRef.current?.key === key ? channelAttemptRef.current : { key, clientMessageId: crypto.randomUUID() };
    channelAttemptRef.current = attempt;
    const fail = (detail: string) => {
      if (kind === "quota") setQuotaSwitch(current => current ? { ...current, busy: false, error: detail } : current);
      setStatus(detail);
    };
    setSwitchingChannel(true);
    if (kind === "quota") setQuotaSwitch(current => current ? { ...current, busy: true, error: "" } : current);
    try {
      const control = desktopSendControl(activeRuntimeRef.current, relayStatus?.desktopControl?.mode);
      if (isDesktopSource(source) && control.native) {
        // #30: say why when the desktop cannot take the turn yet, instead of repeating the quota error.
        if (!control.ready) { fail(switchNotReadyDetail); return; }
        const before = activeRuntimeRef.current;
        const delivered = await sendDesktopMessage(threadKey, message, "", [], attempt.clientMessageId, "start", control.guard, true, model);
        if (delivered === "rejected") { channelAttemptRef.current = null; fail(rejectedSwitchDetail(before, activeRuntimeRef.current)); return; }
        // Keep the attempt (same message ID) so a retry cannot send the turn twice.
        if (delivered === "uncertain") { fail(switchUncertainDetail); return; }
      } else {
        const next = await apiPost<LiveTurnSnapshot>(buildUrl(endpoint, "/api/live/turns"), token,
          { threadId: threadKey, message, clientMessageId: attempt.clientMessageId, cwd: source.cwd, approvalPolicy, sandbox: sandboxMode, model });
        void attentionAfterSend();
        const running = next.status === "starting" || next.status === "inProgress";
        updateRuntime(threadKey, runtime => ({
          ...runtime, messages: capMessages(mergeMessagesById(runtime.messages, next.messages ?? []), runtime), loaded: true, watchMode: "none", watching: false,
          readonlyReason: "已由手机 Relay 接管；后续发送、引导、打断都会走手机控制通道。",
          status: turnStatusText(next.status), sending: running, activeTurnId: running ? next.turnId : null,
          turnStatus: next.status, statusTurnId: next.turnId, sourceConnected: next.connected !== false,
          activityEvidence: readActivityEvidence(next.activityEvidence), ...(next.lastTurn !== undefined ? { lastTurn: next.lastTurn } : {}),
          lastEventCount: next.eventCount, lastTurnError: next.error ?? "", approvals: next.approvals ?? [],
        }));
      }
      channelAttemptRef.current = null;
      const failedTurn = activeRuntime.lastTurn?.turnId;
      if (kind === "quota" && failedTurn) dismissQuota(threadKey, failedTurn);
      setQuotaSwitch(null);
      setSwitchRecords(records => saveSwitchRecord(records, threadKey, goingHome ? null : {
        homeModel: record?.homeModel ?? options?.model ?? model, homeLabel: record?.homeLabel ?? options?.channelLabel ?? "原渠道",
        toModel: model, toLabel, resetAt: record?.resetAt ?? options?.resetAt ?? null, at: new Date().toISOString(),
      }));
      setStatus(goingHome ? `已换回「${toLabel}」` : `已换到「${toLabel}」接着做`);
    } catch (error) {
      // The gateway answered: a retry is a new attempt. No answer: retry the same one, so it runs at most once.
      if ((error as { status?: number }).status) channelAttemptRef.current = null;
      fail(toFriendlyFetchError(error));
    } finally {
      setSwitchingChannel(false);
    }
  }

  async function resolveSendRoute(): Promise<SendRoute> {
    if (!selected?.id || !isDesktopSource(selected)) return "relay";
    if (desktopSend.native) return "desktop";
    try {
      const data = await apiGet<DesktopActiveResponse>(buildUrl(endpoint, "/api/desktop/active"), token);
      setActiveDesktopThreadId(data.thread?.id ?? null);
      const isCurrentDesktopStream = data.thread?.id === selected.id && data.source === "ipc-stream";
      patchRuntime(selected.id, {
        watchMode: "desktop-tail",
        watching: isCurrentDesktopStream,
        readonlyReason: isCurrentDesktopStream
          ? "已确认桌面当前窗口正在同步这个线程；发送会优先进入电脑 Codex 当前窗口。"
          : "这是桌面来源线程；发送会先尝试电脑 Codex。Windows 使用 Desktop IPC，macOS 使用可见 UI 注入。",
      });
      return "desktop";
    } catch {
      return "desktop";
    }
  }

  async function sendDesktopMessage(
    threadKey: string,
    message: string,
    restoreDraft: string,
    pendingAttachments: PendingAttachment[],
    clientMessageId: string,
    requestedMode: "auto" | "start" | "steer" | "queue",
    capturedGuard: ReturnType<typeof desktopSendControl>["guard"],
    handoffSubmission = false,
    /** F6: start this turn on another model (the switch turn); the gateway keeps the thread's permissions. */
    switchModel?: string,
  ): Promise<"sent" | "fallback" | "confirmed" | "queued" | "uncertain" | "rejected"> {
    const outcome = (delivery: 'confirmed' | 'queued' | 'uncertain' | 'rejected') => handoffSubmission ? delivery : 'sent' as const;
    if (scopeAbortRef.current.signal.aborted || !selected?.id) return handoffSubmission ? 'rejected' : 'fallback';
    if (sending && !activeRuntime.sending) return handoffSubmission ? 'rejected' : 'fallback';
    if (selected.id !== threadKey || selectedRef.current?.id !== threadKey) return outcome('rejected');
    const control = desktopSendControl(activeRuntimeRef.current, relayStatus?.desktopControl?.mode);
    if (!control.ready || (handoffSubmission && !control.native)) {
      const detail = relayStatus?.desktopControl?.reason === "desktop_ipc_missing"
        ? `${desktopViewOnlyText}；草稿已保留。` : "正在同步桌面控制状态，请稍后手动发送；草稿已保留。";
      patchRuntime(threadKey, { status: detail, desktopSendFeedback: detail });
      setStatus(detail);
      return outcome('rejected');
    }
    const native = control.native;
    const mode = native ? requestedMode : "auto";
    const postingText = mode === "queue" ? "正在加入待发队列…" : mode === "steer" ? "正在发送引导…" : "正在发送到桌面 Codex…";
    patchRuntime(threadKey, {
      ...(!native ? { sending: true, turnStatus: "inProgress" as const, activity: "thinking" as const, activityEvidence: null, statusTurnId: null, draft: "", attachments: [] } : {}),
      desktopSendFeedback: postingText,
      status: postingText,
      lastTurnError: "",
    });
    forceBottomRef.current = true;
    setStatus(postingText);
    const submittedAt = new Date().toISOString();

    try {
      const data = await apiPost<DesktopControlResponse>(
        buildUrl(endpoint, `/api/desktop/control/threads/${encodeURIComponent(selected.id)}/messages`),
        token,
        {
          message,
          clientMessageId,
          cwd: selected.cwd,
          mode,
          ...(native ? capturedGuard : control.guard),
          ...(switchModel ? { model: switchModel } : {}),
        },
      );
      if (data.ok || data.delivery) void attentionAfterSend();
      if (!data.ok && !data.delivery) throw new Error(data.error ?? "Desktop 控制请求失败");
      if (data.action === "queue-message") {
        updateRuntime(threadKey, runtime => ({ ...runtime, ...desktopControlResponsePatch(runtime, data, clientMessageId) }));
        setStatus(data.delivery === 'confirmed' ? "已排队，当前任务结束后执行" : "排队结果待确认，请勿重复发送");
        return outcome(data.delivery === 'confirmed' ? 'queued' : 'uncertain');
      }
      const optimistic: CodexMessage = {
        id: `desktop-local-${clientMessageId}`,
        clientMessageId,
        timestamp: submittedAt,
        role: "user",
        text: message,
        kind: "local",
        attachments: pendingAttachments,
      };
      if (!native || data.delivery === "confirmed") updateRuntime(threadKey, (runtime) => ({ ...runtime, messages: capMessages(mergeMessagesById(runtime.messages, [optimistic]), runtime) }));
      if (data.delivery) {
        updateRuntime(threadKey, runtime => ({ ...runtime, ...desktopControlResponsePatch(runtime, data, clientMessageId) }));
        setStatus(data.delivery === "confirmed" ? "桌面已确认收到消息" : "提交结果待确认，正在同步会话");
        return outcome(data.delivery === 'confirmed' ? 'confirmed' : 'uncertain');
      }
      patchRuntime(threadKey, { pendingMessageId: undefined, pendingMessageText: undefined });
      const statusText = data.warning ? "已提交到桌面 Codex，等待同步确认" : desktopActionText(data.action);
      patchRuntime(threadKey, {
        status: statusText,
        desktopSendFeedback: statusText,
        turnStatus: "inProgress",
        sending: true,
        watching: true,
        readonlyReason:
          data.mode === "macos-ui-injector-control"
            ? data.warning
              ? "已通过 macOS 可见 UI 注入；如果手机端稍后才出现记录，属于桌面日志同步延迟。"
              : "已通过 macOS 可见 UI 注入；手机发送会粘贴到电脑 Codex 当前线程。"
            : "已接入 Desktop IPC；手机发送会进入电脑 Codex 当前线程。",
      });
      setStatus(statusText);
      return outcome('uncertain');
    } catch (error) {
      const detail = toFriendlyFetchError(error);
      const rejected = [400, 401, 403, 409, 429].includes((error as { status?: number }).status ?? 0);
      updateRuntime(threadKey, runtime => {
        const confirmed = desktopMessageReceived(runtime, clientMessageId);
        if (native && confirmed) return runtime;
        return {
          ...runtime,
          ...desktopRejectedSendPatch(runtime, (error as { code?: unknown })?.code, clientMessageId),
          ...(native && !rejected ? desktopControlResponsePatch(runtime, { action: mode === "queue" ? "queue-message" : mode === "steer" ? "steer-turn" : "start-turn", delivery: "uncertain" }, clientMessageId) : {}),
          ...(!native ? {
            sending: false, turnStatus: "failed" as const,
            draft: runtime.draft || restoreDraft,
            attachments: runtime.attachments.length ? runtime.attachments : pendingAttachments,
          } : {}),
          desktopSendFeedback: undefined,
          status: detail,
          lastTurnError: detail,
        };
      });
      if (selectedRef.current?.id === threadKey && !(native && desktopMessageReceived(activeRuntimeRef.current, clientMessageId))) setStatus(detail);
      const received = native && desktopMessageReceived(activeRuntimeRef.current, clientMessageId);
      const queued = activeRuntimeRef.current.desktopControl?.queue?.items.some(item => item.clientMessageId === clientMessageId);
      return outcome(received ? queued ? 'queued' : 'confirmed' : rejected ? 'rejected' : 'uncertain');
    }
  }

  async function cancelQueuedMessage(clientMessageId: string) {
    if (!selected?.id || queueCancelling) return;
    const threadId = selected.id;
    setQueueCancelling(clientMessageId);
    try {
      await apiPost(buildUrl(endpoint, `/api/desktop/control/threads/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(clientMessageId)}/cancel`), token, {});
      patchRuntime(threadId, { desktopSendFeedback: "已取消待发消息" });
      setStatus("已取消待发消息");
    } catch (error) { setStatus(toFriendlyFetchError(error)); }
    finally { setQueueCancelling(null); }
  }

  async function steerActiveTurn(
    threadKey: string,
    threadId: string,
    turnId: string,
    message: string,
    restoreDraft: string,
    pendingAttachments: PendingAttachment[],
    clientMessageId: string,
  ) {
    patchRuntime(threadKey, { draft: "", attachments: [], status: "发送引导中" });
    const optimistic: CodexMessage = {
      id: `steer-local-${Date.now()}`,
      timestamp: new Date().toISOString(),
      role: "user",
      text: message,
      kind: "steeringUserMessage",
      attachments: pendingAttachments,
    };
    updateRuntime(threadKey, (runtime) => ({ ...runtime, messages: [...runtime.messages, optimistic] }));
    try {
      const data = await apiPost<{ turn: LiveTurnSnapshot }>(buildUrl(endpoint, `/api/live/turns/${encodeURIComponent(turnId)}/steer`), token, {
        threadId,
        message, clientMessageId,
      });
      applyLiveTurnSnapshot(threadKey, data.turn);
      patchRuntime(threadKey, { pendingMessageId: undefined, pendingMessageText: undefined });
      setStatus("已发送引导");
    } catch (error) {
      const detail = toFriendlyFetchError(error);
      patchRuntime(threadKey, { draft: restoreDraft, attachments: pendingAttachments, status: detail, lastTurnError: detail });
      setStatus(detail);
    }
  }

  async function interruptActiveTurn() {
    const threadKey = activeThreadKey;
    if (!threadKey || !selected?.id || !canInterrupt) return;
    patchRuntime(threadKey, { status: "发送打断请求" });
    setStatus("发送打断请求");
    if (isDesktopWatch) {
      let clientMessageId: string | undefined;
      try {
        const controlToken = desktopCapability!.token!, expectedTurnId = desktopCapability!.activeTurnId!;
        const previous = desktopInterruptRef.current;
        const guard = previous?.threadId === selected.id && previous.controlToken === controlToken && previous.expectedTurnId === expectedTurnId
          ? previous : { threadId: selected.id, controlToken, expectedTurnId, clientMessageId: crypto.randomUUID() };
        desktopInterruptRef.current = guard;
        clientMessageId = guard.clientMessageId;
        patchRuntime(threadKey, { desktopInterrupt: { clientMessageId, delivery: "submitted" } });
        const data = await apiPost<DesktopControlResponse>(
          buildUrl(endpoint, `/api/desktop/control/threads/${encodeURIComponent(selected.id)}/interrupt`),
          token,
          { controlToken: guard.controlToken, expectedTurnId: guard.expectedTurnId, clientMessageId: guard.clientMessageId },
        );
        if (!data.ok && !data.delivery) throw new Error(data.error ?? "Desktop 打断失败");
        const text = data.delivery === "confirmed" ? data.turnStatus === "interrupted" ? "桌面已确认打断" : "桌面任务已结束" : "打断结果待确认，正在同步会话";
        updateRuntime(threadKey, runtime => ({ ...runtime, ...desktopInterruptResponsePatch(runtime, data, guard.clientMessageId) }));
        setStatus(text);
      } catch (error) {
        const detail = toFriendlyFetchError(error);
        const rejected = [400, 401, 403, 409, 429].includes((error as { status: number }).status);
        const interruptedId = clientMessageId;
        if (!rejected && interruptedId) updateRuntime(threadKey, runtime => ({ ...runtime, ...desktopInterruptResponsePatch(runtime, { delivery: "uncertain" }, interruptedId) }));
        else patchRuntime(threadKey, { desktopInterrupt: undefined, status: detail, lastTurnError: detail });
        setStatus(detail);
      }
      return;
    }
    if (!activeRuntime.activeTurnId) return;
    try {
      const data = await apiPost<{ turn: LiveTurnSnapshot }>(
        buildUrl(endpoint, `/api/live/turns/${encodeURIComponent(activeRuntime.activeTurnId)}/interrupt`),
        token,
        { threadId: selected.id },
      );
      applyLiveTurnSnapshot(threadKey, data.turn);
      setStatus("已打断");
    } catch (error) {
      const detail = toFriendlyFetchError(error);
      patchRuntime(threadKey, { status: detail, lastTurnError: detail });
      setStatus(detail);
    }
  }

  async function uploadFiles(files: FileList | File[] | null, targetKey = activeThreadKey || newThreadId, signal = scopeAbortRef.current.signal) {
    if (!files || files.length === 0) return true;
    if (!token.trim()) {
      setStatus("请先填写 Token");
      return false;
    }
    if (targetKey === newThreadId && !newThreadProjectRef.current && !await startNewThread()) return false;
    signal.throwIfAborted();
    setUploading(true);
    setStatus("上传文件中");
    let uploadedAttachments: PendingAttachment[] = [];
    try {
      uploadedAttachments = await uploadAttachments(endpoint, token, Array.from(files), signal);
      signal.throwIfAborted();
      scopeAbortRef.current.signal.throwIfAborted();
      if (!activeThreadKey && targetKey === newThreadId) {
        onSelectSession(newThreadId, true);
      }
      updateRuntime(targetKey, (runtime) => {
        const existing = runtime.attachments ?? [];
        return {
          ...runtime,
          attachments: [...existing, ...uploadedAttachments],
          loaded: true,
          status: `已上传 ${uploadedAttachments.length} 个文件`,
        };
      });
      setStatus(`已上传 ${uploadedAttachments.length} 个文件`);
      void refreshRelayStatus().catch(() => undefined);
      return true;
    } catch (error) {
      revokeAttachmentPreviews(uploadedAttachments);
      if (!signal.aborted && !scopeAbortRef.current.signal.aborted) setStatus(toFriendlyFetchError(error));
      return false;
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  }

  async function chooseIntakeShare(action: ShareAction, signal: AbortSignal) {
    if (!intakeShare) return;
    const payload = intakeShare;
    const files = await shareFiles(payload, (input, init) => fetch(input, { ...init, signal }));
    signal.throwIfAborted(); scopeAbortRef.current.signal.throwIfAborted();
    const detail = shareText(payload);
    if (action === "capture") {
      onCaptureIntake({ key: payload.id, detail, files });
    } else {
      if (action === "current" && !selected) throw new Error("请先打开一个线程");
      const targetKey = action === "new-task" ? newThreadId : selected!.id;
      if (action === "new-task" && !await startNewThread(newThreadProjectRef.current)) throw new Error("当前草稿未能保存，请保留当前页面并重试。");
      if (!await uploadFiles(files, targetKey, signal)) throw new Error("附件未能上传，分享内容仍保留，请连接电脑后重试。");
      signal.throwIfAborted(); scopeAbortRef.current.signal.throwIfAborted();
      updateRuntime(targetKey, runtime => ({ ...runtime, loaded: true,
        draft: [runtime.draft, detail].filter(Boolean).join("\n\n") }));
      setStatus("分享内容已填入草稿，请确认后发送");
    }
    onShareDone(payload.id);
  }

  async function saveIntakeToInbox(request: string, signal: AbortSignal) {
    if (!intakeShare) return;
    const payload = intakeShare, body = inboxBody(payload, request);
    if (!body.text) throw new Error("收件箱只收文字和链接");
    let saved: InboxSaved;
    try { saved = await requestPost<InboxSaved>(buildUrl(endpoint, "/api/inbox"), token, body, signal); }
    catch (error) { throw inboxFailure(error); }
    signal.throwIfAborted(); scopeAbortRef.current.signal.throwIfAborted();
    onInboxSaved(saved);
    onShareDone(payload.id);
  }

  function removeAttachment(attachmentId: string) {
    const targetKey = activeThreadKey || newThreadId;
    updateRuntime(targetKey, (runtime) => {
      const removed = runtime.attachments.find((attachment) => attachment.id === attachmentId);
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      return {
        ...runtime,
        attachments: runtime.attachments.filter((attachment) => attachment.id !== attachmentId),
      };
    });
  }

  const { applyLiveTurnSnapshot, applyDesktopStreamSnapshot, applyDesktopDelta, watchDesktopDelta, pollLiveTurn } = createRuntimeSync({
    getRuntime: () => activeRuntimeRef.current,
    getSignal: () => scopeAbortRef.current.signal,
    updateRuntime,
    read: <T,>(route: string, signal: AbortSignal) => apiGet<T>(buildUrl(endpoint, route), token, signal),
  });

  async function respondUserInput(request: UserInputRequest, answers: Record<string, string[]>) {
    if (request.threadId !== activeThreadKey || userInputSubmissionsRef.current.has(request.id)) return;
    const signal = scopeAbortRef.current.signal;
    const threadKey = request.threadId;
    userInputSubmissionsRef.current.add(request.id);
    const patchInput = (status: UserInputRequest["status"]) => updateRuntime(threadKey, runtime => ({
      ...runtime, userInputs: runtime.userInputs?.map(item => item.id === request.id ? { ...item, status } : item),
    }));
    patchInput("submitting");
    try {
      const route = request.kind === "relay"
        ? `/api/live/turns/${encodeURIComponent(request.turnId)}/user-inputs/${encodeURIComponent(request.id)}/respond`
        : `/api/desktop/threads/${encodeURIComponent(threadKey)}/user-inputs/${encodeURIComponent(request.id)}/respond`;
      const result = await apiPost<{ status?: "resolved" | "submitted" | "uncertain"; turn?: LiveTurnSnapshot }>(buildUrl(endpoint, route), token, request.kind === "relay" ? { threadId: threadKey, answers } : { answers });
      if (signal.aborted) return;
      if (result.turn) {
        const input = result.turn.userInputs?.find(item => item.id === request.id);
        if (input) patchInput(input.status);
        else updateRuntime(threadKey, runtime => ({ ...runtime, userInputs: runtime.userInputs?.filter(item => item.id !== request.id) }));
      }
      else if (result.status === "resolved") updateRuntime(threadKey, runtime => ({ ...runtime, userInputs: runtime.userInputs?.filter(item => item.id !== request.id) }));
      else patchInput(result.status === "uncertain" ? "uncertain" : "submitted");
    } catch (error) {
      if (signal.aborted) return;
      if ((error as { status?: number }).status === 409) updateRuntime(threadKey, runtime => ({ ...runtime, userInputs: runtime.userInputs?.filter(item => item.id !== request.id), status: "该问题已处理或失效，正在同步" }));
      else patchInput("uncertain");
    } finally { userInputSubmissionsRef.current.delete(request.id); }
  }

  async function respondApproval(approval: LiveApproval, decision: LiveApprovalDecision) {
    const threadKey = activeThreadKey;
    const desktop = approval.source === "desktop";
    const turnId = activeRuntime.activeTurnId;
    if (!threadKey || (desktop ? approval.threadId !== threadKey : !turnId) || approvalSubmissionsRef.current.has(approval.id)) return;
    if (activeRuntime.approvals.find(item => item.id === approval.id)?.status !== "pending" || !approval.availableDecisions.includes(decision)) return;
    const signal = scopeAbortRef.current.signal;
    approvalSubmissionsRef.current.add(approval.id);
    const patchApproval = (status: "resolved" | "submitting" | "submitted" | "uncertain") => updateRuntime(threadKey, runtime => ({ ...runtime, ...approvalResponsePatch(runtime, approval.id, status) }));
    patchApproval("submitting");
    try {
      const route = desktop
        ? `/api/desktop/threads/${encodeURIComponent(threadKey)}/approvals/${encodeURIComponent(approval.id)}/respond`
        : `/api/live/turns/${encodeURIComponent(turnId!)}/approvals/${encodeURIComponent(approval.id)}/respond`;
      const data = await apiPost<{ status?: "resolved" | "submitted" | "uncertain"; turn?: LiveTurnSnapshot }>(buildUrl(endpoint, route), token, { decision });
      if (signal.aborted) return;
      if (desktop) patchApproval(data.status ?? "uncertain");
      else if (data.turn) {
        // Only update the original card; a late HTTP snapshot must not revive a finished turn.
        const item = data.turn.approvals.find(item => item.id === approval.id);
        patchApproval(item?.status === "pending" ? "submitted" : "resolved");
      }
    } catch (error) {
      if (signal.aborted) return;
      if ((error as { status?: number }).status === 409) patchApproval("resolved");
      else patchApproval("uncertain");
    } finally { approvalSubmissionsRef.current.delete(approval.id); }
  }

  function onMessagesScroll() {
    const element = messagesRef.current;
    if (!element) return;
    const bottom = isNearBottom(element);
    if (activeThreadKey) scrollPositionsRef.current[activeThreadKey] = element.scrollTop;
    atBottomRef.current = bottom;
    if (bottom) setHasNewMessages(false);
  }

  async function loadEarlierHistory() {
    if (!selected || activeRuntime.loadingHistory || !activeRuntime.historyBefore) return;
    const threadId = selected.id;
    const viewport = messagesRef.current;
    const previousHeight = viewport?.scrollHeight ?? 0;
    const previousTop = viewport?.scrollTop ?? 0;
    atBottomRef.current = false;
    forceBottomRef.current = false;
    patchRuntime(threadId, { loadingHistory: true });
    try {
      const params = new URLSearchParams({ before: String(activeRuntime.historyBefore), maxBytes: "262144", maxMessages: "80" });
      if (activeRuntime.generation) params.set("generation", activeRuntime.generation);
      const data = await apiGet<{ messages: CodexMessage[]; cursor: number; windowStart: number; generation: string; reset?: boolean }>(buildUrl(endpoint, `/api/desktop/threads/${encodeURIComponent(threadId)}?${params}`), token);
      updateRuntime(threadId, runtime => ({ ...runtime, messages: capMessages(mergeMessages(data.messages, data.reset ? [] : runtime.messages), { historyBrowsing: true }), historyBefore: data.windowStart, generation: data.generation, ...(data.reset ? { cursor: data.cursor } : {}), historyBrowsing: true }));
      requestAnimationFrame(() => {
        if (selectedRef.current?.id === threadId && viewport) viewport.scrollTop = Math.max(0, previousTop + viewport.scrollHeight - previousHeight);
      });
    } catch (error) { patchRuntime(threadId, { status: toFriendlyFetchError(error) }); }
    finally { patchRuntime(threadId, { loadingHistory: false }); }
  }

  function jumpToLatest() {
    if (activeRuntime.historyBrowsing && selected) {
      patchRuntime(selected.id, { messages: [], historyBrowsing: false, scrollTop: undefined });
      void openThread(selected);
    }
    const viewport = messagesRef.current;
    const question = viewport?.querySelector<HTMLElement>(".user-input-card");
    if (viewport && question && !activeRuntime.historyBrowsing) {
      viewport.scrollTop += question.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12;
      atBottomRef.current = false;
      setHasNewMessages(false);
      return;
    }
    forceBottomRef.current = true;
    scrollMessagesToBottom(true);
    setHasNewMessages(false);
  }

  function beginResize(kind: "side" | "top", event: React.PointerEvent<HTMLDivElement>) {
    const grid = workspaceGridRef.current;
    if (!grid) return;
    event.preventDefault();
    setResizingPane(kind);

    const handleMove = (moveEvent: PointerEvent) => {
      const rect = grid.getBoundingClientRect();
      if (kind === "side") {
        const splitterWidth = 10;
        const minSide = rect.width >= 560 ? 220 : 96;
        const minChat = rect.width >= 560 ? 300 : Math.max(184, Math.min(252, rect.width * 0.58));
        const maxSide = Math.max(minSide, rect.width - minChat - splitterWidth);
        setSidePaneSize(clamp(moveEvent.clientX - rect.left, minSide, maxSide));
        return;
      }

      const splitterHeight = 10;
      const minTop = rect.height >= 620 ? 150 : 110;
      const minChat = rect.height >= 620 ? 360 : Math.max(300, rect.height * 0.58);
      const maxTop = Math.max(minTop, rect.height - minChat - splitterHeight);
      setTopPaneSize(clamp(moveEvent.clientY - rect.top, minTop, maxTop));
    };

    const stopResize = () => {
      setResizingPane(null);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
      forceBottomRef.current = true;
      scrollMessagesToBottom(false);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  }

  useEffect(() => { if (navigation.level === "agent") setSidebarOpen(true); }, [navigation.level]);
  useBackLayer(sidebarOpen && navigation.level === "session", () => setSidebarOpen(false), 38);

  useEffect(() => {
    localStorage.setItem("splitMode", splitMode);
    if (previousSplitMode.current !== splitMode) setSidebarOpen(false);
    previousSplitMode.current = splitMode;
    window.setTimeout(() => {
      forceBottomRef.current = true;
      scrollMessagesToBottom(false);
    }, 220);
  }, [splitMode]);

  useEffect(() => {
    localStorage.setItem("sidePaneSize", String(Math.round(sidePaneSize)));
  }, [sidePaneSize]);

  useEffect(() => {
    localStorage.setItem("topPaneSize", String(Math.round(topPaneSize)));
  }, [topPaneSize]);



  const cacheStateRef = useRef(threadState);
  const workspaceCacheRef = useRef({ threads, selectedId: selected?.id ?? null, isNewThread });
  workspaceCacheRef.current = { threads, selectedId: selected?.id ?? null, isNewThread };
  const cacheTimerRef = useRef<number | null>(null);
  const uploadBusyRef = useRef(uploading); uploadBusyRef.current = uploading;
  cacheStateRef.current = threadState;
  useEffect(() => registerVoiceCodexDrafts(scope, {
    read: thread => getRuntime(cacheStateRef.current, thread).draft,
    write: (thread, expected, next) => {
      const current = cacheStateRef.current, runtime = getRuntime(current, thread);
      if (runtime.draft !== expected) return false;
      const updated = { ...current, [thread]: { ...runtime, draft: next } };
      if (saveThreadRuntimeCache(updated, scope).status === "input-failed") return false;
      cacheStateRef.current = updated;
      setThreadState(value => getRuntime(value, thread).draft === expected ? { ...value, [thread]: { ...getRuntime(value, thread), draft: next } } : value);
      return true;
    },
  }), [scope]);
  function persistWorkspaceCache() {
    const result = saveThreadRuntimeCache(cacheStateRef.current, scope);
    setCacheSaveResult(current => current.status === result.status ? current : result);
    if (result.status !== "input-failed") saveWorkspaceCache(scope, workspaceCacheRef.current);
    saveReadingPositions(scope, scrollPositionsRef.current);
    return result;
  }
  useEffect(() => {
    if (cacheTimerRef.current === null) {
      cacheTimerRef.current = window.setTimeout(() => {
        cacheTimerRef.current = null;
        persistWorkspaceCache();
      }, 700);
    }
  }, [threadState, threads, selected?.id, isNewThread, scope]);
  useEffect(() => {
    const flush = () => {
      if (cacheTimerRef.current !== null) window.clearTimeout(cacheTimerRef.current);
      cacheTimerRef.current = null;
      persistWorkspaceCache();
    };
    const beforeNavigate = (event: Event) => {
      if (uploadBusyRef.current || persistWorkspaceCache().status === "input-failed") event.preventDefault();
    };
    window.addEventListener(productBeforeNavigate, beforeNavigate);
    const onHidden = () => { if (document.hidden) flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      flush();
      window.removeEventListener(productBeforeNavigate, beforeNavigate);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [scope]);

  useEffect(() => {
    const element = messagesRef.current;
    if (!element) return;
    if (forceBottomRef.current || atBottomRef.current) {
      const question = pendingInputId ? element.querySelector<HTMLElement>(".user-input-card") : null;
      if (question && !activeRuntime.historyBrowsing) {
        element.scrollTop += question.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
        atBottomRef.current = false;
        forceBottomRef.current = false;
        setHasNewMessages(false);
        return;
      }
      scrollMessagesToBottom(!forceBottomRef.current);
      forceBottomRef.current = false;
      setHasNewMessages(false);
      return;
    }
    if (selected?.id && scrollPositionsRef.current[selected.id] !== undefined && !element.scrollTop) {
      element.scrollTop = scrollPositionsRef.current[selected.id];
    }
    setHasNewMessages(visibleMessages.length > 0);
  }, [visibleMessages, selected?.id, isNewThread, pendingInputId]);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    activeRuntimeRef.current = activeRuntime;
  }, [activeRuntime]);

  // Announce only committed state, never an HTTP/SSE result queued for validation.
  useEffect(() => {
    if (!activeThreadKey || activeRuntime.watchMode === "desktop-tail") return;
    if (activeRuntime.turnStatus === "starting" || activeRuntime.turnStatus === "inProgress") return;
    const result = resultStatus(activeRuntime.lastTurn);
    if (result) {
      setStatus(result.label);
      if (result.kind === "completed") void loadThreads({ silent: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThreadKey, activeRuntime.watchMode, activeRuntime.turnStatus, activeRuntime.lastTurn]);

  useEffect(() => {
    if (deviceRevoked || !selected?.id || activeRuntime.loading || activeRuntime.watchMode !== "desktop-tail" || streamState === "online" || streamState === "unauthorized") return;
    const polling = createPollScope(scopeAbortRef.current.signal);
    const { signal } = polling.controller;
    desktopPollRef.current = polling.controller;
    let inFlight = false;
    const threadId = selected.id;
    let timer: number | null = null;
    const schedule = () => {
      if (signal.aborted || document.hidden) return;
      const runtime = activeRuntimeRef.current;
      const active = runtime.sending || runtime.turnStatus === "starting" || runtime.turnStatus === "inProgress";
      timer = window.setTimeout(() => void tick(), active ? desktopPollActiveMs : desktopPollIdleMs);
    };
    const tick = async () => {
      if (signal.aborted || selectedRef.current?.id !== threadId) return;
      const runtime = activeRuntimeRef.current;
      if (runtime.watchMode !== "desktop-tail") return;
      if (document.hidden) return;
      if (inFlight) return;
      inFlight = true;
      try {
        await watchDesktopDelta(threadId, runtime.cursor, signal);
      } finally {
        inFlight = false;
        schedule();
      }
    };
    const onVisibility = () => {
      if (timer !== null) window.clearTimeout(timer);
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      polling.dispose();
      if (desktopPollRef.current === polling.controller) desktopPollRef.current = null;
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, activeRuntime.loading, activeRuntime.watchMode, streamState, endpoint, token, deviceRevoked]);

  useEffect(() => {
    if (deviceRevoked || !selected?.id || activeRuntime.loading || activeRuntime.watchMode !== "desktop-tail" || !canUseEventSource()) return;
    const subscription = createPollScope(scopeAbortRef.current.signal);
    const { signal } = subscription.controller;
    const threadId = selected.id;
    const reduce = createSnapshotReducer<DesktopStreamSnapshot>();
    const unsubscribe = subscribeEvents({
      authorization: { endpoint, token },
      onDiagnostic: diagnosticJournalRef.current.subscribe("desktop"),
      getToken: (signal) => requestPost(buildUrl(endpoint, `/api/desktop/threads/${encodeURIComponent(threadId)}/stream-token`), token, {}, signal),
      url: (streamToken) => {
        const runtime = activeRuntimeRef.current;
        const params = new URLSearchParams({ streamToken, v: "1", cursor: String(runtime.cursor) });
        if (runtime.generation) params.set("generation", runtime.generation);
        return buildUrl(endpoint, `/api/desktop/threads/${encodeURIComponent(threadId)}/events?${params}`);
      },
      events: {
        desktop: (data) => { if (signal.aborted) return; const snapshot = reduce(data); if (snapshot.threadId === threadId) applyDesktopStreamSnapshot(threadId, snapshot, signal); },
        delta: (data) => { if (!signal.aborted) applyDesktopDelta(threadId, data as Parameters<typeof applyDesktopDelta>[1], { signal }); },
      },
      onState: (state) => {
        if (signal.aborted) return;
        if (state === "online" || state === "unauthorized") desktopPollRef.current?.abort();
        setStreamState(state);
        if (state !== "online") updateRuntime(threadId, runtime => ({ ...runtime, activityEvidence: null, sourceConnected: false, ...desktopControlOfflinePatch(runtime) }));
        if (state === "unauthorized") { patchRuntime(threadId, { status: deviceRevokedMessage, watching: false }); setConnectionState("error"); }
        else if (state === "recovering") patchRuntime(threadId, { status: "正在恢复连接，已有内容已保留" });
      },
    });
    return () => { subscription.dispose(); unsubscribe(); setStreamState(releasedStreamState); updateRuntime(threadId, runtime => ({ ...runtime, activityEvidence: null, sourceConnected: false, ...desktopControlOfflinePatch(runtime) })); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, activeRuntime.loading, activeRuntime.watchMode, endpoint, token, deviceRevoked]);

  useEffect(() => {
    if (deviceRevoked || !activeRuntime.activeTurnId || !activeThreadKey || activeRuntime.watchMode === "desktop-tail") return;
    if (!canUseEventSource()) return;
    const subscription = createPollScope(scopeAbortRef.current.signal);
    const { signal } = subscription.controller;
    let pendingSnapshot: LiveTurnSnapshot | null = null;
    let snapshotTimer: number | null = null;
    const threadKey = activeThreadKey;
    const turnId = activeRuntime.activeTurnId;
    setLiveStreamFallbackTurnId((current) => (current === turnId ? null : current));
    const flushSnapshot = () => {
      if (signal.aborted || !pendingSnapshot) return;
      const snapshot = pendingSnapshot;
      pendingSnapshot = null;
      if (snapshotTimer !== null) {
        window.clearTimeout(snapshotTimer);
        snapshotTimer = null;
      }
      if (activeRuntimeRef.current.activeTurnId !== turnId || snapshot.turnId !== turnId || snapshot.threadId !== threadKey) return;
      applyLiveTurnSnapshot(threadKey, snapshot, { signal, turnId });
    };
    const scheduleSnapshot = (snapshot: LiveTurnSnapshot) => {
      if (signal.aborted || snapshot.turnId !== turnId || snapshot.threadId !== threadKey) return;
      pendingSnapshot = snapshot;
      if (snapshot.status === "completed" || snapshot.status === "interrupted" || snapshot.status === "failed") {
        flushSnapshot();
        return;
      }
      if (snapshotTimer === null) {
        snapshotTimer = window.setTimeout(flushSnapshot, liveSnapshotThrottleMs);
      }
    };

    const reduce = createSnapshotReducer<LiveTurnSnapshot>();
    const unsubscribe = subscribeEvents({
      authorization: { endpoint, token },
      onDiagnostic: diagnosticJournalRef.current.subscribe("live"),
      getToken: (signal) => requestPost(buildUrl(endpoint, `/api/live/turns/${encodeURIComponent(turnId)}/stream-token`), token, {}, signal),
      url: (streamToken) => buildUrl(endpoint, `/api/live/turns/${encodeURIComponent(turnId)}/events?v=1&streamToken=${encodeURIComponent(streamToken)}`),
      events: { turn: (data) => scheduleSnapshot(reduce(data)) },
      onState: (state) => {
        if (signal.aborted) return;
        if (state === "online" || state === "unauthorized") livePollRef.current?.abort();
        setStreamState(state);
        setLiveStreamFallbackTurnId(state === "online" || state === "unauthorized" || state === "paused" ? null : turnId);
        if (state !== "online") {
          pendingSnapshot = null;
          if (snapshotTimer !== null) window.clearTimeout(snapshotTimer);
          snapshotTimer = null;
          patchRuntime(threadKey, { userInputs: [], activityEvidence: null, sourceConnected: false });
        }
        if (state === "recovering") patchRuntime(threadKey, { status: "正在恢复连接" });
        if (state === "unauthorized") { patchRuntime(threadKey, { status: deviceRevokedMessage }); setConnectionState("error"); }
      },
    });
    return () => {
      subscription.dispose();
      if (snapshotTimer !== null) window.clearTimeout(snapshotTimer);
      unsubscribe();
      setStreamState(releasedStreamState);
      patchRuntime(threadKey, { userInputs: [], activityEvidence: null, sourceConnected: false });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThreadKey, activeRuntime.activeTurnId, activeRuntime.watchMode, endpoint, token, deviceRevoked]);

  useEffect(() => {
    if (deviceRevoked || !activeRuntime.activeTurnId || !activeThreadKey || activeRuntime.watchMode === "desktop-tail") return;
    if (canUseEventSource() && liveStreamFallbackTurnId !== activeRuntime.activeTurnId) return;
    const polling = createPollScope(scopeAbortRef.current.signal);
    const { signal } = polling.controller;
    livePollRef.current = polling.controller;
    let inFlight = false;
    const threadKey = activeThreadKey;
    const turnId = activeRuntime.activeTurnId;
    let timer: number | null = null;
    const schedule = () => {
      if (!signal.aborted && !document.hidden) timer = window.setTimeout(() => void tick(), livePollFallbackMs);
    };
    const tick = async () => {
      if (signal.aborted || document.hidden) return;
      if (inFlight) return;
      inFlight = true;
      try {
        await pollLiveTurn(threadKey, turnId, signal);
      } finally {
        inFlight = false;
        schedule();
      }
    };
    const onVisibility = () => {
      if (timer !== null) window.clearTimeout(timer);
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      polling.dispose();
      if (livePollRef.current === polling.controller) livePollRef.current = null;
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThreadKey, activeRuntime.activeTurnId, activeRuntime.watchMode, endpoint, token, liveStreamFallbackTurnId, deviceRevoked]);

  useEffect(() => {
    if (deviceRevoked) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;
    const tick = async () => {
      if (cancelled || inFlight || !token.trim() || document.hidden) return;
      inFlight = true;
      try {
        const data = await apiGet<ConnectionCheck>(buildUrl(endpoint, "/api/connection"), token);
        if (cancelled) return;
        recordComputer(connection, data);
        setConnectionState((current) => (current === "testing" ? current : "ok"));
      } catch (error) {
        if (cancelled) return;
        setThreads(current => current.map(withoutSessionActivity));
        setConnectionState((current) => (current === "testing" ? current : "error"));
        setStatus(`后台连接检查失败：${toFriendlyFetchError(error)}`);
      } finally {
        inFlight = false;
        if (!cancelled && !document.hidden) timer = window.setTimeout(() => void tick(), statusKeepaliveMs);
      }
    };
    void tick();
    const onVisible = () => {
      if (timer !== null) window.clearTimeout(timer);
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, token, deviceRevoked]);

  useEffect(() => {
    void refreshRelayStatus().catch(() => undefined);
    if (selected && !intakeShortcut && !handoffTarget) void openThread(selected);
    void loadThreads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className={`codex-shell ${layoutClass} ${resizingPane ? "is-resizing" : ""}`} style={shellStyle}>
      {projectPicker !== null && createPortal(<NewThreadProjectPicker endpoint={endpoint} token={token} initialCwd={projectPicker} notice={isNewThread ? activeRuntime.lastTurnError : undefined}
        onChoose={cwd => chooseNewThreadProject(cwd)} onCancel={() => chooseNewThreadProject(null)} />, document.body)}
      {intakeShare && createPortal(<ShareSheet key={intakeShare.id} payload={intakeShare} currentTitle={selected ? selected.threadName || "线程" : null} onChoose={chooseIntakeShare} onInbox={saveIntakeToInbox} onCancel={cancelIntakeShare} />, document.body)}
      <WorkspaceHeader agentId="codex" title={workspaceTitle} subtitle={selected || isNewThread ? "Codex" : "选一个线程，或新建"} project={workspaceProject}
        connection={{ label: workspaceConnectionLabel, state: connectionState }} leading="menu" leadingLabel="打开线程列表"
        onLeading={() => setSidebarOpen(true)} onSwitchAgent={onOpenAgents} onOpenItems={onCapture} onOpenSettings={onOpenSettings} />

      <section className="workspace-grid" ref={workspaceGridRef}>
        <aside ref={sidebarRef} className={`thread-sidebar glass-surface ${sidebarOpen ? "open" : ""}`}>
          <div className="sidebar-top">
            <div className="sidebar-title">
              <PanelLeft size={18} />
              <div>
                <strong>线程</strong>
                <span>{status}</span>
              </div>
            </div>
            <div className="sidebar-actions">
              <button className="icon-button" onClick={() => void loadThreads()} aria-label="刷新线程" title="刷新线程" disabled={loading}>
                <RefreshCcw size={18} className={loading ? "spin" : ""} />
              </button>
              <button className="icon-button" onClick={() => { setSidebarOpen(false); onOpenSettings(); }} aria-label="设置" title="设置">
                <Settings size={18} />
              </button>
              <button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="关闭线程列表">
                <X size={18} />
              </button>
            </div>
          </div>

          <label className="search-field">
            <Search size={16} />
            <input aria-label="搜索全部会话" value={query} onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void loadThreads({ search: query }); }} placeholder="搜索当前范围，回车查询" />
          </label>

          <div className="sidebar-tools">
            <button className="tool-button primary" onClick={() => void startNewThread()}>
              <Sparkles size={16} />
              <span>新线程</span>
            </button>
            <button className="tool-button" onClick={() => void openActiveDesktopThread()}>
              <Monitor size={16} />
              <span>桌面</span>
            </button>
          </div>

          <div className="host-filter" aria-label="会话来源">
            <button className={sourceFilter === "all" ? "active" : ""} onClick={() => setSourceFilter("all")}>全部</button>
            <button className={sourceFilter === "desktop" ? "active" : ""} onClick={() => setSourceFilter("desktop")}>电脑发起</button>
            <button className={sourceFilter === "relay" ? "active" : ""} onClick={() => setSourceFilter("relay")}>手机发起</button>
          </div>

          <PullToRefresh className="thread-list" label="Codex 线程列表" onRefresh={() => loadThreads()}>
            <SessionRangeControl range={threadRange} disabled={loading} onChange={range => { setThreadRange(range); void loadThreads({ range }); }} />
            <ProjectGroups scope={scope} agentId="codex" groups={groupedFiltered} search={query}>
              {thread => <ThreadRow key={thread.id} thread={deviceRevoked || connectionState === "error" ? withoutSessionActivity(thread) : thread} selected={selected?.id === thread.id}
                showActivityLayout={showThreadActivityLayout}
                activeDesktop={activeDesktopThreadId === thread.id} sourceFilter={sourceFilter}
                onOpen={() => void openThread(thread, { closeSidebar: true })} />}
            </ProjectGroups>
            {threadPage.hasMore && <button className="history-button" disabled={loading} onClick={() => void loadThreads({ append: true })}>加载更多会话</button>}
            {filtered.length === 0 && (loading && !threads.length ? <ListSkeleton label="正在读取线程列表" />
              : <EmptyState compact title={query.trim() ? "没有匹配的线程" : "还没有线程"}>{query.trim() ? "换个关键词，或按回车在电脑上搜索全部会话。" : "点“新线程”开始，或先在电脑上的 Codex 里打开一个会话。"}</EmptyState>)}
          </PullToRefresh>
        </aside>

        <div
          className={`splitter ${splitMode === "top" ? "horizontal" : "vertical"}`}
          role="separator"
          aria-orientation={splitMode === "top" ? "horizontal" : "vertical"}
          aria-label={splitMode === "top" ? "拖动调整上下分屏" : "拖动调整左右分屏"}
          onPointerDown={(event) => beginResize(splitMode === "top" ? "top" : "side", event)}
        >
          <span />
        </div>

        <section className="chat-workspace glass-surface">
          <div className="chat-heading">
            <div>
              <h2>{workspaceTitle}</h2>
              <p>{chatSubtitle}</p>
              <div className="thread-meta">
                <span className={`thread-source ${sourceClass(selected?.source ?? null)}`}>
                  {isNewThread ? "手机新建" : sourceLabel(selected?.source ?? null)}
                </span>
                {canUseDesktopIpc && <span className="watch-chip">桌面可控</span>}
                {isDesktopHistoryOnly && <span className="watch-chip warn">{desktopViewOnly ? "只能查看" : "历史可接管"}</span>}
                {activeRuntime.watching && <span className="watch-chip live">同步中</span>}
              </div>
            </div>
            <div className="chat-actions">
              <button className="icon-button" onClick={() => void (selected ? openThread(selected) : loadThreads())} aria-label="重新加载">
                <RefreshCcw size={17} className={loadingMessages ? "spin" : ""} />
              </button>
              <button className="icon-button" onClick={() => copyText(selected?.cwd ?? workspaceTitle)} aria-label="复制当前信息">
                <Copy size={17} />
              </button>
            </div>
          </div>

          <div className="messages-viewport" ref={messagesRef} onScroll={onMessagesScroll}>
            {isDesktopWatch && Boolean(activeRuntime.historyBefore) && <button className="history-button" onClick={() => void loadEarlierHistory()} disabled={activeRuntime.loadingHistory}>{activeRuntime.loadingHistory ? "读取历史中…" : "加载更早的消息"}</button>}
            {activeRuntime.historyBrowsing && <button className="history-button" onClick={jumpToLatest}>正在浏览历史 · 返回最新</button>}
            {loadingMessages && <MessageSkeleton label="正在读取线程" />}
            {!loadingMessages && visibleMessages.length === 0 && !isLiveTurnActive && (
              <EmptyState title={isNewThread ? "开始一个新线程" : "选择一个 Codex 线程"}>{isNewThread ? "输入消息后，会在电脑上开始新的 Codex 会话。" : "打开线程列表选一个会话，或新建线程继续工作。"}</EmptyState>
            )}
            <MessageMediaProvider key={activeThreadKey} endpoint={endpoint} token={token} threadId={activeThreadKey}>
            <MessageTimeline messages={visibleMessages} running={isLiveTurnActive} renderMessage={(message, expandToolDetails, assistantContinuation) => (
              <MessageBubble
                message={message}
                assistantId="codex"
                assistantContinuation={assistantContinuation}
                expandToolDetails={expandToolDetails}
                smooth={smoothLatestAssistant && message.id === latestAssistantMessageId}
                smoothPending={smoothPending && message.id === latestAssistantMessageId}
                onSmoothDone={() => {
                  if (!activeThreadKey || message.id !== activeRuntime.smoothMessageId) return;
                  if (activeRuntime.sending || activeRuntime.turnStatus === "starting" || activeRuntime.turnStatus === "inProgress") return;
                  patchRuntime(activeThreadKey, { smoothMessageId: null });
                }}
                onCopy={() => writeClipboard(message.text)}
              />
            )} />
            </MessageMediaProvider>
            {(activeRuntime.userInputs ?? []).map(request => (
              <UserInputCard key={request.id} request={request} disabled={connectionState !== "ok" || streamState !== "online"} onRespond={answers => respondUserInput(request, answers)} />
            ))}
          </div>

          <footer className="composer-panel">
            {cacheSaveResult.status !== "saved" && <SystemNotice className="cache-save-notice" error={cacheSaveResult.status === "input-failed"}>
              <span>{threadCacheSaveNotice(cacheSaveResult)}</span>
              {cacheSaveResult.status === "input-failed" && <button type="button" className="tool-button" onClick={persistWorkspaceCache}>重试保存</button>}
            </SystemNotice>}
          {hasNewMessages && (
            <button className="latest-pill" onClick={jumpToLatest}>
              <Activity size={15} />
              <span>{activeRuntime.historyBrowsing ? "返回最新" : "最新消息"}</span>
            </button>
          )}

            {activeRuntime.desktopSubmission && <SystemNotice>提交结果待确认，草稿已保留；请勿重复发送。</SystemNotice>}
            {activeRuntime.desktopInterrupt && <SystemNotice>打断结果待确认，正在同步会话。</SystemNotice>}
            {(deviceRevoked || streamState === "recovering" || streamState === "unauthorized" || connectionState === "error") && <SystemNotice error={deviceRevoked || streamState === "unauthorized" || connectionState === "error"}>{deviceRevoked || streamState === "unauthorized" ? deviceRevokedMessage : streamState === "recovering" ? "正在恢复连接，消息与草稿已保留" : "连接暂时不可用，正在检查"}</SystemNotice>}
            {pendingApprovals.length > 0 && (
              <div className="approval-stack">
                {pendingApprovals.map((approval) => (
                  <ApprovalCard key={approval.id} approval={approval} onRespond={(decision) => void respondApproval(approval, decision)} />
                ))}
              </div>
            )}
            {selected?.id && switchRecords[selected.id] && !(quotaKey && quotaSwitch?.key === quotaKey && !quotaSwitch.unsupported) && <SystemNotice className="stand-in-notice">
              <span>{standInNotice(switchRecords[selected.id])}</span>
              <button type="button" className="tool-button" disabled={switchingChannel || isLiveTurnActive || !canControlSelected}
                onClick={() => void switchChannel(switchRecords[selected.id!].homeModel, "return")}>换回「{switchRecords[selected.id].homeLabel}」</button>
            </SystemNotice>}
            {quotaKey && quotaSwitch?.key === quotaKey && !quotaSwitch.unsupported && <QuotaSwitchCard options={quotaSwitch.options} loading={quotaSwitch.loading}
              busy={quotaSwitch.busy || switchingChannel} error={quotaSwitch.error} onContinue={model => void switchChannel(model, "quota")}
              onDismiss={() => { const [threadId, turnId] = quotaKey.split("|"); dismissQuota(threadId, turnId); setQuotaSwitch(null); }} />}
            {activeRuntime.lastTurnError && activeRuntime.lastTurnError !== activeRuntime.lastTurn?.reason.message && !(quotaKey && quotaSwitch?.key === quotaKey && !quotaSwitch.unsupported) && (
              <div className="control-banner error-control">
                <AlertCircle size={15} />
                <span>{activeRuntime.lastTurnError}</span>
              </div>
            )}
            {attachments.length > 0 && <AttachmentTray attachments={attachments} onRemove={removeAttachment} />}
            {desktopQueue.length > 0 && <details key={activeThreadKey} className="desktop-queue">
              <summary aria-label={`待发 ${desktopQueue.length} 条，${queueSummary}`}><span role="status" aria-live="polite">待发 {desktopQueue.length} 条 · {queueSummary}</span><ChevronDown size={16} aria-hidden="true" /></summary>
              <div className="desktop-queue-items" aria-label="待发消息">
              {desktopQueue.map((item, index) => <div key={item.clientMessageId} className="queued-message">
                <details><summary>{item.status === "waiting" ? `排队 ${index + 1}` : item.status === "paused" ? "任务中断，待发已暂停" : item.status === "sending" ? "正在提交" : "结果待确认，请勿重发"} · {firstLine(item.text)}</summary><p>{item.text}</p></details>
                <button type="button" className="icon-button" aria-label={`取消待发消息 ${index + 1}`} onClick={() => void cancelQueuedMessage(item.clientMessageId)} disabled={queueCancelling !== null || !["waiting", "paused"].includes(item.status) || connectionState !== "ok"}><X size={18} /></button>
              </div>)}
              </div>
            </details>}
            {isLiveTurnActive && nativeDesktop && !canQueue && <SystemNotice>排队需要更新网关；可使用引导发送。</SystemNotice>}
            <input ref={uploadInputRef} type="file" multiple className="hidden-file-input" onChange={event => void uploadFiles(event.target.files)} />
            <ComputerComposer draft={draft} onDraft={editDraft} shortcuts={pendingApprovals.length === 0}
              onSend={delivery => void sendMessage(delivery)} onStop={() => void interruptActiveTurn()} onUpload={() => void openUploadFiles()}
              disabled={!canControlSelected} uploadDisabled={!token.trim()} uploading={uploading} running={isLiveTurnActive} hasContent={hasMessageContent}
              busy={submittingMessage || (sending && !isLiveTurnActive)} canSend={canSend} canStop={canInterrupt}
              deliveries={nativeDesktop ? { steer: canSubmitMessage, queue: canSend } : undefined}
              status={<ComposerSessionStatus status={sessionStatus} lastTurn={activeRuntime.lastTurn} running={isLiveTurnActive}
                feedback={!activeRuntime.desktopSubmission ? activeRuntime.desktopSendFeedback : undefined}
                fallback={`${isDesktopWatch ? "电脑" : "Relay"} · ${isDesktopHistoryOnly ? "历史会话" : "当前会话"}`} />}
              statusTitle={activeRuntime.desktopSendFeedback || (sessionStatus?.detail || controlText)} placeholder="向 Codex 发送消息"
              voice={!selected && !activeRuntime.newThreadCwd ? <button type="button" className="voice-entry" aria-label="语音输入" title="语音输入" disabled={!token || !endpoint} onClick={() => void openNewThreadVoice()}><Mic size={20} aria-hidden="true" /></button> : <VoiceInput openRequest={voiceOpenRequest} context={{ cwd: workspaceCwd, title: selected?.threadName, messages }} scope={scope} thread={`codex:${activeThreadKey || newThreadId}`} recovery={voiceRecovery} key={`${scope}:codex:${activeThreadKey || newThreadId}`} endpoint={endpoint} token={token} draft={draft}
                onDraft={editDraft} />} />
          </footer>
        </section>
      </section>

      <SidebarScrim open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

    </main>
  );

  async function exportMessageDiagnostics(mode: "copy" | "file") {
    const threadId = selectedRef.current?.id;
    if (!threadId || messageDiagnosticsLock.current) return;
    const epoch = diagnosticEpochRef.current, signal = scopeAbortRef.current.signal;
    const current = () => !signal.aborted && diagnosticEpochRef.current === epoch && selectedRef.current?.id === threadId;
    messageDiagnosticsLock.current = true;
    setCopyingMessageDiagnostics(true);
    setMessageDiagnosticsStatus("");
    try {
      const domNodes = readDiagnosticDom(messagesRef.current?.closest("main") ?? messagesRef.current);
      const connection = diagnosticJournalRef.current.snapshot();
      const [report, environment] = await Promise.all([
        makeMessageDiagnostics({ threadId, appVersionCode, runtime: activeRuntimeRef.current.messages, rendered: visibleMessages, domNodes, cache: readThreadMessageCacheForDiagnostics(scope, threadId) }),
        readDiagnosticEnvironment({ signal, platform: Capacitor.getPlatform() === "android" ? "android" : "browser", webVersionCode: appVersionCode,
          documentHotVersion: document.querySelector('meta[name="mobile-codex-hot-bundle"]')?.getAttribute("content") ?? null,
          readNative: () => NativeHotUpdate.getStatus(), readGateway: abort => requestGet(buildUrl(endpoint, "/api/diagnostics"), token, abort) }),
      ]);
      if (!current()) return;
      const output = makeDiagnosticsExport(report, environment, connection);
      if (mode === "copy") {
        await writeClipboard(output.summary);
        if (current()) setMessageDiagnosticsStatus(`摘要已复制（${output.summaryBytes} 字节），可粘贴到排查会话。`);
      } else {
        const result = await saveDiagnosticFile(output.detail);
        if (current()) setMessageDiagnosticsStatus(result === "cancelled" ? "已取消保存，可重新选择。" : result === "downloaded" ? "已发起报告文件下载，请在下载列表查看。" : "详细报告已保存为文件。");
      }
    } catch (error) {
      if (current()) setMessageDiagnosticsStatus(error instanceof Error && error.message === "diagnostic_export_unsupported"
        ? "当前 APK 尚不支持保存报告文件，请升级后重试；可先复制短摘要。"
        : mode === "copy" ? "摘要复制失败，请重试。" : "报告保存失败，请重试。");
    } finally {
      messageDiagnosticsLock.current = false;
      setCopyingMessageDiagnostics(false);
    }
  }

  async function copyText(text: string) {
    if (!text) return;
    try {
      await writeClipboard(text);
      setStatus("已复制");
    } catch (error) {
      setStatus(`复制失败：${toFriendlyFetchError(error)}`);
    }
  }
}

export default App;
