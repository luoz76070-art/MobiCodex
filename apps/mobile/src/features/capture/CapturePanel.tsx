import { ItemHandoff } from '../handoff/ItemHandoff';
import { ItemDiscussion } from '../handoff/ItemDiscussion';
import { ItemStateActions } from '../handoff/ItemStateActions';
import type { SessionTarget } from '../../app/sessionTargets';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImagePlus, Trash2, X } from 'lucide-react';
import type { WorkItem, WorkItemResponse } from '../../../../../shared/workItem';
import { FullPage, Page, PageCard, PageRow } from '../../shared/Page';
import { workItemTabs } from '../workItems/model';
import { voiceDraftHash } from '../voice/recovery';
import { VoiceInput } from '../voice/VoiceInput';
import { useDeviceRevoked } from '../connection/useDeviceRevoked';
import { deviceRevokedMessage } from '../connection/authorization';
import { captureApi, canvasPreview, captureTransaction, rebaseDraft, type CaptureTransaction } from './model';
import { useCaptureVoice } from './useCaptureVoice';
import './capture.css';

type CaptureInitialDraft = { key: string; detail: string; files: File[] };
type TextShareTransaction = { uid: string; mutationId: string; storeId: string | null; title: string; detail: string; posted: boolean; confirmed: boolean };
type Props = { initialDraft?: CaptureInitialDraft; itemUid?: string | null; onOpenTarget: (target: SessionTarget) => void; endpoint: string; token: string; scope: string; open: boolean; onClose: () => void };
/** A chosen photo before it is saved; the preview URL lives as long as the tile. */
function PhotoTile({ file, disabled, onRemove }: { file: File; disabled: boolean; onRemove: () => void }) {
  const [src, setSrc] = useState('');
  useEffect(() => { const url = URL.createObjectURL(file); setSrc(url); return () => URL.revokeObjectURL(url); }, [file]);
  return <div className="capture-photo">{src && <img src={src} alt={file.name} />}<button type="button" aria-label={`移除 ${file.name}`} disabled={disabled} onClick={onRemove}><X size={14} aria-hidden="true" /></button></div>;
}
/** New work item, or one saved card with its state, images and handoff. */
export function CapturePanel({ initialDraft, itemUid = null, endpoint, token, scope, open, onClose, onOpenTarget }: Props) {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const currentDraft = useRef({ draftId, detail: '', writable: false });
  const [title, setTitle] = useState(''), [detail, setDetail] = useState(''), [raw, setRaw] = useState<string | null>(null), [files, setFiles] = useState<File[]>([]);
  const [item, setItem] = useState<WorkItem | null>(null);
  const [images, setImages] = useState<{ id: string; src: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const appliedInitialDrafts = useRef(new Set<string>());
  const textShare = useRef(false);
  const revoked = useDeviceRevoked(endpoint, token);
  const lifetime = useRef(new AbortController()), api = useMemo(() => captureApi(endpoint, token, () => lifetime.current.signal), [endpoint, token]);
  const tx = useRef<CaptureTransaction | TextShareTransaction | null>(null), working = useRef(false), input = useRef<HTMLInputElement | null>(null);
  const pending = useRef<{ kind: 'edit' | 'delete'; uid: string; mutationId: string; expectedRevision: number; title: string; detail: string } | null>(null);
  currentDraft.current = { draftId, detail, writable: !tx.current && !item };
  const shown = useRef({ item, title, detail }); shown.current = { item, title, detail };
  const voice = useCaptureVoice(`capture:${scope}:${draftId}`, endpoint, token, async (text, record) => {
    const before = currentDraft.current, hash = await voiceDraftHash(before.detail);
    if (currentDraft.current.draftId !== before.draftId || !currentDraft.current.writable) return;
    if (record.draftHash !== hash || currentDraft.current.detail !== before.detail) { setNotice(`已取回原始转写，说明已变化，未覆盖：${text}`); return; }
    setRaw(text); setDetail(before.detail ? `${before.detail}\n\n${text}` : text); setNotice('已取回原始转写');
  });
  const locked = busy || Boolean(tx.current || pending.current), connected = online && Boolean(endpoint && token) && !revoked;
  useEffect(() => {
    lifetime.current = new AbortController();
    const network = () => setOnline(navigator.onLine); window.addEventListener('online', network); window.addEventListener('offline', network);
    return () => { lifetime.current.abort(); window.removeEventListener('online', network); window.removeEventListener('offline', network); };
  }, [lifetime]);
  async function run(action: () => Promise<void>) {
    if (working.current || !connected) { if (!connected) setError(revoked ? deviceRevokedMessage : '需要连接电脑'); return; }
    working.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (caught) {
      if (!lifetime.current.signal.aborted) {
        const status = (caught as { status?: number }).status, message = caught instanceof Error ? caught.message : '';
        setError(status === 401 ? deviceRevokedMessage : !online || /fetch|Network|timeout|Connect|ECONN/i.test(message) ? '需要连接电脑；当前内容仍保留，请连接后重试。'
          : status === 507 ? '捕获存储或单卡容量已满，请减少图片或联系电脑端处理。'
          : status === 413 ? '图片尺寸或内容超过上限，请减少大小后重试。'
          : status === 422 ? '图片格式或结构不支持，请选择有效的静态 JPEG、PNG、WebP。'
          : `未完成：${message || '需要连接电脑'}。当前内容仍保留，请核对后重试。`);
        if (status === 410) { pending.current = null; tx.current = null; setItem(null); setNotice('这张卡已被删除；当前文字仍保留，可复制或用于新卡。'); }
      }
    } finally { working.current = false; if (!lifetime.current.signal.aborted) setBusy(false); }
  }
  function show(value: WorkItem) { setItem(value); setTitle(value.title); setDetail(value.detail); setRaw(value.capture?.rawTranscript ?? null); setFiles([]); setImages([]); }
  /**
   * The computer changed this card. While the user is editing, a new text is not taken over, and neither is its revision:
   * saving then reports the conflict instead of silently replacing what the computer just wrote.
   */
  function sync(value: WorkItem) {
    const now = shown.current;
    if (now.item?.uid === value.uid && (value.title !== now.item.title || value.detail !== now.item.detail)) {
      if (now.title !== now.item.title || now.detail !== now.item.detail) return;
      setTitle(value.title); setDetail(value.detail);
    }
    setItem(value);
  }
  function reset() { setDraftId(crypto.randomUUID()); setItem(null); setTitle(''); setDetail(''); setRaw(null); setFiles([]); setImages([]); tx.current = null; pending.current = null; textShare.current = false; setNotice(''); setError(''); }
  async function save() {
    if (item) {
      pending.current ??= { kind: 'edit', uid: item.uid, mutationId: crypto.randomUUID(), expectedRevision: item.revision, title: title.trim() || item.title, detail };
      const p = pending.current; if (p.kind !== 'edit') throw new Error('请先重试删除或刷新卡片');
      const saved = await api.edit(p.uid, { mutationId: p.mutationId, expectedRevision: p.expectedRevision, title: p.title, detail: p.detail });
      show(saved.item); pending.current = null; setNotice('修改已保存');
    } else {
      if (!tx.current && textShare.current && !files.length && raw === null) {
        const textTitle = title.trim() || [...detail.trim().split('\n')[0]].slice(0, 200).join('') || '分享事项';
        if ([...textTitle].length > 200 || new TextEncoder().encode(detail).length > 65536) throw new Error('标题最多200字，说明最多64KiB');
        tx.current = { uid: crypto.randomUUID(), mutationId: crypto.randomUUID(), storeId: null, title: textTitle, detail, posted: false, confirmed: false };
      }
      tx.current ??= captureTransaction({ title, detail, rawTranscript: raw, files });
      const frozen = tx.current;
      let saved: WorkItemResponse;
      if ('capture' in frozen) saved = await api.save(frozen, canvasPreview);
      else {
        const info = await api.list();
        if (frozen.storeId && frozen.storeId !== info.storeId) throw new Error('电脑事项存储已变化，请核对原连接');
        frozen.storeId = info.storeId; frozen.posted = true;
        const created = await api.request<WorkItemResponse>('/api/work-items', 'POST', { uid: frozen.uid, mutationId: frozen.mutationId,
          expectedRevision: 0, storeId: frozen.storeId, kind: 'task', title: frozen.title, detail: frozen.detail, assets: [], codeRefs: [] });
        saved = await api.get(frozen.uid);
        if (created.storeId !== frozen.storeId || saved.storeId !== frozen.storeId || saved.item.uid !== frozen.uid) throw new Error('事项回读未确认，请重试核对');
        frozen.confirmed = true;
      }
      show(saved.item); tx.current = null; textShare.current = false; setNotice('事项已保存 · 待处理');
    }
  }
  async function remove() {
    if (!item) return;
    pending.current ??= { kind: 'delete', uid: item.uid, mutationId: crypto.randomUUID(), expectedRevision: item.revision, title, detail };
    const p = pending.current; if (p.kind !== 'delete') throw new Error('请先重试保存或刷新卡片');
    await api.remove(p.uid, { mutationId: p.mutationId, expectedRevision: p.expectedRevision }); reset(); setNotice('捕获卡已删除');
  }
  async function evidence() {
    if (!item?.capture) return;
    const next: typeof images = [];
    for (const id of item.capture.assetIds) {
      if (item.assets.some(a => a.id === id)) continue;
      const value = await api.image(id);
      if (value.asset.role === 'preview') next.push({ id, src: `data:${value.asset.mimeType};base64,${value.dataBase64}`, label: value.asset.fileName });
    }
    setImages(next);
  }
  // The items page opens a saved card by uid, or asks for a fresh draft; an unsaved new draft is never cleared.
  useEffect(() => {
    if (!open) return;
    if (itemUid && item?.uid !== itemUid) void run(async () => show((await api.get(itemUid)).item));
    else if (!itemUid && item && !tx.current && !pending.current) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, itemUid]);
  useEffect(() => {
    if (!open || !initialDraft || itemUid || item || tx.current || pending.current || working.current || appliedInitialDrafts.current.has(initialDraft.key)) return;
    appliedInitialDrafts.current.add(initialDraft.key);
    textShare.current = true;
    setDetail(current => [current, initialDraft.detail].filter(Boolean).join('\n\n'));
    setFiles(current => [...current, ...initialDraft.files]);
  }, [open, itemUid, item, initialDraft]);
  const controlsDisabled = busy || !connected;
  const leave = () => { if (!busy) onClose(); };
  const edited = Boolean(item && (title !== item.title || detail !== item.detail));
  const choosePhotos = () => input.current?.click();
  const saveLabel = tx.current ? '重试保存并核对' : item ? '保存修改' : '保存事项';
  return <>
    {open && createPortal(<FullPage label={item ? '事项' : '新建事项'} className="capture-page" onClose={leave}>
      <Page title={item ? '事项' : '新建事项'} subtitle={item ? workItemTabs.find(tab => tab.state === item.state)?.label : '保存后可以再交给 Agent'} onClose={leave}
        action={<button type="button" className="page-button" aria-label={saveLabel} disabled={controlsDisabled || pending.current?.kind === 'delete'} onClick={() => void run(save)}>{busy ? '处理中…' : tx.current ? '重试保存' : '保存'}</button>}
        footer={item ? <ItemDiscussion key={item.uid} item={item} send={api.request} disabled={controlsDisabled || locked} edited={edited} onItem={sync} onOpenTarget={onOpenTarget} onDeleted={() => { reset(); onClose(); }} /> : <div className="capture-bar">
          <button type="button" className="icon-button" aria-label="从相册选图" disabled={locked || !connected} onClick={choosePhotos}><ImagePlus size={22} aria-hidden="true" /></button>
          <span>{!locked && connected ? '也可以点麦克风说' : ''}</span>
          {!locked && connected && <VoiceInput capture onCapture={setRaw} endpoint={endpoint} token={token} draft={detail} onDraft={setDetail} scope={`capture:${scope}:${draftId}`} thread={`capture:${draftId}`} recovery={voice} />}
        </div>}>
      {!connected && <p className="page-note error" role="alert">{revoked ? deviceRevokedMessage : '需要连接电脑'}</p>}
      {notice && <p className="page-note" role="status">{notice}</p>}{error && <p className="page-note error" role="alert">{error}</p>}
      {tx.current && !tx.current.confirmed && <p className="page-note">当前保存内容已固定，请重试同一事项；关闭应用后未确认内容无法恢复。</p>}
      <div className="capture-fields">
        <input className="capture-title" aria-label="事项标题" value={title} disabled={locked || !connected} onChange={e => setTitle(e.target.value)} placeholder="标题（不填就用默认标题）" />
        <textarea className="capture-detail" aria-label="事项说明" value={detail} disabled={locked || !connected} onChange={e => setDetail(e.target.value)} rows={6} placeholder="说明" />
      </div>
      {!item && <>
        <input ref={input} hidden type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={event => {
          const selected = Array.from(event.target.files ?? []); event.target.value = '';
          if (files.length + selected.length > 16 || [...files, ...selected].reduce((n, f) => n + f.size, 0) > 100 * 1024 * 1024) { setError('每张卡最多16张图片，合计不超过100MiB（含预览）'); return; }
          if (selected.some(f => !['image/jpeg','image/png','image/webp'].includes(f.type) || f.size > 25 * 1024 * 1024)) { setError('只支持25MiB以内的静态 JPEG、PNG、WebP'); return; }
          setFiles(current => [...current, ...selected]);
        }} />
        {files.length > 0 && <div className="capture-photos">{files.map((file, index) => <PhotoTile key={index} file={file} disabled={locked} onRemove={() => setFiles(current => current.filter((_, i) => i !== index))} />)}
          <button type="button" className="capture-photo-add" aria-label="再加一张图" disabled={locked || !connected} onClick={choosePhotos}><ImagePlus size={22} aria-hidden="true" /></button></div>}
      </>}
      {raw !== null && <PageCard className="page-details"><details><summary className="page-row"><span className="page-row-main">由语音整理，看原话</span></summary><textarea aria-label="事项原始转写" readOnly value={raw} rows={4} /></details></PageCard>}
      {item && <PageCard className="handoff-panel"><ItemStateActions item={item} send={api.request} disabled={controlsDisabled || locked} onItem={sync} /></PageCard>}
      {item?.capture?.assetsPurgedAt ? <p className="page-note">图片已按保留期从电脑上清理，文字仍然保留。</p>
        : item && item.assets.length > 0 && <><div className="page-group-title"><h2>图片</h2></div><PageCard>
          {item.capture && <PageRow disabled={controlsDisabled} onClick={() => void run(evidence)}>查看图片预览</PageRow>}
          {item.assets.map(a => <PageRow key={a.id} disabled={controlsDisabled} trailing="查看原图" onClick={() => void run(async () => {
            const value = await api.image(a.id); setImages([{ id: a.id, src: `data:${value.asset.mimeType};base64,${value.dataBase64}`, label: `${a.fileName}（原图，方向 ${value.asset.orientation}）` }]);
          })}>{a.fileName}</PageRow>)}</PageCard></>}
      {images.map(image => <figure className="capture-image" key={image.id}><img src={image.src} alt={image.label} /><figcaption>{image.label}</figcaption></figure>)}
      {item && <PageCard className="handoff-panel"><ItemHandoff key={item.uid} item={item} send={api.request} disabled={controlsDisabled || locked || edited} onItem={sync} onOpenTarget={onOpenTarget} />
        {edited && <p>交接前请先保存修改。</p>}</PageCard>}
      {tx.current && !tx.current.posted && <button type="button" className="page-button quiet wide" disabled={busy} onClick={() => { tx.current = null; setError(''); }}>返回编辑</button>}
      {pending.current && item && <button type="button" className="page-button quiet wide" disabled={controlsDisabled} onClick={() => void run(async () => { const value = await api.get(item.uid); pending.current = null; setDetail(rebaseDraft(item.detail, detail, value.item.detail)); if (title === item.title) setTitle(value.item.title); setItem(value.item); setNotice(value.item.detail === item.detail ? '已刷新版本；你的标题和说明仍保留，请核对后再保存' : '已换成电脑上的最新内容，你新写的几行放在最前面，请核对后再保存'); })}>刷新版本并核对</button>}
      {item && !tx.current && <button type="button" className="page-button quiet wide" disabled={busy || Boolean(pending.current)} onClick={reset}>新建另一张</button>}
      {item?.capture && item.everDispatched && item.currentAttempt.delivery !== 'none' && <p className="page-note">已交给 Agent，删除会让对方读不到图片，所以不能删除。</p>}
      {item?.capture && !item.everDispatched && item.state === 'todo' && item.currentAttempt.delivery === 'none' && <button type="button" className="page-button danger wide" aria-label="删除事项" disabled={controlsDisabled || pending.current?.kind === 'edit'} onClick={() => { if (pending.current?.kind === 'delete' || window.confirm('删除这张尚未派发的捕获卡？')) void run(remove); }}><Trash2 size={18} aria-hidden="true" />删除事项</button>}
      </Page>
    </FullPage>, document.body)}
  </>;
}
