import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DiscussionContents, WorkItem, WorkItemResponse } from '../../../../../shared/workItem';
import type { SessionTarget } from '../../app/sessionTargets';
import { useBackLayer } from '../../shared/BackLayers';
import { BottomSheet } from '../../shared/Page';
import { discussionStage, removable, type HandoffSend } from './model';

type Props = { item: WorkItem; send: HandoffSend; disabled: boolean; edited: boolean; onItem: (item: WorkItem) => void; onOpenTarget: (target: SessionTarget) => void; onDeleted: () => void };
/** 「聊聊」: talk a card over in a new session before anything is done. Shown only for computers that can open one. */
export function ItemDiscussion({ item, send, disabled, edited, onItem, onOpenTarget, onDeleted }: Props) {
  const [discuss, setDiscuss] = useState<WorkItemResponse['discuss']>(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [contents, setContents] = useState<DiscussionContents | null>(null), [withNote, setWithNote] = useState(false);
  const close = () => { if (!busy) setContents(null); };
  useBackLayer(contents !== null, close, 225);
  const stage = discussionStage(item, discuss, Date.now()), every = stage === 'opening' || stage === 'late' ? 5000 : stage === 'open' && item.state === 'in_progress' ? 15000 : 0, route = `/api/work-items/${item.uid}`;
  function take(value: WorkItemResponse) { setDiscuss(value.discuss); if (value.item.revision > item.revision) onItem(value.item); }
  useEffect(() => {
    let stopped = false;
    const read = () => void send<WorkItemResponse>(route).then(value => { if (!stopped) take(value); }, () => {});
    read();
    const timer = every ? setInterval(read, every) : undefined;
    return () => { stopped = true; clearInterval(timer); };
    // A new revision may carry the session; `take` always sees this render's card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, item.revision, every, send]);
  async function ask() {
    if (busy || disabled) return;
    setBusy(true); setError('');
    try { take(await send<WorkItemResponse>(`${route}/discuss`, 'POST', { mutationId: crypto.randomUUID(), expectedRevision: item.revision })); }
    catch (e) {
      setError(e instanceof Error ? e.message : '没有送到电脑，请重试');
      await send<WorkItemResponse>(route).then(take, () => {}); // a stale card would refuse the next tap as well
    } finally { setBusy(false); }
  }
  async function act(work: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : '没有送到电脑，请重试'); } finally { setBusy(false); }
  }
  function stop() {
    if (!window.confirm('不做了？\n\n正在做的会停下来，对话和记录都留着，以后还能接着聊。已经改过的东西不会改回去。')) return;
    void act(async () => {
      const value = await send<WorkItemResponse & { stopped: boolean }>(`${route}/discuss/stop`, 'POST', {});
      take(value);
      setNotice(value.stopped ? '停下来了，对话和记录都留着。' : '卡片已经退回，但对话没能马上停下。请进会话点一下停止。');
    });
  }
  const openDelete = () => void act(async () => { setWithNote(false); setContents(await send<DiscussionContents>(`${route}/discuss`)); });
  const remove = () => void act(async () => {
    try { await send(`${route}/discuss/delete`, 'POST', { note: withNote, sessions: contents?.sessions ?? 0 }); }
    catch (e) { if (![404, 410].includes((e as { status?: number }).status ?? 0)) throw e; } // the answer to an earlier tap was lost
    setContents(null); onDeleted();
  });
  if (stage === 'none') return null;
  // One filled button per screen: on a finished card that is 验收通过.
  const look = `page-button wide${item.state === 'todo' || (stage === 'open' && item.state === 'in_progress') ? '' : ' quiet'}`, session = discuss?.session;
  const hint = edited && !session ? '开始聊之前请先保存修改。'
    : stage === 'opening' ? '正在开会话，要一两分钟。可以先离开，准备好了手机会提醒。'
    : stage === 'late' ? '还没开好：电脑睡着了、CC Desk 没开，或者正忙着别的。开好后这里会变成「进入会话」。'
    : stage === 'open' ? '结果会写回这张卡。' : '先和你商量做不做、怎么做，你同意了才动手。';
  return <div className="item-discussion">
    {session ? <button type="button" className={look} disabled={disabled} onClick={() => onOpenTarget({ ...session, title: item.title, cwd: '' })}>进入会话</button>
      : stage !== 'opening' && <button type="button" className={look} disabled={busy || disabled || edited} onClick={() => void ask()}>{busy ? '正在送到电脑…' : stage === 'late' ? '再试一次' : '聊聊'}</button>}
    <p role={stage === 'opening' ? 'status' : undefined}>{hint}
      {session && <button type="button" className="text-action" disabled={busy || disabled || edited} onClick={() => { if (window.confirm('重新开一个会话？原来那个不会删。新会话会先看上次聊到哪，卡片上的结论留到有新结论时再换。')) void ask(); }}>会话打不开？重新开一个</button>}</p>
    {discuss?.manage && <div className="item-discussion-end">
      {item.state === 'in_progress' && <button type="button" className="text-action" disabled={busy || disabled || edited} onClick={stop}>不做了</button>}
      {removable(item) && <button type="button" className="text-action danger" disabled={busy || disabled} onClick={openDelete}>删除…</button>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && !contents && <p className="error" role="alert">{error}</p>}
    {contents && createPortal(<BottomSheet title="删除这件事" subtitle={item.title} onClose={close} className="item-delete">
      <p>会删掉：</p>
      <ul><li>这张卡片</li>{contents.sessions > 0 && <li>{contents.sessions > 1 ? `${contents.sessions} 个对话` : '对话'}（找不回来）</li>}{contents.removes.map((line, i) => <li key={i}>{line}</li>)}</ul>
      {contents.keeps.length > 0 && <><p>不会动，要的话得自己处理：</p><ul>{contents.keeps.map((line, i) => <li key={i}>{line}</li>)}</ul></>}
      {contents.note && <label><input type="checkbox" checked={withNote} disabled={busy} onChange={e => setWithNote(e.target.checked)} />连这条分享的笔记也删：{contents.note}</label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" className="page-button danger wide" disabled={busy || disabled} onClick={remove}>{busy ? '正在删除…' : '删除'}</button>
      <button type="button" className="page-button quiet wide" disabled={busy} onClick={close}>先不删</button>
    </BottomSheet>, document.body)}
  </div>;
}
