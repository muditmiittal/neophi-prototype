import type { Memory } from './types';

export type SaveDurability = 'saved' | 'waiting' | 'needs_help';

export const DURABILITY_LABEL: Record<SaveDurability, string> = {
  saved: 'Saved on this device',
  waiting: 'Waiting',
  needs_help: 'Needs your help',
};

export interface SaveStatusInfo {
  state: SaveDurability;
  reason?: string;
}

export const WAL_KEY = 'neophi.wal.v1';

interface WalPayload {
  version: 1;
  savedAt: string;
  memories: Memory[];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Synchronously mirrors pending unsaved saves so closing the tab mid-write never loses words or links. */
export function writeWal(storage: StorageLike | undefined, pendingMemories: Memory[]): void {
  if (!storage) return;
  if (!pendingMemories.length) {
    try { storage.removeItem(WAL_KEY); } catch { /* ignore */ }
    return;
  }
  const payload: WalPayload = { version: 1, savedAt: new Date().toISOString(), memories: pendingMemories };
  try {
    storage.setItem(WAL_KEY, JSON.stringify(payload));
  } catch {
    // If large key-frame thumbnails exceed localStorage quota, keep links and notes in the journal.
    try {
      const compact: WalPayload = {
        ...payload,
        memories: pendingMemories.map((m) => (m.thumb ? { ...m, thumb: undefined } : m)),
      };
      storage.setItem(WAL_KEY, JSON.stringify(compact));
    } catch {
      /* In-memory state stays intact and UI marks saves as Needs your help. */
    }
  }
}

export function readWal(storage: StorageLike | undefined): Memory[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(WAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<WalPayload>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.memories)) return [];
    return parsed.memories.filter(
      (m): m is Memory => Boolean(m && typeof m === 'object' && typeof m.id === 'string' && typeof m.createdAt === 'string' && typeof m.title === 'string' && m.source && typeof m.source === 'object'),
    );
  } catch {
    return [];
  }
}

export function clearWal(storage: StorageLike | undefined): void {
  if (!storage) return;
  try { storage.removeItem(WAL_KEY); } catch { /* ignore */ }
}

export function explainStorageError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const msg = error instanceof Error ? error.message : '';
  if (name === 'QuotaExceededError' || /quota|full|space/i.test(msg)) {
    return 'Device storage is full. Free space or export a backup, then try again.';
  }
  return 'Could not save to this device yet. Keep this tab open, export a backup, or try again.';
}

/** Merge any write-ahead journal saves back into the committed library without overwriting newer copies. */
export function recoverWalMemories(existing: Memory[], walMemories: Memory[]): { memories: Memory[]; recovered: number } {
  if (!walMemories.length) return { memories: existing, recovered: 0 };
  const byId = new Map(existing.map((m, i) => [m.id, i]));
  const out = [...existing];
  let recovered = 0;
  for (const candidate of walMemories) {
    const idx = byId.get(candidate.id);
    if (idx === undefined) {
      byId.set(candidate.id, out.length);
      out.unshift(candidate);
      recovered++;
      continue;
    }
    const current = out[idx];
    const currentAt = Date.parse(current.updatedAt ?? current.createdAt);
    const walAt = Date.parse(candidate.updatedAt ?? candidate.createdAt);
    if (Number.isFinite(walAt) && (!Number.isFinite(currentAt) || walAt > currentAt)) {
      const seen = new Set([current.note, ...current.extraNotes.map((n) => n.text)]);
      const extras = [...current.extraNotes];
      for (const note of [...(candidate.note ? [{ text: candidate.note, at: candidate.createdAt }] : []), ...candidate.extraNotes]) {
        if (note.text && !seen.has(note.text)) {
          seen.add(note.text);
          extras.push(note);
        }
      }
      out[idx] = { ...candidate, note: current.note ?? candidate.note, extraNotes: extras };
      recovered++;
    }
  }
  return { memories: out, recovered };
}
