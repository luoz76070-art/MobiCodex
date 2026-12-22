import { openFeedback } from '../features/feedback/model';
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, AlertCircle, Bell, CheckCircle2, Clipboard, Copy, Download, ExternalLink, Eye, EyeOff, KeyRound, Loader2, MessageSquare, Mic, Monitor, Palette, Plus, RefreshCcw, Server, SlidersHorizontal, Trash2, Wifi, Wrench, Zap } from "lucide-react";
import type { ApprovalPolicy, ConnectionProfile, DiagnosticStep, RelayStatus, SandboxMode, SplitMode, ThemeMode } from "./types";
import { appVersionLabel } from "./config";
import { ConnectionCard } from "../features/connection/ConnectionCard";
import { PairingPanel } from "../features/connection/PairingPanel";
import { VoiceSettings } from "../features/voice/VoiceSettings";
import { QuickCommandSettings } from "../features/quickCommands/QuickCommandSettings";
import { useBackLayer } from "../shared/BackLayers";
import { DisclosureSummary } from "../shared/DisclosureSummary";
import { Page, PageCard, PageRow, PageSwitch } from "../shared/Page";
import { hapticsEnabled, setHapticsEnabled } from "../shared/haptics";
import { useNotifySettings } from "../features/notify/attention";
import { productOpenUpdates } from "../features/product/host";
import { cachedSystemPalette, chatFontScales, loadProductDisplay, loadThemeMode, saveProductDisplay, saveThemeMode, type ProductDisplay } from "../features/product/standalone";
import { profileDisplayName, saveConnectionSettings } from "../features/connection/profiles";
import type { ConnectionProfiles } from "../features/connection/useConnectionProfiles";
import { toFriendlyFetchError, apiGet as requestGet, buildUrl, normalizeEndpoint } from "../features/connection/http";
import { makeDiagnosticText, openHealthUrl } from "../features/connection/diagnostics";
import { shortPath } from "../features/threads/model";
import { writeClipboard } from "../shared/clipboard";

export type CodexPreferences = {
  splitMode: SplitMode; setSplitMode: (value: SplitMode) => void;
  approvalPolicy: ApprovalPolicy; setApprovalPolicy: (value: ApprovalPolicy) => void;
  sandboxMode: SandboxMode; setSandboxMode: (value: SandboxMode) => void;
};
export type CodexSettingsTools = {
  available: boolean; busy: boolean; message: string;
  exportDiagnostics: (mode: "copy" | "file") => Promise<void>;
  refreshThreads: () => void;
};

type SettingsView = "home" | "computer" | "notify" | "look" | "voice" | "commands" | "codex" | "advanced";
const viewTitles: Record<SettingsView, string> = { home: "设置", computer: "电脑与配对", notify: "通知", look: "外观与触感", voice: "语音输入", commands: "常用指令", codex: "Codex 运行策略", advanced: "高级" };
const themeLabels: Record<ThemeMode, string> = { system: "跟随系统", light: "浅色", dark: "深色" };

function SwitchRow({ title, note, checked, onChange }: { title: string; note?: string; checked: boolean; onChange: () => void }) {
  return <PageRow trailing={<PageSwitch label={title} checked={checked} onChange={onChange} />}><span>{title}</span>{note && <small>{note}</small>}</PageRow>;
}

