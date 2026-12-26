import type { CaptureAsset, CaptureSession } from './capture.js';
import type { LastTurn } from './lastTurn.js';
import type { HandoffRecord } from './handoff.js';

export type WorkItemState = 'todo' | 'in_progress' | 'to_verify' | 'done' | 'returned';
export type WorkItemKind = 'issue' | 'idea' | 'note' | 'task';
export type WorkItemChannel = 'codex-desktop' | 'codex-relay' | 'agent';
export type WorkItemAsset = CaptureAsset | {
  id: string; relativePath: string; fileName: string; mimeType?: string; size: number;
  /** Existing uploads are references, never owned/deleted by an item. */
  managed: false;
};
export type WorkItemAttempt = {
  attemptId: string; channel: WorkItemChannel | null; agentId: string | null;
  sessionId: string | null; cwd: string | null; clientMessageId: string | null; turnId: string | null;
  delivery: 'none' | 'unknown' | 'queued' | 'delivered'; message: string | null; lastTurn: LastTurn | null;
};
export type WorkItem = {
  schemaVersion: 1; uid: string; revision: number; kind: WorkItemKind; title: string; detail: string;
  state: WorkItemState; createdAt: string; updatedAt: string; createdByDeviceId: string;
  source: { kind: 'manual' | 'legacy-handoff' | 'capture'; legacyId?: string; importFingerprint?: string; captureSessionId?: string };
  capture?: CaptureSession;
  handoffs?: HandoffRecord[];
  /** Read-only projection of the store's durable deletion barrier. */
  everDispatched?: boolean;
  assets: WorkItemAsset[]; codeRefs: string[]; currentAttempt: WorkItemAttempt;
  lastTransition: { from: WorkItemState; to: WorkItemState; actor: 'user' | 'system' | 'agent'; at: string; reason: string | null } | null;
};
export type WorkItemSummary = Pick<WorkItem, 'uid' | 'revision' | 'kind' | 'title' | 'state' | 'createdAt' | 'updatedAt'>;
export type WorkItemResponse = {
  item: WorkItem; storeId: string; storeRevision: number;
  /** Only from a computer that can open discussion sessions (`discussDir`): the session this card is talked over in, if any. */
  discuss?: { session: { agentId: string; sessionId: string } | null; /** It can also be called off and deleted from the phone. */ manage?: true };
};
/** What deleting a card that was talked over takes along (`removes`), leaves (`keeps`) and takes only if asked (`note`). */
export type DiscussionContents = { sessions: number; removes: string[]; keeps: string[]; note: string | null };
export type WorkItemChange = { uid: string; revision: number; storeRevision: number; deleted?: true };
