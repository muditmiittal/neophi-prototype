import { urlIdentity } from '../lib/urls';
import type { AppState, LedgerEntry, Memory } from './types';

function mergeStrings(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
  if (!a?.length && !b?.length) return a ?? b;
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

function mergeLedger(a: LedgerEntry[], b: LedgerEntry[]): LedgerEntry[] {
  const seen = new Set<string>();
  const out: LedgerEntry[] = [];
  for (const item of [...a, ...b]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function mergeNotes(
  base: Memory | undefined,
  mine: Memory,
  theirs: Memory,
): { note: string | null; extraNotes: Memory['extraNotes'] } {
  // Keep the preferred primary note (prefer whichever side changed from base, otherwise mine).
  const baseNote = base?.note ?? null;
  const primary = mine.note !== baseNote ? (mine.note ?? theirs.note) : (theirs.note ?? mine.note);
  const seen = new Set<string>();
  if (primary !== null) seen.add(primary);
  const extras: Memory['extraNotes'] = [];
  const candidates = [
    ...(mine.note && mine.note !== primary ? [{ text: mine.note, at: mine.updatedAt ?? mine.createdAt }] : []),
    ...mine.extraNotes,
    ...(theirs.note && theirs.note !== primary ? [{ text: theirs.note, at: theirs.updatedAt ?? theirs.createdAt }] : []),
    ...theirs.extraNotes,
  ];
  for (const item of candidates) {
    if (!item.text || seen.has(item.text)) continue;
    seen.add(item.text);
    extras.push(item);
  }
  return { note: primary, extraNotes: extras };
}

function memoryChanged(base: Memory, current: Memory): boolean {
  if (base === current) return false;
  return JSON.stringify(base) !== JSON.stringify(current);
}

function mergeTwoMemories(base: Memory | undefined, mine: Memory, theirs: Memory): Memory {
  if (mine === theirs) return mine;
  const mineTouched = !base || memoryChanged(base, mine);
  const theirsTouched = !base || memoryChanged(base, theirs);
  if (!mineTouched) return theirs;
  if (!theirsTouched) return mine;

  const { note, extraNotes } = mergeNotes(base, mine, theirs);
  // If either side made the save private, keep it private so private words are never exposed to AI.
  const isPrivate = mine.private || theirs.private;
  const winner = (mine.updatedAt ?? mine.createdAt) >= (theirs.updatedAt ?? theirs.createdAt) ? mine : theirs;
  const other = winner === mine ? theirs : mine;
  return {
    ...other,
    ...winner,
    note,
    extraNotes,
    private: isPrivate,
    analysis: isPrivate ? null : winner.analysis ?? other.analysis,
    description: isPrivate ? undefined : winner.description ?? other.description,
    imageUrl: isPrivate ? undefined : winner.imageUrl ?? other.imageUrl,
    previewCheckedAt: isPrivate ? undefined : winner.previewCheckedAt ?? other.previewCheckedAt,
    tags: mergeStrings(mine.tags, theirs.tags) ?? [],
    projectIds: mergeStrings(mine.projectIds, theirs.projectIds) ?? [],
    shareIds: mergeStrings(mine.shareIds, theirs.shareIds),
    dmNoteIds: mergeStrings(mine.dmNoteIds, theirs.dmNoteIds),
    ledger: mergeLedger(theirs.ledger, mine.ledger),
  };
}

function mergeById<T extends { id: string }>(base: T[], mine: T[], theirs: T[]): T[] {
  const baseIds = new Set(base.map((x) => x.id));
  const mineById = new Map(mine.map((x) => [x.id, x]));
  const theirsById = new Map(theirs.map((x) => [x.id, x]));
  const out: T[] = [];
  const added = new Set<string>();
  for (const item of mine) {
    if (theirsById.has(item.id) || !baseIds.has(item.id)) {
      out.push(item);
      added.add(item.id);
    }
  }
  for (const item of theirs) {
    if (added.has(item.id)) continue;
    if (!baseIds.has(item.id) || !mineById.has(item.id)) {
      out.push(item);
      added.add(item.id);
    }
  }
  return out;
}

/**
 * Pure three-way merge used when two browser tabs commit against the same IndexedDB revision.
 * Keeps every new save from both sides, merges notes additively, and keeps a save if one side
 * edited it while the other deleted it.
 */
export function mergeConcurrentStates(base: AppState, mine: AppState, theirs: AppState): AppState {
  const baseMap = new Map(base.memories.map((m) => [m.id, m]));
  const theirsMap = new Map(theirs.memories.map((m) => [m.id, m]));

  const merged: Memory[] = [];
  const seenIds = new Set<string>();
  const linkIndex = new Map<string, number>();

  const pushMemory = (m: Memory) => {
    if (seenIds.has(m.id)) return;
    const link = m.source.url && !m.sample ? urlIdentity(m.source.url) : undefined;
    if (link && linkIndex.has(link)) {
      const idx = linkIndex.get(link)!;
      merged[idx] = mergeTwoMemories(undefined, merged[idx], m);
      seenIds.add(m.id);
      return;
    }
    if (link) linkIndex.set(link, merged.length);
    seenIds.add(m.id);
    merged.push(m);
  };

  for (const m of mine.memories) {
    const t = theirsMap.get(m.id);
    const b = baseMap.get(m.id);
    if (t) pushMemory(mergeTwoMemories(b, m, t));
    else if (!b) pushMemory(m); // Added in mine
    else if (memoryChanged(b, m)) pushMemory(m); // Edited in mine, deleted in theirs -> keep mine
    // else: unchanged in mine and deleted in theirs -> honour delete
  }

  for (const t of theirs.memories) {
    if (seenIds.has(t.id)) continue;
    const b = baseMap.get(t.id);
    if (!b) pushMemory(t); // Added in theirs
    else if (memoryChanged(b, t)) pushMemory(t); // Edited in theirs, deleted in mine -> keep theirs
    // else: unchanged in theirs and deleted in mine -> honour delete
  }

  const mineSettingsChanged = JSON.stringify(base.settings) !== JSON.stringify(mine.settings);
  return {
    version: 2,
    onboarded: mine.onboarded || theirs.onboarded,
    memories: merged,
    categories: mergeById(base.categories, mine.categories, theirs.categories),
    projects: mergeById(base.projects, mine.projects, theirs.projects),
    rules: mergeById(base.rules, mine.rules, theirs.rules),
    settings: mineSettingsChanged ? mine.settings : theirs.settings,
    waitlist: [...new Set([...theirs.waitlist, ...mine.waitlist])],
  };
}