/** Settings home lists what can be set and its current value; each row opens its own page. */
export function GlobalSettings({ manager, addingComputer, settingsOpen, onClose, preferences, codex }: {
  manager: ConnectionProfiles; addingComputer: boolean; settingsOpen: boolean; onClose: () => void;
  preferences: CodexPreferences; codex: CodexSettingsTools | null;
}) {
  const connection = manager.active;
  const endpoint = normalizeEndpoint(connection.endpoint), token = connection.token;
  const { splitMode, setSplitMode, approvalPolicy, setApprovalPolicy, sandboxMode, setSandboxMode } = preferences;
  const codexRef = useRef(codex);
  codexRef.current = codex;
  const abortRef = useRef(new AbortController());
  useEffect(() => { const controller = new AbortController(); abortRef.current = controller; return () => controller.abort(); }, []);
  const apiGet = <T,>(url: string, auth?: string) => requestGet<T>(url, auth, abortRef.current.signal);
  const [rename, setRename] = useState<string | null>(null);
  const [draftEndpoint, setDraftEndpoint] = useState(endpoint);
  const [draftToken, setDraftToken] = useState(token);
  const [theme, setTheme] = useState<ThemeMode>(loadThemeMode);
  const [display, setDisplay] = useState<ProductDisplay>(loadProductDisplay);
  function changeDisplay(patch: Partial<ProductDisplay>) {
    const next = { ...display, ...patch };
    setDisplay(next);
    saveProductDisplay(next);
  }
  const [haptics, setHaptics] = useState(hapticsEnabled);
  const [diagnostics, setDiagnostics] = useState<DiagnosticStep[]>([]);
  const [diagnosticText, setDiagnosticText] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState("");
  const [status, setStatus] = useState("");
  const [view, setView] = useState<SettingsView>("home"), [reachable, setReachable] = useState<boolean | null>(null);
  const showHome = () => setView("home");
  useBackLayer(settingsOpen && view !== "home", showHome, 55);
  // Adding or first pairing a computer goes straight to its page; the next opening starts at the top again.
  useEffect(() => { setView(settingsOpen && (addingComputer || !token) ? "computer" : "home"); }, [settingsOpen, addingComputer, token]);
  const [connectionState, setConnectionState] = useState<"idle" | "testing" | "ok" | "error">("idle");
  const [relayStatus, setRelayStatus] = useState<RelayStatus | null>(null);
  const notify = useNotifySettings();
  useEffect(() => { saveThemeMode(theme); }, [theme]);
  useEffect(() => { localStorage.setItem("approvalPolicy", approvalPolicy); }, [approvalPolicy]);
  useEffect(() => { localStorage.setItem("sandboxMode", sandboxMode); }, [sandboxMode]);
  useEffect(() => { localStorage.setItem("splitMode", splitMode); }, [splitMode]);

  // Refresh shared computer details when the sheet opens, without changing the current Agent.
  useEffect(() => {
    if (settingsOpen && endpoint && token) void refreshRelayStatus().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen, endpoint, token]);

  async function refreshRelayStatus(): Promise<RelayStatus> {
    try {
      const data = await apiGet<RelayStatus>(buildUrl(endpoint, "/api/status"), token);
      if (!abortRef.current.signal.aborted) { setRelayStatus(data); setReachable(true); }
      return data;
    } catch (error) {
      if (!abortRef.current.signal.aborted) { setReachable(false); setStatus(toFriendlyFetchError(error)); }
      throw error;
    }
  }

  async function changeProfile(action: Promise<ConnectionProfile>, message?: string) {
    try {
      const profile = await action;
      setStatus(message ?? "已切换到 " + profileDisplayName(profile));
    } catch (error) { setStatus(toFriendlyFetchError(error)); }
  }

  function saveCurrentProfile() {
    return changeProfile(manager.saveCurrentProfile(draftEndpoint, draftToken), "连接档案已保存");
  }

  async function testConnection() {
    if (normalizeEndpoint(draftEndpoint) !== endpoint || draftToken !== token) {
      await saveCurrentProfile();
      return;
    }
    setConnectionState("testing");
    setStatus("测试连接中");
    setDiagnostics([]);
    setDiagnosticText("");
    setCopied("");
    saveConnectionSettings(endpoint, token);

    const steps: DiagnosticStep[] = [];
    const startedAt = new Date().toISOString();

    async function runStep(name: string, action: () => Promise<string>) {
      try {
        const detail = await action();
        steps.push({ name, ok: true, detail });
      } catch (error) {
        steps.push({ name, ok: false, detail: toFriendlyFetchError(error) });
        throw error;
      } finally {
        setDiagnostics([...steps]);
      }
    }

    try {
      await runStep("Relay /health", async () => {
        const data = await apiGet<{ ok: boolean }>(buildUrl(endpoint, "/health"));
        if (!data.ok) throw new Error("Relay health returned ok=false");
        return "ok";
      });

      await runStep("Token /api/threads", async () => {
        const data = await apiGet<{ threads: unknown[] }>(buildUrl(endpoint, "/api/threads?limit=1"), token);
        return `ok, threads=${data.threads.length}`;
      });

      await runStep("Live /api/live/health", async () => {
        const data = await apiGet<{ ok: boolean; mode: string; error?: string }>(buildUrl(endpoint, "/api/live/health"), token);
        if (!data.ok) throw new Error(data.error ?? "live health returned ok=false");
        return `ok, mode=${data.mode}`;
      });

      await runStep("Desktop control /api/desktop/control/health", async () => {
        const data = await apiGet<{ ok: boolean; mode: string; error?: string }>(buildUrl(endpoint, "/api/desktop/control/health"), token);
        if (!data.ok) throw new Error(data.error ?? "desktop control returned ok=false");
        return `ok, mode=${data.mode}`;
      });

      await runStep("Status /api/status", async () => {
        const data = await refreshRelayStatus();
        const executable =
          typeof data.codexExecutable === "string"
            ? data.codexExecutable
            : data.codexExecutable?.executable;
        const executableSource =
          typeof data.codexExecutable === "string"
            ? "legacy"
            : data.codexExecutable?.source ?? "unknown";
        const codexDetail = executable
          ? `codex=${shortPath(executable)}`
          : `codex 未找到（${executableSource}）`;
        return `ok, ${codexDetail}, upload=${shortPath(data.uploadDir)}, cwd=${shortPath(data.defaultCwd)}`;
      });

      setConnectionState("ok");
      setStatus("连接测试通过");
      setDiagnosticText(makeDiagnosticText(startedAt, endpoint, steps));
      codexRef.current?.refreshThreads();
    } catch {
      setConnectionState("error");
      setStatus("连接测试失败");
      setDiagnosticText(makeDiagnosticText(startedAt, endpoint, steps));
    }
  }

  async function copyText(text: string, key: string) {
    if (!text) return;
    try {
      await writeClipboard(text);
      setCopied(key);
      setStatus("已复制");
      window.setTimeout(() => setCopied(""), 1600);
    } catch (error) {
      setStatus(`复制失败：${toFriendlyFetchError(error)}`);
    }
  }
  const failed = /失败|无法|拒绝|超时|请等待/.test(status);
  const statusNote = status && <p className={`page-note${failed ? " error" : ""}`} role="status" data-feedback-error={connectionState === "error" || failed ? true : undefined}>{status}</p>;
  const computerState = !token ? "还没有配对" : reachable === null ? "正在连接…" : reachable ? "在线" : "连不上";
  const notifyOn = notify.permission === "granted" && (notify.settings.finished || notify.settings.approvals || notify.settings.offline);
  return createPortal(<>
      <div className={`settings-scrim ${settingsOpen ? "show" : ""}`} onClick={() => onClose()} />

      <aside className={`settings-sheet ${settingsOpen ? "open" : ""}`} aria-label="设置">
        <Page title={viewTitles[view]} onBack={view === "home" ? onClose : showHome}>
          {view === "home" && <>
            <PageCard><PageRow className="settings-computer" icon={<Monitor size={22} />} onClick={() => setView("computer")}>
              <strong>{profileDisplayName(connection)}</strong><small className={`computer-state${reachable && token ? " online" : ""}`}>{computerState} · 电脑与配对</small></PageRow></PageCard>
            <PageCard>
              {notify.available && <PageRow icon={<Bell size={20} />} trailing={notifyOn ? "已开启" : "已关闭"} onClick={() => setView("notify")}>通知</PageRow>}
              <PageRow icon={<Palette size={20} />} trailing={themeLabels[theme]} onClick={() => setView("look")}>外观与触感</PageRow>
              <PageRow icon={<Mic size={20} />} onClick={() => setView("voice")}>语音输入</PageRow>
              <PageRow icon={<Zap size={20} />} onClick={() => setView("commands")}>常用指令</PageRow>
              <PageRow icon={<SlidersHorizontal size={20} />} trailing={approvalPolicy === "never" ? "直接执行" : "需要时问我"} onClick={() => setView("codex")}>Codex 运行策略</PageRow>
            </PageCard>
            <PageCard>
              <PageRow icon={<MessageSquare size={20} />} onClick={() => openFeedback()}>反馈问题</PageRow>
              <PageRow icon={<Download size={20} />} trailing={appVersionLabel} onClick={() => window.dispatchEvent(new Event(productOpenUpdates))}>版本与更新</PageRow>
            </PageCard>
            <PageCard><PageRow icon={<Wrench size={20} />} trailing="手动连接、诊断" onClick={() => setView("advanced")}>高级</PageRow></PageCard>
          </>}

          {/* Pairing keeps its text and result while another page is shown. */}
          <div className="settings-view" hidden={view !== "computer"}>
            {view === "computer" && statusNote}
            <ConnectionCard endpoint={endpoint} token={token} name={profileDisplayName(connection)} onCheck={data => manager.recordComputer(connection, data)} connectionState={connectionState} open={settingsOpen} />
            <PairingPanel endpoint={endpoint} token={token} adding={settingsOpen && addingComputer}
              onPaired={async (address, credential) => { await manager.applyPairedConnection(address, credential, addingComputer); }} />
          </div>

          {view === "voice" && <section className="settings-section"><VoiceSettings endpoint={endpoint} token={token} /></section>}
          {view === "commands" && <QuickCommandSettings />}

          {view === "look" && <>
            <div className="look-preview" aria-hidden="true"><p className="look-question">字号这样合适吗？</p><p>合适。这里会跟着下面的设置变。</p></div>
            <div className="page-group-title"><h2>主题</h2></div>
            <div className="segmented" role="radiogroup" aria-label="主题">{(Object.keys(themeLabels) as ThemeMode[]).map(value => <button type="button" key={value} role="radio" aria-checked={theme === value}
              className={theme === value ? "active" : ""} onClick={() => setTheme(value)}><span>{themeLabels[value]}</span></button>)}</div>
            <div className="page-group-title"><h2>聊天字号</h2></div>
            <div className="segmented four" role="radiogroup" aria-label="聊天字号">{chatFontScales.map(option => <button type="button" key={option.value} role="radio" aria-checked={display.chatFontScale === option.value}
              className={display.chatFontScale === option.value ? "active" : ""} onClick={() => changeDisplay({ chatFontScale: option.value })}><span>{option.label}</span></button>)}</div>
            <PageCard>
              {cachedSystemPalette() && <SwitchRow title="跟随系统取色" note="打开后，颜色跟着手机壁纸变" checked={display.dynamicColor} onChange={() => changeDisplay({ dynamicColor: !display.dynamicColor })} />}
              <SwitchRow title="发送和审批时轻微震动" checked={haptics} onChange={() => { setHapticsEnabled(!haptics); setHaptics(!haptics); }} />
            </PageCard>
            <div className="page-group-title"><h2>会话里显示</h2></div>
            <PageCard>
              <SwitchRow title="工具卡片" note="执行过的命令和改过的文件" checked={display.showToolCards} onChange={() => changeDisplay({ showToolCards: !display.showToolCards })} />
              <SwitchRow title="工具结果摘要" note="每一步的输出开头几行" checked={display.showToolResultSummary} onChange={() => changeDisplay({ showToolResultSummary: !display.showToolResultSummary })} />
            </PageCard>
          </>}

          {view === "notify" && <>
            <p className="page-note">手机上发出的任务完成、失败或需要审批时提醒你。只在有任务运行时保持连接，结束后自动断开。</p>
            {notify.permission && notify.permission !== "granted" && <button type="button" className="page-button wide" onClick={() => void notify.allow()}><Bell size={18} aria-hidden="true" />{notify.permission === "denied" ? "通知被系统关掉了，去打开" : "允许通知"}</button>}
            <PageCard>
              <SwitchRow title="任务完成时通知" checked={notify.settings.finished} onChange={() => notify.change({ finished: !notify.settings.finished })} />
              {notify.alertHint && <PageRow onClick={() => void notify.openAlertSettings()}><span>{notify.alertHint === "off" ? "去打开弹出和震动" : "检查“任务完成”通知设置"}</span>
                <small>{notify.alertHint === "off" ? "系统关掉了“任务完成”通知的弹出或震动，任务完成时不会在屏幕上方弹出。" : "任务完成时在屏幕上方弹出并震动。有的手机还要在系统里单独打开“悬浮通知”（或“横幅”）和震动。"}</small></PageRow>}
              <SwitchRow title="需要审批时通知" checked={notify.settings.approvals} onChange={() => notify.change({ approvals: !notify.settings.approvals })} />
              <SwitchRow title="电脑离线时提醒" checked={notify.settings.offline} onChange={() => notify.change({ offline: !notify.settings.offline })} />
            </PageCard>
            <p className="page-note">离线提醒仅在等待任务结果的通知服务运行时检查。手机有网络、电脑网关连续两分钟不可达才提醒；重新连上会自动撤掉提醒。手机没网时只显示静默状态。</p>
          </>}

          {view === "codex" && <>
            <p className="page-note">只影响从手机发起的 Codex 任务。默认直接执行、只改工程里的文件。</p>
            <div className="page-group-title"><h2>执行前要不要问我</h2></div>
            <div className="segmented two" role="radiogroup" aria-label="执行前要不要问我">
              <button type="button" role="radio" aria-checked={approvalPolicy === "never"} className={approvalPolicy === "never" ? "active" : ""} onClick={() => setApprovalPolicy("never")}><span>直接执行</span></button>
              <button type="button" role="radio" aria-checked={approvalPolicy === "on-request"} className={approvalPolicy === "on-request" ? "active" : ""} onClick={() => setApprovalPolicy("on-request")}><span>需要时问我</span></button>
            </div>
            <div className="page-group-title"><h2>能改哪些文件</h2></div>
            <div className="segmented" role="radiogroup" aria-label="能改哪些文件">
              <button type="button" role="radio" aria-checked={sandboxMode === "read-only"} className={sandboxMode === "read-only" ? "active" : ""} onClick={() => setSandboxMode("read-only")}><span>只读</span></button>
              <button type="button" role="radio" aria-checked={sandboxMode === "workspace-write"} className={sandboxMode === "workspace-write" ? "active" : ""} onClick={() => setSandboxMode("workspace-write")}><span>工程内</span></button>
              <button type="button" role="radio" aria-checked={sandboxMode === "danger-full-access"} className={sandboxMode === "danger-full-access" ? "active" : ""} onClick={() => setSandboxMode("danger-full-access")}><span>不限</span></button>
            </div>
            <p className="page-note">“需要时问我”：Codex 要做超出权限的操作时，先在手机上请你审批。“不限”：可以改电脑上任何位置的文件，谨慎使用。</p>
          </>}

          {view === "advanced" && <>
            <p className="page-note">手动填写电脑地址和访问令牌、检查连接、导出诊断。配对成功后一般不需要改。实时会话、桌面控制和会话显示诊断仅 Codex 可用。</p>
            {statusNote}
          <section className="settings-section">
          <h3>手动连接</h3>
          <div className="profile-row">
            <label className="input-field">
              <Server size={16} />
              <select value={connection.id} onChange={event => void changeProfile(manager.selectConnectionProfile(event.target.value))} aria-label="连接档案">
                {manager.profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profileDisplayName(profile)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="text-action" onClick={() => setRename(connection.customName ?? "")}>改名</button>
            <button className="icon-button" onClick={() => void changeProfile(manager.addConnectionProfile(), "已新建连接档案")} aria-label="新增连接档案">
              <Plus size={18} />
            </button>
            <button className="icon-button" onClick={() => void changeProfile(manager.deleteConnectionProfile(), "连接档案已删除")} aria-label="删除连接档案">
              <Trash2 size={17} />
            </button>
          </div>
          {rename !== null && <form className="profile-rename" onSubmit={event => {
            event.preventDefault();
            void changeProfile(manager.renameConnectionProfile(rename), "电脑名称已保存"); setRename(null);
          }}>
            <label className="input-field"><input autoFocus aria-label="电脑名称" placeholder="留空恢复默认名称" value={rename} onChange={event => setRename(event.target.value)} /></label>
            <button type="submit" className="text-action">保存</button>
            <button type="button" className="text-action" onClick={() => setRename(null)}>取消</button>
          </form>}
          <div className="field-row">
            <label className="input-field">
              <Server size={16} />
              <input value={draftEndpoint} onChange={(event) => setDraftEndpoint(event.target.value)} placeholder="电脑地址，例如 https://…" aria-label="电脑地址" />
            </label>
            <button className="icon-button" onClick={() => openHealthUrl(endpoint)} aria-label="在浏览器里检查电脑地址" title="在浏览器里检查电脑地址">
              <ExternalLink size={17} />
            </button>
          </div>
          <div className="field-row">
            <label className="input-field">
              <KeyRound size={16} />
              <input
                value={draftToken}
                onChange={(event) => setDraftToken(event.target.value)}
                placeholder="访问令牌" aria-label="访问令牌"
                type={showToken ? "text" : "password"}
              />
            </label>
            <button className="icon-button" onClick={() => setShowToken((value) => !value)} aria-label="显示或隐藏访问令牌">
              {showToken ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
          <div className="settings-actions">
            <button className="action-button primary" onClick={() => void testConnection()} disabled={connectionState === "testing"}>
              {connectionState === "testing" ? <Loader2 size={16} className="spin" /> : <Wifi size={16} />}
              <span>测试连接</span>
            </button>
            <button className="action-button" onClick={() => codex?.refreshThreads()} disabled={!codex}>
              <RefreshCcw size={16} />
              <span>保存刷新（仅 Codex）</span>
            </button>
            <button className="action-button" onClick={saveCurrentProfile}>
              <Clipboard size={16} />
              <span>保存档案</span>
            </button>
          </div>
        </section>
        {(diagnostics.length > 0 || diagnosticText) && (
          <section className={`diagnostics ${connectionState}`}>
            <div className="diagnostics-heading">
              <span>
                {connectionState === "ok" ? <CheckCircle2 size={16} /> : connectionState === "error" ? <AlertCircle size={16} /> : <Activity size={16} />}
                {connectionState === "ok" ? "连接可用" : connectionState === "testing" ? "正在检测" : "连接诊断"}
              </span>
              <button className="text-button" onClick={() => copyText(diagnosticText, "diagnostics")}>
                <Clipboard size={15} />
                <span>{copied === "diagnostics" ? "已复制" : "复制"}</span>
              </button>
            </div>
            <div className="diagnostic-list">
              {diagnostics.map((step) => (
                <div key={step.name} className={`diagnostic-step ${step.ok ? "ok" : "fail"}`}>
                  <strong>{step.name}</strong>
                  <span>{step.detail}</span>
                </div>
              ))}
            </div>
          </section>
        )}
          <section className="settings-section">
          <h3>电脑状态</h3>
          <div className="status-grid">
            <span>电脑</span>
            <strong>{connectionState === "ok" ? "在线" : connectionState === "testing" ? "检测中" : "待确认"}</strong>
            <span>实时会话（仅 Codex）</span>
            <strong>{relayStatus?.live?.ok ? "可用" : relayStatus?.live?.error ?? "未检测"}</strong>
            <span>桌面端 Codex（仅 Codex）</span>
            <strong>{relayStatus?.desktopControl?.ok ? "可控制" : relayStatus?.desktopControl?.error ?? "未检测"}</strong>
            <span>上传目录</span>
            <strong>{relayStatus?.uploadDir ? shortPath(relayStatus.uploadDir) : "未检测"}</strong>
          </div>
          <div className="settings-actions">
            <button className="action-button" onClick={() => void refreshRelayStatus().catch(() => undefined)}>
              <Activity size={16} />
              <span>刷新状态</span>
            </button>
            {relayStatus?.uploadDir && (
              <button className="action-button" onClick={() => copyText(relayStatus.uploadDir, "upload-dir")}>
                <Clipboard size={16} />
                <span>{copied === "upload-dir" ? "已复制" : "复制上传目录"}</span>
              </button>
            )}
          </div>
        </section>
          <section className="settings-section"><details className="settings-disclosure"><DisclosureSummary>会话显示诊断（仅 Codex）</DisclosureSummary>
          <p className="update-note">出现显示或连接问题时，可复制不超过 2 KB 的摘要。详细报告单独保存为文件，最多 64 KB。仅含版本、身份指纹、数量及连接状态，不含正文、附件路径或密钥。</p>
          <div className="settings-actions"><button className="action-button" disabled={!codex?.available || codex.busy} onClick={() => void codex?.exportDiagnostics("copy")}>
            {codex?.busy ? <Loader2 size={16} className="spin" /> : <Copy size={16} />}
            <span>{codex?.busy ? "正在生成诊断…" : "复制诊断摘要"}</span>
          </button>
          <button className="action-button" disabled={!codex?.available || codex.busy} onClick={() => void codex?.exportDiagnostics("file")}><Download size={16} /><span>保存详细报告</span></button></div>
          {codex?.message && <p className="update-note" role="status">{codex.message}</p>}
        </details></section>
          </>}
        </Page>
      </aside>
  </>, document.body);
}
