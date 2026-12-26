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

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;

/**
 * Synchronously mirrors pending unsaved saves so closing the tab mid-write never loses words or links.
 * Each tab writes under its own key, so one tab finishing its work cannot clear what another still owes.
 * Returns true only when everything pending was written in full.
 */
export function writeWal(storage: StorageLike | undefined, pendingMemories: Memory[], key = WAL_KEY): boolean {
  if (!storage) return false;
  if (!pendingMemories.length) {
    try { storage.removeItem(key); } catch { return false; }
    return true;
  }
  const payload: WalPayload = { version: 1, savedAt: new Date().toISOString(), memories: pendingMemories };
  try {
    storage.setItem(key, JSON.stringify(payload));
    return true;
  } catch {
    // If large key-frame thumbnails exceed localStorage quota, keep links and notes in the journal.
    try {
      const compact: WalPayload = {
        ...payload,
        memories: pendingMemories.map((m) => (m.thumb ? { ...m, thumb: undefined } : m)),
      };
      storage.setItem(key, JSON.stringify(compact));
    } catch {
      /* In-memory state stays intact and UI marks saves as Needs your help. */
    }
    return false;
  }
}

export interface Journal {
  key: string;
  raw: string;
  memories: Memory[];
}

/** Every journal on this device: this tab's, and any left by a tab that closed before it finished saving. */
export function readJournals(storage: StorageLike | undefined): Journal[] {
  if (!storage) return [];
  const keys = new Set([WAL_KEY]);
  const out: Journal[] = [];
  try {
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const key = storage.key?.(i);
      if (key?.startsWith(`${WAL_KEY}.`)) keys.add(key);
    }
  } catch { /* Fall back to the plain key. */ }
  for (const key of keys) {
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<WalPayload>;
      if (parsed?.version !== 1 || !Array.isArray(parsed.memories)) continue;
      out.push({
        key,
        raw,
        memories: parsed.memories.filter(
          (m): m is Memory => Boolean(m && typeof m === 'object' && typeof m.id === 'string' && typeof m.createdAt === 'string' && typeof m.title === 'string' && m.source && typeof m.source === 'object' && Array.isArray(m.extraNotes) && Array.isArray(m.ledger)),
        ),
      });
    } catch { /* One unreadable journal must not hide the others. */ }
  }
  return out;
}

export const readWal = (storage: StorageLike | undefined): Memory[] => readJournals(storage).flatMap((journal) => journal.memories);

/** Removes only expired frames and deleted records from every readable journal; retains other pending saves. */
export function scrubJournals(storage: StorageLike | undefined, clean: (memory: Memory) => Memory | undefined): void {
  for (const { key, raw, memories } of readJournals(storage)) {
    const remaining = memories.flatMap(memory => clean(memory) ?? []);
    if (remaining.length === memories.length && remaining.every((memory, index) => memory === memories[index])) continue;
    try {
      if (storage?.getItem(key) !== raw) continue;
      if (remaining.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ ...JSON.parse(raw), memories: remaining }));
    } catch { /* The same cleanup is attempted on foreground and before recovery. */ }
  }
}

/** Removes journals that were taken over, unless their own tab has written to them since. */
export function clearJournals(storage: StorageLike | undefined, journals: Journal[]): void {
  for (const { key, raw } of journals) {
    try { if (storage?.getItem(key) === raw) storage.removeItem(key); } catch { /* ignore */ }
  }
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
  // Kept apart until the end: adding to `out` here would shift every index in `byId`.
  const added = new Map<string, Memory>();
  let recovered = 0;
  for (const candidate of walMemories) {
    const idx = byId.get(candidate.id);
    const current = idx === undefined ? added.get(candidate.id) : out[idx];
    if (!current) {
      added.set(candidate.id, candidate);
      recovered++;
      continue;
    }
    const currentAt = Date.parse(current.updatedAt ?? current.createdAt);
    const walAt = Date.parse(candidate.updatedAt ?? candidate.createdAt);
    if (!Number.isFinite(walAt) || (Number.isFinite(currentAt) && walAt <= currentAt)) continue;
    const seen = new Set([current.note, ...current.extraNotes.map((n) => n.text)]);
    const extras = [...current.extraNotes];
    for (const note of [...(candidate.note ? [{ text: candidate.note, at: candidate.createdAt }] : []), ...candidate.extraNotes]) {
      if (note.text && !seen.has(note.text)) {
        seen.add(note.text);
        extras.push(note);
      }
    }
    const merged = { ...candidate, note: current.note ?? candidate.note, extraNotes: extras };
    if (idx === undefined) added.set(candidate.id, merged);
    else {
      out[idx] = merged;
      recovered++;
    }
  }
  return { memories: [...added.values(), ...out], recovered };
}
