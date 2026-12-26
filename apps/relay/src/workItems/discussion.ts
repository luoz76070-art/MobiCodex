import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 「聊聊」: the phone asks this computer to talk a card over before anything is done. The gateway only leaves a request
 * file in `discussDir`; a local program picks it up, opens a session and adds `session:<agent>/<session>` to the card's
 * `codeRefs`, which is how the phone finds the session. Asking again drops the old reference first.
 */
export type DiscussionSession = { agentId: string; sessionId: string };

const reference = /^session:([a-z][a-z0-9-]{0,31})\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
export function discussionSession(codeRefs: string[]): DiscussionSession | null {
  const found = codeRefs.map(value => reference.exec(value)).filter(Boolean).at(-1);
  return found ? { agentId: found[1], sessionId: found[2] } : null;
}
export function withoutDiscussion(codeRefs: string[]) { return codeRefs.filter(value => !reference.test(value)); }

/** One file per card, so asking twice before the local program looks is still one request. */
export async function requestDiscussion(dir: string, uid: string, at = new Date()) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = path.join(dir, `.${uid}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, uid, createdAt: at.toISOString() })}\n`, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, path.join(dir, `${uid}.json`));
  } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
}
