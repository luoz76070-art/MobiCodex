import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { bytes, limits as workItemLimits } from '../workItems/schema.js';

/** Share inbox: the phone saves shared text as one JSON file for local tools on this computer to pick up. */
export const inboxLimits = { text: 64 * 1024, subject: 1024, request: 4 * 1024, pending: 500, body: 80 * 1024 } as const;

export const inboxRequestSchema = z.object({
  text: bytes(inboxLimits.text).refine(value => value.trim().length > 0, 'inbox_text_required'),
  subject: bytes(inboxLimits.subject).nullable().optional(),
  request: bytes(inboxLimits.request).nullable().optional(),
}).strict();
export type InboxRequest = z.infer<typeof inboxRequestSchema>;

export type InboxEntry = {
  schemaVersion: 1; id: string; createdAt: string; computerName: string;
  text: string; subject: string | null; request: string | null; workItemUid: string | null;
};

export function inboxError(code: string, statusCode: number): Error & { statusCode: number } {
  return Object.assign(new Error(code), { statusCode });
}

/** `inboxDir` may be absolute or start with `~/`; anything else is a configuration error. */
export function isInboxDir(value: string) {
  return value === '~' || value.startsWith('~/') || path.isAbsolute(value);
}

export function resolveInboxDir(configured: string | undefined, fallback: string) {
  if (!configured) return fallback;
  if (!isInboxDir(configured)) throw new Error('INBOX_DIR_INVALID');
  return configured === '~' ? os.homedir() : configured.startsWith('~/') ? path.join(os.homedir(), configured.slice(2)) : configured;
}

/** `<UTC YYYYMMDDTHHMMSSZ>-<first 8 characters of the id>.json`; sorts by arrival time. */
export function inboxFileName(id: string, at: Date) {
  return `${at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}-${id.slice(0, 8)}.json`;
}

function fitBytes(value: string, max: number) {
  if (Buffer.byteLength(value) <= max) return value;
  let used = 0, out = '';
  for (const char of value) {
    const size = Buffer.byteLength(char);
    if (used + size > max) break;
    used += size; out += char;
  }
  return out;
}

export function inboxCard(request: string, text: string, id: string) {
  const title = [...request.split('\n')[0].trim()].slice(0, 200).join('');
  const head = `${request}\n\n---\n分享内容：\n`, tail = `\n\n收件箱编号：${id}`, cut = '\n…（已截断，完整内容见收件箱文件）';
  const room = workItemLimits.detail - Buffer.byteLength(head) - Buffer.byteLength(tail);
  const body = Buffer.byteLength(text) <= room ? text : fitBytes(text, room - Buffer.byteLength(cut)) + cut;
  return { title, detail: head + body + tail };
}

/**
 * Writes `.<name>.tmp`, creates the work item card when a request is attached, then renames the file into place,
 * so readers never see a half-written entry and a failed card leaves no file behind.
 */
export async function saveToInbox(dir: string, input: InboxRequest, deps: {
  computerName: () => Promise<string>;
  createCard: (uid: string, card: { title: string; detail: string }) => Promise<void>;
  now?: () => Date;
}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const pending = (await fs.readdir(dir)).filter(name => name.endsWith('.json') && !name.startsWith('.')).length;
  if (pending >= inboxLimits.pending) throw inboxError('inbox_full', 409);
  const at = deps.now?.() ?? new Date(), id = randomUUID();
  const text = input.text.trim(), subject = input.subject?.trim() || null, request = input.request?.trim() || null;
  const workItemUid = request ? randomUUID() : null;
  const entry: InboxEntry = { schemaVersion: 1, id, createdAt: at.toISOString(), computerName: await deps.computerName(), text, subject, request, workItemUid };
  const fileName = inboxFileName(id, at), temporary = path.join(dir, `.${fileName}.tmp`);
  await fs.writeFile(temporary, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    if (request && workItemUid) await deps.createCard(workItemUid, inboxCard(request, text, id));
    await fs.rename(temporary, path.join(dir, fileName));
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return { id, fileName, workItemUid };
}
