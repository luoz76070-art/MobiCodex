import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, Clock, Minus } from 'lucide-react';
import type { Navigation } from '../../app/navigation';
import { appVersionName, appVersionCode } from '../../app/config';
import { useBackLayer } from '../../shared/BackLayers';
import { FullPage, Page, PageCard, PageRow } from '../../shared/Page';
import { formatListTime } from '../../shared/format';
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
  const chosen = targets.find(entry => entry.id === target);
  const recovery = useCaptureVoice(scope, endpoint, token, value => setText(current => current ? `${current}\n${value}` : value));
  const leave = () => { if (!lock.current) close(); };
  // The preview and the repo list are pages of their own; back returns to the form first.
  const inner = Boolean(preview) || managing;
  const showForm = () => { if (!lock.current) { setPreview(null); setManaging(false); setManageError(''); setRemoving(''); } };
  useBackLayer(true, leave, 215);
  useBackLayer(inner, showForm, 216);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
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
  const alerts = <>{notice && <p className="page-note" role="status">{notice}</p>}{(error || storageError) && <p className="page-note error" role="alert">{error || storageError}</p>}</>;
  return createPortal(<FullPage label="反馈问题" className="feedback-page" onClose={inner ? showForm : leave}>
    {preview ? <Page title="提交前预览" subtitle={preview.target.public ? `将公开发布到 ${preview.target.repo}，所有人都能看到。` : `将提交到 ${preview.target.repo}。`} onBack={showForm}>
      <PageCard className="feedback-preview"><strong>{preview.title}</strong><pre>{preview.body}</pre></PageCard>
      {alerts}
      <button type="button" className="page-button wide" disabled={busy} onClick={() => void send()}>{busy ? '正在保存…' : '确认提交'}</button>
      <button type="button" className="page-button quiet wide" disabled={busy} onClick={showForm}>返回修改</button>
    </Page> : managing ? <Page title="GitHub 仓库" subtitle="由电脑上登录的 gh 提交 issue" onBack={showForm}>
      {targets.length > 0 && <PageCard>{targets.map(entry => <PageRow key={entry.id} trailing={entry.removable === false ? '写在电脑的网关配置里'
        : <button type="button" className="text-button" disabled={busy || manageBusy} onClick={() => void removeTarget(entry)}>{removing === entry.id ? '确认删除' : '删除'}</button>}>
        <span>{entry.label}</span><small>{entry.repo}{entry.public ? ' · 公开' : ' · 私有'}</small></PageRow>)}</PageCard>}
      <PageCard className="feedback-form">
        <label>GitHub 仓库<input aria-label="GitHub 仓库" value={repoInput} placeholder="用户名/仓库名，或粘贴仓库链接" maxLength={300} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          disabled={busy || manageBusy} onChange={event => setRepoInput(event.target.value)} /></label>
        <label>显示名称（可不填）<input aria-label="显示名称" value={labelInput} placeholder="不填就用仓库名" maxLength={40} disabled={busy || manageBusy} onChange={event => setLabelInput(event.target.value)} /></label>
        <button type="button" className="page-button wide" disabled={busy || manageBusy || !repoInput.trim()} onClick={() => void addTarget()}>{manageBusy ? '正在核对仓库…' : '添加仓库'}</button>
      </PageCard>
      {manageError && <p className="page-note error" role="alert">{manageError}</p>}{alerts}
      <p className="page-note">这个列表只存在这台电脑的网关里，不会跟着 App 给别人。</p>
    </Page> : <Page title="反馈问题" onBack={leave}>
      <PageCard>
        <div className="feedback-text"><textarea aria-label="问题描述" value={text} maxLength={2000} rows={4} disabled={busy} placeholder="一句话说清哪里不对、想要什么样" onChange={event => setText(event.target.value)} />
          {!busy && <VoiceInput endpoint={endpoint} token={token} draft={text} onDraft={setText} scope={scope} thread={`feedback:${clientId}`} recovery={recovery} capture />}</div>
        {targets.length > 0 && <label className="page-row"><span className="page-row-main">提交到</span><select aria-label="提交到" value={target} disabled={busy} onChange={event => { setTarget(event.target.value); rememberFeedbackTarget(scope, event.target.value); }}>
          {targets.map(entry => <option key={entry.id} value={entry.id}>{entry.label}{entry.public ? ' · 公开' : ''}</option>)}
          <option value="">只存到电脑</option>
        </select></label>}
        {manage && <PageRow disabled={busy || manageBusy} onClick={() => { setManaging(true); setManageError(''); setRemoving(''); setNotice(''); }}>{targets.length ? '管理 GitHub 仓库' : '添加 GitHub 仓库'}</PageRow>}
        <details className="page-details"><summary className="page-row"><span className="page-row-main">自动附带的信息</span><span className="page-row-trailing">版本、页面、机型</span></summary>
          <dl className="feedback-context">{fields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{String(context[key]) || '无'}</dd></div>)}</dl></details>
      </PageCard>
      <p className="page-note">{chosen ? '提交前先给你预览；本机路径、用户名、邮箱、网址、IP 地址和密钥会自动隐藏。' : '内容先存到电脑的本地收件箱，不会发到 GitHub。请检查文字里有没有个人信息。'}</p>
      {alerts}
      <button type="button" className="page-button wide" disabled={busy || !text.trim() || text.length > 2000} onClick={() => void (chosen ? showPreview() : send())}>
        {busy ? (chosen ? '正在生成预览…' : '正在保存…') : chosen ? '预览' : '提交反馈'}</button>
      <section aria-label="我的反馈" className="feedback-mine"><div className="page-group-title"><h2>我的反馈</h2><button type="button" className="text-button" onClick={() => window.dispatchEvent(new Event('mobicodex-feedback-retry'))}>刷新 / 补发</button></div>
        {listError && <p className="page-note" role="status">{listError}</p>}{queued.length > 0 && deliveryError && <p className="page-note" role="status">{deliveryError}</p>}
        {(queued.length > 0 || items.length > 0) && <PageCard><ol className="page-items">
          {queued.filter(entry => !entry.rejected && !items.some(item => item.clientId === entry.input.clientId)).map(entry => <li key={entry.input.clientId} className="page-item"><FeedbackRow icon="wait" text={entry.input.text} status="待发送（已保存在手机）" time={entry.createdAt} /></li>)}
          {queued.filter(entry => entry.rejected).map(entry => <li key={entry.input.clientId} className="page-item is-failed"><FeedbackRow icon="failed" text={entry.input.text} status={`电脑拒收：${feedbackRejectionText(entry)}，不再自动重发`} time={entry.createdAt}>
            {requeue && <button type="button" className="text-button" onClick={() => void requeue(entry.input.clientId)}>{feedbackRequeueLabel(entry)}</button>}
            {discard && <button type="button" className="text-button" onClick={() => void discard(entry.input.clientId)}>删除</button>}</FeedbackRow></li>)}
          {items.map(item => { const url = feedbackIssueUrl(item.status), status = feedbackStatusText(item.status, item.target), state = item.status.state;
            return <li key={item.id} className={`page-item${state === 'fixed' ? ' is-done' : ''}`}><FeedbackRow icon={state === 'fixed' ? 'done' : state === 'dismissed' ? 'closed' : 'wait'} text={item.text} time={item.createdAt}
              status={url ? <a href={url} target="_blank" rel="noreferrer">{status}</a> : status} /></li>; })}
        </ol></PageCard>}
        {!queued.length && !items.length && !listError && <p className="page-empty">还没有反馈。</p>}
        <p className="page-note">已提交、已修复或不处理的反馈，7 天没有变化后会从电脑上自动清理。</p>
      </section>
    </Page>}
  </FullPage>, document.body);
}

const feedbackIcons = { wait: Clock, failed: CircleAlert, done: Check, closed: Minus };
function FeedbackRow({ icon, text, status, time, children }: { icon: keyof typeof feedbackIcons; text: string; status: ReactNode; time: string; children?: ReactNode }) {
  const Icon = feedbackIcons[icon];
  return <div className="page-item-main"><span className="page-item-icon" aria-hidden="true"><Icon size={18} /></span>
    <span className="page-item-text"><strong>{text.slice(0, 80)}</strong><small>{status}</small>{children && <span className="feedback-row-actions">{children}</span>}</span>
    <time dateTime={time}>{formatListTime(time)}</time></div>;
}
