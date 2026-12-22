import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { Navigation } from '../../app/navigation';
import { appVersionName, appVersionCode } from '../../app/config';
import { useBackLayer } from '../../shared/BackLayers';
import { apiDelete, apiGet, apiPost, buildUrl } from '../connection/http';
import { relayAuthorization } from '../connection/authorization';
import { VoiceInput } from '../voice/VoiceInput';
import { useCaptureVoice } from '../capture/useCaptureVoice';
import { chooseFeedbackTarget, collectFeedbackContext, feedbackIssueUrl, feedbackOpenEvent, feedbackStatusText, feedbackTargetErrorText, rememberFeedbackTarget, rememberedFeedbackTarget, validateFeedbackInput,
  type FeedbackContext, type FeedbackInput, type FeedbackItem, type FeedbackPreview, type FeedbackTarget, type OpenFeedbackOptions } from './model';
import { lastFeedbackError, observeFeedbackErrors } from './lastError';
import { createFeedbackSender, feedbackQueueStorage, feedbackRejectionText, feedbackRequeueLabel, requeueRejectedFeedback, type QueuedFeedback } from './queue';
import './feedback.css';

type Props = { scope: string; endpoint: string; token: string; navigation: Navigation; page: string };
export function FeedbackHost({ scope, endpoint, token, navigation, page }: Props) {
  const [opened, setOpened] = useState<{ options: OpenFeedbackOptions; context: FeedbackContext } | null>(null);
  const [queued, setQueued] = useState<QueuedFeedback[]>([]), [revision, setRevision] = useState(0), [storageError, setStorageError] = useState(''), [deliveryError, setDeliveryError] = useState('');
  const storage = useMemo(feedbackQueueStorage, []);
  useEffect(() => observeFeedbackErrors(scope, document.body, [token]), [scope, token]);
  useEffect(() => {
    const open = (event: Event) => {
      const options = (event as CustomEvent<OpenFeedbackOptions>).detail ?? {};
      setOpened({ options, context: collectFeedbackContext({ version: appVersionName,
        versionCode: appVersionCode, page, agentId: navigation.agentId ?? '', sessionId: navigation.sessionId ?? '',
        lastError: lastFeedbackError(scope), ...options.context }, navigator.userAgent) });
    };
    window.addEventListener(feedbackOpenEvent, open);
    return () => window.removeEventListener(feedbackOpenEvent, open);
  }, [scope, navigation, page]);
  useEffect(() => {
    const controller = new AbortController(), authorization = relayAuthorization(endpoint, token);
    const active = () => !controller.signal.aborted && !authorization.isRevoked() && Boolean(endpoint && token) && navigator.onLine !== false;
    const refresh = () => { void storage.list(scope).then(items => { if (!controller.signal.aborted) { setQueued(items); setStorageError(''); } }, () => { if (!controller.signal.aborted) setStorageError('反馈存储不可用，无法保存待发内容。'); }); };
    const instance = createFeedbackSender({ scope, storage, active, post: input => apiPost<FeedbackItem>(buildUrl(endpoint, '/api/feedback'), token, input, controller.signal),
      changed: () => { if (!controller.signal.aborted) { refresh(); setRevision(value => value + 1); } } });
    const resume = () => { refresh(); if (active() && !document.hidden) void instance.flush().then(() => { if (!controller.signal.aborted) setDeliveryError(''); }, error => {
      if (!controller.signal.aborted) setDeliveryError([400, 413, 422].includes((error as { status?: number }).status ?? 0)
        ? '电脑拒收了某条反馈，已停止自动重发；可以在下方「我的反馈」里重发或删除。' : (error as { status?: number }).status === 429 ? '每台设备每小时最多 20 条，已保存，稍后自动补发。' : '尚未送达电脑，已保存，连接恢复后自动补发。');
    }); };
    const timer = window.setInterval(resume, 30_000);
    const detach = authorization.subscribe(() => controller.abort());
    window.addEventListener('mobicodex-feedback-retry', resume); window.addEventListener('online', resume); document.addEventListener('visibilitychange', resume); resume();
    return () => { detach(); controller.abort(); clearInterval(timer); window.removeEventListener('mobicodex-feedback-retry', resume); window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume); };
  }, [scope, endpoint, token, storage]);
  async function submit(input: FeedbackInput) {
    validateFeedbackInput(input);
    await storage.add({ scope, input, createdAt: new Date().toISOString() });
    // Persistence is the acceptance boundary; a later refresh failure must not invite editing an already queued UUID.
    void storage.list(scope).then(setQueued).catch(() => {});
    window.dispatchEvent(new Event('mobicodex-feedback-retry'));
  }
  const reload = () => storage.list(scope).then(setQueued);
  async function requeue(clientId: string) {
    try { if (await requeueRejectedFeedback(storage, scope, clientId)) { await reload(); window.dispatchEvent(new Event('mobicodex-feedback-retry')); } }
    catch { setStorageError('反馈存储不可用，没能重发。'); }
  }
  async function discard(clientId: string) {
    try { await storage.remove(scope, clientId); await reload(); }
    catch { setStorageError('反馈存储不可用，没能删除。'); }
  }
  return opened && <FeedbackSheet scope={scope} endpoint={endpoint} token={token} options={opened.options} context={opened.context}
    queued={queued} revision={revision} storageError={storageError} deliveryError={deliveryError} submit={submit} close={() => setOpened(null)}
    requeue={requeue} discard={discard} />;
}

