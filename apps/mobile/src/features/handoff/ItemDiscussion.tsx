import { useEffect, useState } from 'react';
import type { WorkItem, WorkItemResponse } from '../../../../../shared/workItem';
import type { SessionTarget } from '../../app/sessionTargets';
import { discussionStage, type HandoffSend } from './model';

type Props = { item: WorkItem; send: HandoffSend; disabled: boolean; edited: boolean; onItem: (item: WorkItem) => void; onOpenTarget: (target: SessionTarget) => void };
/** 「聊聊」: talk a card over in a new session before anything is done. Shown only for computers that can open one. */
export function ItemDiscussion({ item, send, disabled, edited, onItem, onOpenTarget }: Props) {
  const [discuss, setDiscuss] = useState<WorkItemResponse['discuss']>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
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
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
