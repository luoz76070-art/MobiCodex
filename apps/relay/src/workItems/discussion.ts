import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * 「聊聊」: the phone asks this computer to talk a card over before anything is done. The gateway only leaves a request
 * file in `discussDir`; a local program picks it up, opens a session and adds `session:<agent>/<session>` to the card's
 * `codeRefs`, which is how the phone finds the session. Asking again drops the old reference first.
 * 「不做了」 and 「删除」 leave the same kind of file with an `action`. What a discussion has made is known only to that
 * program, which keeps `about/<card>.json` in the same folder up to date.
 */
export type DiscussionSession = { agentId: string; sessionId: string };

const reference = /^session:([a-z][a-z0-9-]{0,31})\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
export function discussionSession(codeRefs: string[]): DiscussionSession | null {
  const found = codeRefs.map(value => reference.exec(value)).filter(Boolean).at(-1);
  return found ? { agentId: found[1], sessionId: found[2] } : null;
}
export function withoutDiscussion(codeRefs: string[]) { return codeRefs.filter(value => !reference.test(value)); }

const line = z.string().trim().min(1).max(300);
const aboutSchema = z.object({
  schemaVersion: z.literal(1),
  /** The sessions it was talked over in, and the folders they work in: a session may exist before it has reported. */
  sessions: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)).max(50).default([]),
  folders: z.array(z.string().max(4096).refine(path.isAbsolute)).max(50).default([]),
  /** What deleting takes away, what it leaves, and the note of the share, which goes only if asked. */
  removes: z.array(line).max(50).default([]), keeps: z.array(line).max(50).default([]), note: line.nullable().default(null),
});
export type DiscussionAbout = z.infer<typeof aboutSchema>;
/** Empty when there is nothing on record yet; unreadable is an error, since deleting would then leave things behind unsaid. */
export async function discussionAbout(dir: string, uid: string): Promise<DiscussionAbout> {
  let raw: string;
  try { raw = await fs.readFile(path.join(dir, 'about', `${uid}.json`), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return aboutSchema.parse({ schemaVersion: 1 }); throw error; }
  return aboutSchema.parse(JSON.parse(raw));
}
export function parseDiscussionSession(value: string): DiscussionSession { const [agentId, sessionId] = value.split('/'); return { agentId: agentId!, sessionId: sessionId! }; }

/** One file per card, so asking twice before the local program looks is still one request, and the last word counts. */
export async function requestDiscussion(dir: string, uid: string, more: { action?: 'stop' | 'delete'; note?: boolean } = {}, at = new Date()) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = path.join(dir, `.${uid}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, uid, createdAt: at.toISOString(), ...more })}\n`, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, path.join(dir, `${uid}.json`));
  } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
}
