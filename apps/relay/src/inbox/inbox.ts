import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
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

/**
 * `GET /api/inbox`: recent entries and how far local tools got with them, so the phone can show where a share went.
 * State comes from where the file is now — still in the inbox (`pending`), or in a subfolder a local tool moved it to
 * (`forwarded/`, `done/` or `processed/`, `failed/` with the reason in `<name>.error.txt`; any other folder is `moved`).
 * A local tool may also report progress in `.status/<file name>` as `{ "state": ..., "detail": ... }`; it counts only
 * while it is newer than the entry's last move, so a stale report never hides a retry.
 */
export const inboxStates = ['pending', 'forwarded', 'processing', 'done', 'failed', 'moved'] as const;
export type InboxState = typeof inboxStates[number];
export type InboxListItem = {
  file: string; createdAt: string; preview: string; request: string | null; workItemUid: string | null;
  state: InboxState; folder: string | null; detail: string | null; updatedAt: string;
};
export const inboxListLimits = { default: 20, max: 50, preview: 120, request: 80, detail: 300, report: 4 * 1024 } as const;

const ENTRY_FILE = /^\d{8}T\d{6}Z-[0-9a-f]{8}\.json$/;
const FOLDER_STATES: Record<string, InboxState> = { forwarded: 'forwarded', done: 'done', processed: 'done', failed: 'failed' };
const reportSchema = z.object({ state: z.enum(['pending', 'forwarded', 'processing', 'done', 'failed']), detail: z.string().nullable().optional() });

function oneLine(value: unknown, max: number) {
  if (typeof value !== 'string') return '';
  const chars = [...value.replace(/\s+/g, ' ').trim()].filter(char => char >= ' ' && char !== '\u007f');
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

async function readSmall(file: string, max: number) {
  // Reports and reasons are written by local tools; never follow a symlink out of the inbox.
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const buffer = Buffer.alloc(Math.min(info.size, max));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return { text: buffer.subarray(0, bytesRead).toString('utf8'), whole: info.size <= max, ctimeMs: info.ctimeMs, mtimeMs: info.mtimeMs };
  } finally { await handle.close(); }
}

async function entryFiles(dir: string) {
  const found = new Map<string, string | null>();
  const top = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const item of top) if (item.isFile() && ENTRY_FILE.test(item.name)) found.set(item.name, null);
  for (const item of top) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue;
    for (const inner of await fs.readdir(path.join(dir, item.name), { withFileTypes: true }).catch(() => [])) {
      if (inner.isFile() && ENTRY_FILE.test(inner.name) && !found.has(inner.name)) found.set(inner.name, item.name);
    }
  }
  return found;
}

export async function listInbox(dir: string, limit: number = inboxListLimits.default): Promise<InboxListItem[]> {
  const found = await entryFiles(dir);
  const names = [...found.keys()].sort().reverse().slice(0, Math.max(1, Math.min(limit, inboxListLimits.max)));
  const items = await Promise.all(names.map(async (name): Promise<InboxListItem | null> => {
    const folder = found.get(name) ?? null, stem = name.slice(0, -'.json'.length);
    const raw = await readSmall(path.join(dir, folder ?? '', name), inboxLimits.body * 2);
    if (!raw) return null;
    let entry: Partial<InboxEntry> = {};
    try { if (raw.whole) entry = JSON.parse(raw.text) as Partial<InboxEntry>; } catch { /* unreadable entries still show their state */ }
    let state: InboxState = folder ? FOLDER_STATES[folder] ?? 'moved' : 'pending', detail: string | null = null, updated = raw.ctimeMs;
    if (state === 'failed' && folder) {
      for (const reason of [`${stem}.error.txt`, `${name}.error.txt`]) {
        const text = await readSmall(path.join(dir, folder, reason), 2048);
        if (text) { detail = oneLine(text.text.split('\n').find(line => line.trim()) ?? '', inboxListLimits.detail) || null; break; }
      }
    }
    const report = await readSmall(path.join(dir, '.status', name), inboxListLimits.report);
    if (report?.whole && report.mtimeMs >= raw.ctimeMs) {
      try {
        const parsed = reportSchema.parse(JSON.parse(report.text));
        state = parsed.state; detail = oneLine(parsed.detail ?? '', inboxListLimits.detail) || null; updated = report.mtimeMs;
      } catch { /* ignore malformed reports */ }
    }
    const createdAt = typeof entry.createdAt === 'string' && !Number.isNaN(Date.parse(entry.createdAt)) ? new Date(entry.createdAt).toISOString()
      : `${stem.slice(0, 4)}-${stem.slice(4, 6)}-${stem.slice(6, 8)}T${stem.slice(9, 11)}:${stem.slice(11, 13)}:${stem.slice(13, 15)}.000Z`;
    return {
      file: name, createdAt, preview: oneLine(entry.text, inboxListLimits.preview), request: oneLine(entry.request, inboxListLimits.request) || null,
      workItemUid: typeof entry.workItemUid === 'string' ? entry.workItemUid : null, state, folder, detail, updatedAt: new Date(updated).toISOString(),
    };
  }));
  return items.filter((item): item is InboxListItem => item !== null);
}
