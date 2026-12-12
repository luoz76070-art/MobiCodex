import { validateFeedbackInput, type FeedbackInput, type FeedbackItem } from './model';
/** Set when the computer refused the entry (400/413/422); such an entry waits for the user instead of being re-sent. */
export type FeedbackRejection = { status: number; code?: string; at: string };
/** `screenshot` only appears on entries queued by builds before 0.4.4. */
export type QueuedFeedback = { scope: string; input: FeedbackInput & { screenshot?: unknown }; createdAt: string; rejected?: FeedbackRejection };
export type FeedbackQueueStorage = {
  list(scope: string): Promise<QueuedFeedback[]>;
  add(record: QueuedFeedback): Promise<void>;
  /** Replaces the record with the same scope and clientId (records or clears a rejection). */
  put(record: QueuedFeedback): Promise<void>;
  remove(scope: string, clientId: string): Promise<void>;
};
export const feedbackQueueLimits = { count: 20, bytes: 30 * 1024 * 1024 };
export function assertFeedbackQueueCapacity(entries: QueuedFeedback[], record: QueuedFeedback) {
  if (entries.some(entry => entry.input.clientId === record.input.clientId)) return;
  if (entries.length >= feedbackQueueLimits.count || entries.reduce((size, entry) => size + JSON.stringify(entry.input).length, JSON.stringify(record.input).length) > feedbackQueueLimits.bytes) throw new Error('待发反馈已满，请先连接电脑补发。');
}
/** IndexedDB keeps unsent feedback across restarts (older builds also queued screenshots of up to 5MiB). Never stores credentials. */
export function feedbackQueueStorage(): FeedbackQueueStorage {
  let opened: Promise<IDBDatabase> | undefined;
  const db = () => opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('mobicodex-feedback-v1', 1);
    request.onupgradeneeded = () => { const store = request.result.createObjectStore('queue', { keyPath: ['scope', 'input.clientId'] }); store.createIndex('scope', 'scope'); };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opened = undefined; }; resolve(request.result); };
    request.onerror = () => { opened = undefined; reject(new Error('反馈存储不可用，内容尚未保存，请保持面板打开。')); };
  });
  async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, set: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction('queue', mode); let value: T, failure: Error | undefined;
      tx.oncomplete = () => resolve(value);
      tx.onerror = tx.onabort = () => reject(failure ?? new Error('反馈保存失败，内容仍在面板中，请释放空间后重试。'));
      run(tx.objectStore('queue'), next => { value = next; }, error => { failure = error; tx.abort(); });
    });
  }
  return {
    list: scope => transaction<QueuedFeedback[]>('readonly', (store, set) => { const request = store.index('scope').getAll(scope); request.onsuccess = () => set(request.result); }),
    add: record => transaction<void>('readwrite', (store, _set, fail) => {
      validateFeedbackInput(record.input);
      const request = store.index('scope').getAll(record.scope);
      request.onsuccess = () => {
        const entries = request.result as QueuedFeedback[];
        try { assertFeedbackQueueCapacity(entries, record); } catch (error) { fail(error as Error); return; }
        if (!entries.some(entry => entry.input.clientId === record.input.clientId)) store.add(record);
      };
    }),
    put: record => transaction<void>('readwrite', store => { store.put(record); }),
    remove: (scope, id) => transaction<void>('readwrite', store => { store.delete([scope, id]); }),
  };
}
/** Per-scope single flight. A retry always carries the persisted UUID; an uncertain response never deletes it. */
export function createFeedbackSender(options: { scope: string; storage: FeedbackQueueStorage; post: (input: FeedbackInput) => Promise<FeedbackItem>; active: () => boolean; changed: () => void }) {
  let pending: Promise<void> | null = null, again = false;
  function flush(): Promise<void> {
    again = true;
    if (pending) return pending;
    pending = (async () => {
      do {
        again = false;
        const entries = await options.storage.list(options.scope);
        let rejected: unknown;
        for (const entry of entries) {
          // Refused once, refused again: an old screenshot can weigh megabytes, so it waits for the user.
          if (entry.rejected) continue;
          if (!options.active()) return;
          let receipt: FeedbackItem;
          try { receipt = await options.post(entry.input); }
          catch (error) {
            // Keep an invalid item for review, but do not let it block other independent feedback.
            const status = (error as { status?: number }).status ?? 0;
            if ([400, 413, 422].includes(status)) {
              if (!options.active()) return;
              const code = (error as { code?: unknown }).code;
              await options.storage.put({ ...entry, rejected: { status, ...(typeof code === 'string' ? { code } : {}), at: new Date().toISOString() } });
              options.changed(); rejected = error; continue;
            }
            throw error;
          }
          if (receipt.clientId !== entry.input.clientId || !receipt.id || !receipt.status) throw new Error('反馈回执不匹配，已保留待发记录。');
          // A response from an old connection must not mutate the new scope's UI/queue.
          if (!options.active()) return;
          await options.storage.remove(options.scope, entry.input.clientId); options.changed();
        }
        if (rejected) throw rejected;
      } while (again && options.active());
    })().finally(() => { pending = null; });
    return pending;
  }
  return { flush };
}

/** What the computer refused, in the user's words. */
export function feedbackRejectionText(entry: QueuedFeedback) {
  const code = entry.rejected?.code;
  if (code === 'feedback_invalid_image') return '附带的截图电脑不接受';
  if (code === 'feedback_image_too_large' || entry.rejected?.status === 413) return '附带的截图太大';
  if (code === 'feedback_unknown_target') return '电脑上已经没有所选的仓库';
  return '内容格式电脑不接受';
}
export function feedbackRequeueLabel(entry: QueuedFeedback) {
  if (entry.rejected?.code === 'feedback_unknown_target') return '改为只存到电脑后重发';
  return entry.input.screenshot !== undefined ? '去掉截图后重发' : '重发';
}
/** Queues a refused entry again without what the computer refused: an old screenshot, or a repo it no longer offers. */
export async function requeueRejectedFeedback(storage: FeedbackQueueStorage, scope: string, clientId: string) {
  const entry = (await storage.list(scope)).find(item => item.input.clientId === clientId);
  if (!entry?.rejected) return false;
  const { screenshot: _screenshot, ...input } = entry.input;
  const kept: FeedbackInput = { ...input };
  if (entry.rejected.code === 'feedback_unknown_target') delete kept.target;
  await storage.put({ scope: entry.scope, input: kept, createdAt: entry.createdAt });
  return true;
}