type SheetProps = Pick<Props, 'scope' | 'endpoint' | 'token'> & {
  options: OpenFeedbackOptions; context: FeedbackContext; queued: QueuedFeedback[]; revision: number; storageError: string; deliveryError?: string;
  submit: (input: FeedbackInput) => Promise<void>; close: () => void;
  requeue?: (clientId: string) => Promise<void>; discard?: (clientId: string) => Promise<void>;
};
export function FeedbackSheet({ scope, endpoint, token, options, context, queued, revision, storageError, deliveryError, submit, close, requeue, discard }: SheetProps) {
  const [text, setText] = useState(options.text ?? '');
  const [clientId, setClientId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false), lock = useRef(false), mounted = useRef(true);
  const [notice, setNotice] = useState(options.notice ?? ''), [error, setError] = useState(''), [listError, setListError] = useState(''), [items, setItems] = useState<FeedbackItem[]>([]);
  const [targets, setTargets] = useState<FeedbackTarget[]>([]), [target, setTarget] = useState(''), [preview, setPreview] = useState<FeedbackPreview | null>(null);
  // Repo management, offered only by a computer that says so (`manage`).
  const [manage, setManage] = useState(false), [managing, setManaging] = useState(false), [repoInput, setRepoInput] = useState(''), [labelInput, setLabelInput] = useState('');
  const [manageBusy, setManageBusy] = useState(false), [manageError, setManageError] = useState(''), [removing, setRemoving] = useState('');
  const sheet = useRef<HTMLElement>(null);
  const chosen = targets.find(entry => entry.id === target);
  const recovery = useCaptureVoice(scope, endpoint, token, value => setText(current => current ? `${current}\n${value}` : value));
  useBackLayer(true, () => { if (!lock.current) close(); }, 215);
  useEffect(() => {
    mounted.current = true; const previous = document.activeElement; sheet.current?.focus();
    return () => { mounted.current = false; if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (!endpoint || !token || navigator.onLine === false) { setListError('连接电脑后可查看处理状态。'); return; }
      try {
        const result = await apiGet<{ items: FeedbackItem[] }>(buildUrl(endpoint, '/api/feedback'), token, controller.signal);
        if (!controller.signal.aborted) { setItems(result.items); setListError(''); }
      } catch { if (!controller.signal.aborted) setListError('暂时无法读取处理状态，已保留待发反馈。'); }
    }
    const visible = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(visible, 30_000);
    window.addEventListener('mobicodex-feedback-retry', visible); window.addEventListener('online', visible); document.addEventListener('visibilitychange', visible); void refresh();
    return () => { controller.abort(); clearInterval(timer); window.removeEventListener('mobicodex-feedback-retry', visible); window.removeEventListener('online', visible); document.removeEventListener('visibilitychange', visible); };
  }, [endpoint, token, revision]);
  useEffect(() => {
    // An older computer offers no targets (or no such route): feedback then stays in its inbox as before.
    const controller = new AbortController();
    if (endpoint && token && navigator.onLine !== false) void apiGet<{ targets?: FeedbackTarget[]; manage?: boolean }>(buildUrl(endpoint, '/api/feedback/targets'), token, controller.signal).then(result => {
      if (controller.signal.aborted || !Array.isArray(result.targets)) return;
      setTargets(result.targets); setTarget(chooseFeedbackTarget(result.targets, rememberedFeedbackTarget(scope))); setManage(result.manage === true);
    }, () => {});
    return () => controller.abort();
  }, [scope, endpoint, token]);
  async function addTarget() {
    if (lock.current || !repoInput.trim()) return;
    lock.current = true; setManageBusy(true); setManageError(''); setRemoving(''); setNotice('');
    try {
      if (!endpoint || !token || navigator.onLine === false) throw new Error('offline');
      // The computer checks the repo with its own gh before saving it.
      const { target: added } = await apiPost<{ target: FeedbackTarget }>(buildUrl(endpoint, '/api/feedback/targets'), token,
        { repo: repoInput.trim(), ...(labelInput.trim() ? { label: labelInput.trim() } : {}) });
      if (mounted.current) {
        setTargets(current => [...current.filter(entry => entry.id !== added.id), added]);
        setTarget(added.id); rememberFeedbackTarget(scope, added.id);
        setRepoInput(''); setLabelInput(''); setNotice(`已添加 ${added.repo}${added.public ? '（公开仓库）' : ''}，「提交到」里可以选它了。`);
      }
    } catch (caught) { if (mounted.current) setManageError(feedbackTargetErrorText(caught)); }
    finally { lock.current = false; if (mounted.current) setManageBusy(false); }
  }
  async function removeTarget(entry: FeedbackTarget) {
    if (lock.current) return;
    if (removing !== entry.id) { setRemoving(entry.id); setManageError(''); return; }
    lock.current = true; setManageBusy(true); setManageError(''); setNotice('');
    const drop = () => {
      const rest = targets.filter(item => item.id !== entry.id);
      setTargets(rest); setRemoving(''); if (target === entry.id) setTarget(chooseFeedbackTarget(rest, null));
    };
    try {
      if (!endpoint || !token || navigator.onLine === false) throw new Error('offline');
      await apiDelete(buildUrl(endpoint, `/api/feedback/targets/${encodeURIComponent(entry.id)}`), token);
      if (mounted.current) { drop(); setNotice(`已从列表里删掉 ${entry.repo}；已经提交的 issue 不受影响。`); }
    } catch (caught) {
      if (!mounted.current) return;
      if ((caught as { code?: unknown } | null)?.code === 'feedback_unknown_target') drop();
      setManageError(feedbackTargetErrorText(caught));
    } finally { lock.current = false; if (mounted.current) setManageBusy(false); }
  }
  async function showPreview() {
    if (lock.current || !chosen) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (!endpoint || !token || navigator.onLine === false) throw new Error('预览要连着电脑才能生成，请联网后再试。');
      const input = { text: text.trim(), context, target: chosen.id };
      validateFeedbackInput({ clientId, ...input });
      const result = await apiPost<FeedbackPreview>(buildUrl(endpoint, '/api/feedback/preview'), token, input);
      if (mounted.current) setPreview(result);
    } catch (caught) { if (mounted.current) setError(caught instanceof Error && caught.message ? `没能生成预览：${caught.message}` : '没能生成预览，请重试。'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  async function send() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      // Only a previewed text can go to GitHub: the preview hides the form, so the text cannot change after it.
      const input: FeedbackInput = { clientId, text: text.trim(), context, ...(preview ? { target: preview.target.id } : {}) };
      validateFeedbackInput(input); await submit(input);
      if (mounted.current) {
        setText(''); setPreview(null); setClientId(crypto.randomUUID());
        setNotice(preview ? `已交给电脑提交到 ${preview.target.repo}，结果见下方。没连上时会自动补发。` : '反馈已保存，送达与处理进度见下方。离线时会自动补发。');
      }
    } catch (caught) { if (mounted.current) setError(caught instanceof Error ? caught.message : '未能保存反馈，请保持面板打开后重试。'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  const fields: Array<[keyof FeedbackContext, string]> = [['version', '版本'], ['versionCode', '版本号'], ['page', '页面'], ['agentId', 'Agent'], ['sessionId', '会话'], ['lastError', '最近出错原因'], ['model', '机型'], ['os', '系统']];
  return createPortal(<div className="voice-scrim feedback-scrim" onClick={event => { if (event.target === event.currentTarget && !busy) close(); }}>
    <section ref={sheet} className="voice-sheet feedback-sheet" role="dialog" aria-modal="true" aria-label="反馈问题" tabIndex={-1} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }
      if (event.key === 'Tab') {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')], first = controls[0], last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === sheet.current)) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <header><strong>反馈问题</strong><button type="button" className="icon-button" aria-label="关闭反馈" disabled={busy} onClick={close}><X size={18} /></button></header>
      <p className="setting-description">{targets.length
        ? '选了仓库的反馈会先预览，确认后由电脑上的网关提交成 GitHub issue；提交前会隐藏本机路径、用户名、邮箱、网址、IP 地址和密钥。选「只存到电脑」就不会发到 GitHub。'
        : `内容先存到电脑的本地收件箱，不会直接发布到 GitHub。请检查文字中是否有个人信息。${manage ? '也可以添加 GitHub 仓库，由电脑直接提交成 issue。' : ''}`}</p>
      {preview ? <section className="feedback-preview" aria-label="提交前预览">
        <h3>提交前预览</h3>
        <p role="note">{preview.target.public ? `将公开发布到 ${preview.target.repo}，所有人都能看到。` : `将提交到 ${preview.target.repo}。`}</p>
        <strong>{preview.title}</strong>
        <pre>{preview.body}</pre>
        <div className="feedback-preview-actions">
          <button type="button" className="text-button" disabled={busy} onClick={() => setPreview(null)}>返回修改</button>
          <button type="button" className="action-button" disabled={busy} onClick={() => void send()}>{busy ? '正在保存…' : '确认提交'}</button>
        </div>
      </section> : <>
        <label>一句话描述<textarea aria-label="问题描述" value={text} maxLength={2000} rows={3} disabled={busy} onChange={event => setText(event.target.value)} /></label>
        {!busy && <VoiceInput endpoint={endpoint} token={token} draft={text} onDraft={setText} scope={scope} thread={`feedback:${clientId}`} recovery={recovery} capture />}
        {targets.length > 0 && <label>提交到<select aria-label="提交到" value={target} disabled={busy} onChange={event => { setTarget(event.target.value); rememberFeedbackTarget(scope, event.target.value); }}>
          {targets.map(entry => <option key={entry.id} value={entry.id}>{entry.label}（GitHub issue{entry.public ? '，公开' : ''}）</option>)}
          <option value="">只存到电脑</option>
        </select></label>}
        {manage && <button type="button" className="text-button" aria-expanded={managing} disabled={busy || manageBusy} onClick={() => { setManaging(open => !open); setManageError(''); setRemoving(''); }}>
          {managing ? '收起仓库管理' : targets.length ? '管理 GitHub 仓库' : '添加 GitHub 仓库'}</button>}
        {manage && managing && <section className="feedback-repos" aria-label="GitHub 仓库">
          <p className="setting-description">由电脑上登录的 gh 提交 issue。这个列表只存在这台电脑的网关里，不会跟着 App 给别人。</p>
          {targets.length > 0 && <ul>{targets.map(entry => <li key={entry.id}>
            <span>{entry.label}<small>{entry.repo}{entry.public ? ' · 公开' : ' · 私有'}</small></span>
            {entry.removable === false ? <small>写在电脑的网关配置里</small>
              : <button type="button" className="text-button" disabled={busy || manageBusy} onClick={() => void removeTarget(entry)}>{removing === entry.id ? '确认删除' : '删除'}</button>}
          </li>)}</ul>}
          <label>GitHub 仓库<input aria-label="GitHub 仓库" value={repoInput} placeholder="用户名/仓库名，或粘贴仓库链接" maxLength={300} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            disabled={busy || manageBusy} onChange={event => setRepoInput(event.target.value)} /></label>
          <label>显示名称（可不填）<input aria-label="显示名称" value={labelInput} placeholder="不填就用仓库名" maxLength={40} disabled={busy || manageBusy} onChange={event => setLabelInput(event.target.value)} /></label>
          <button type="button" className="action-button" disabled={busy || manageBusy || !repoInput.trim()} onClick={() => void addTarget()}>{manageBusy ? '正在核对仓库…' : '添加仓库'}</button>
          {manageError && <p role="alert">{manageError}</p>}
        </section>}
        <details open><summary>自动附带的信息</summary><dl className="feedback-context">{fields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{String(context[key]) || '无'}</dd></div>)}</dl></details>
        <button type="button" className="action-button" disabled={busy || !text.trim() || text.length > 2000} onClick={() => void (chosen ? showPreview() : send())}>
          {busy ? (chosen ? '正在生成预览…' : '正在保存…') : chosen ? '预览' : '提交反馈'}</button>
      </>}
      {notice && <p role="status">{notice}</p>}{(error || storageError) && <p role="alert">{error || storageError}</p>}
      <section aria-label="我的反馈"><h3>我的反馈</h3><p>已提交、已修复或不处理的反馈，7 天没有变化后会从电脑上自动清理。</p><button type="button" className="text-button" onClick={() => window.dispatchEvent(new Event('mobicodex-feedback-retry'))}>刷新状态 / 重试补发</button>
        {listError && <p role="status">{listError}</p>}{queued.length > 0 && deliveryError && <p role="status">{deliveryError}</p>}
        {queued.filter(entry => !entry.rejected && !items.some(item => item.clientId === entry.input.clientId)).map(entry => <div key={entry.input.clientId} className="page-row"><span className="page-row-main">{entry.input.text.slice(0, 80)}</span><span className="page-row-trailing">待发送（已保存在手机）</span></div>)}
        {queued.filter(entry => entry.rejected).map(entry => <div key={entry.input.clientId} className="page-row"><span className="page-row-main">{entry.input.text.slice(0, 80)}</span><span className="page-row-trailing">电脑拒收：{feedbackRejectionText(entry)}，不再自动重发。 {requeue && <button type="button" className="text-button" onClick={() => void requeue(entry.input.clientId)}>{feedbackRequeueLabel(entry)}</button>}{discard && <button type="button" className="text-button" onClick={() => void discard(entry.input.clientId)}>删除</button>}</span></div>)}
        {items.map(item => { const url = feedbackIssueUrl(item.status), status = feedbackStatusText(item.status, item.target);
          return <div key={item.id} className="page-row"><span className="page-row-main">{item.text.slice(0, 80)}</span><span className="page-row-trailing">{url ? <a href={url} target="_blank" rel="noreferrer">{status}</a> : status}</span></div>; })}
        {!queued.length && !items.length && !listError && <p>还没有反馈。</p>}
      </section>
    </section>
  </div>, document.body);
}
