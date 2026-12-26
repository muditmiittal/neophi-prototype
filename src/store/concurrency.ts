import { hasTypedTitle } from '../lib/customTitle';
import { urlIdentity } from '../lib/urls';
import type { AppState, LedgerEntry, Memory } from './types';

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Keeps what either side added and drops what either side removed. */
function mergeStrings(base: string[] = [], mine: string[] = [], theirs: string[] = []): string[] {
  return [...new Set([...mine, ...theirs])].filter((x) => (mine.includes(x) && theirs.includes(x)) || !base.includes(x));
}

function mergeLedger(a: LedgerEntry[], b: LedgerEntry[]): LedgerEntry[] {
  const out = new Map<string, LedgerEntry>();
  for (const item of [...a, ...b]) {
    const seen = out.get(item.id);
    if (!seen) out.set(item.id, item);
    else if (item.undone && !seen.undone) out.set(item.id, { ...seen, undone: true });
  }
  return [...out.values()];
}

/** Three-way merge of a list: a change or a delete made on one side only is kept; an edit beats a delete. */
function mergeById<T extends { id: string }>(base: T[], mine: T[], theirs: T[]): T[] {
  const baseById = new Map(base.map((x) => [x.id, x]));
  const theirsById = new Map(theirs.map((x) => [x.id, x]));
  const mineIds = new Set(mine.map((x) => x.id));
  const out: T[] = [];
  for (const item of mine) {
    const other = theirsById.get(item.id);
    const before = baseById.get(item.id);
    if (other) out.push(before && same(before, item) ? other : item);
    else if (!before || !same(before, item)) out.push(item);
  }
  for (const item of theirs) {
    if (mineIds.has(item.id)) continue;
    const before = baseById.get(item.id);
    if (!before || !same(before, item)) out.push(item);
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

function mergeTwoMemories(base: Memory | undefined, mine: Memory, theirs: Memory): Memory {
  if (mine === theirs) return mine;
  if (base && same(base, mine)) return theirs;
  if (base && same(base, theirs)) return mine;

  const { note, extraNotes } = mergeNotes(base, mine, theirs);
  const winner = (mine.updatedAt ?? mine.createdAt) >= (theirs.updatedAt ?? theirs.createdAt) ? mine : theirs;
  const other = winner === mine ? theirs : mine;
  const merged: Memory = {
    ...other,
    ...winner,
    thumb: winner.thumb ?? other.thumb,
    analysis: winner.analysis ?? other.analysis,
    description: winner.description ?? other.description,
    imageUrl: winner.imageUrl ?? other.imageUrl,
    previewCheckedAt: winner.previewCheckedAt ?? other.previewCheckedAt,
  };
  // The later write only wins a field that both tabs changed.
  if (base) {
    const field = (memory: Memory, key: string) => (memory as unknown as Record<string, unknown>)[key];
    for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const mineKept = same(field(base, key), field(mine, key));
      const theirsKept = same(field(base, key), field(theirs, key));
      if (mineKept !== theirsKept) Object.assign(merged, { [key]: field(mineKept ? theirs : mine, key) });
    }
  }
  // A title the user typed beats one a page preview filled in later.
  if (hasTypedTitle(mine) !== hasTypedTitle(theirs)) merged.title = (hasTypedTitle(mine) ? mine : theirs).title;
  Object.assign(merged, {
    note,
    extraNotes,
    tags: mergeStrings(base?.tags, mine.tags, theirs.tags),
    projectIds: mergeStrings(base?.projectIds, mine.projectIds, theirs.projectIds),
    shareIds: mine.shareIds || theirs.shareIds ? mergeStrings(base?.shareIds, mine.shareIds, theirs.shareIds) : undefined,
    dmNoteIds: mine.dmNoteIds || theirs.dmNoteIds ? mergeStrings(base?.dmNoteIds, mine.dmNoteIds, theirs.dmNoteIds) : undefined,
    momentPins: mergeById(base?.momentPins ?? [], mine.momentPins, theirs.momentPins),
    ledger: mergeLedger(theirs.ledger, mine.ledger),
  } satisfies Partial<Memory>);
  // If either side made the save private, it stays private and loses everything that Make private removes.
  if (mine.private !== theirs.private) {
    Object.assign(merged, { private: true, analysis: null, description: undefined, imageUrl: undefined, previewCheckedAt: undefined, status: 'ready', categoryId: null, momentPins: [] } satisfies Partial<Memory>);
  }
  return merged;
}

/**
 * Pure three-way merge used when two browser tabs commit against the same IndexedDB revision.
 * Keeps new saves from both sides and merges notes additively. An explicit deletion beats a stale edit.
 */
export function mergeConcurrentStates(base: AppState, mine: AppState, theirs: AppState): AppState {
  const deletions = new Set(mergeStrings(base.deletedMemoryIds, mine.deletedMemoryIds, theirs.deletedMemoryIds));
  const baseIds = new Set(base.memories.map((m) => m.id));
  const mineById = new Map(mine.memories.map((m) => [m.id, m]));
  const baseById = new Map(base.memories.map((m) => [m.id, m]));
  const theirsById = new Map(theirs.memories.map((m) => [m.id, m]));
  const settings = same(base.settings, mine.settings) ? theirs.settings : mine.settings;

  // The same link saved for the first time in both tabs becomes one save with both notes, as it would in one tab.
  const linkOf = (m: Memory) => (settings.features.duplicates && m.source.url && !m.sample && !m.source.externalId ? urlIdentity(m.source.url) : undefined);
  const newHere = new Map<string, string>();
  for (const m of mine.memories) {
    if (deletions.has(m.id)) continue;
    const link = !baseIds.has(m.id) && !theirsById.has(m.id) ? linkOf(m) : undefined;
    if (link && !newHere.has(link)) newHere.set(link, m.id);
  }
  const twinOf = new Map<string, Memory>();
  const fromTheirs: Memory[] = [];
  for (const t of theirs.memories) {
    if (deletions.has(t.id) || mineById.has(t.id)) continue;
    const before = baseById.get(t.id);
    if (before && same(before, t)) continue; // Deleted here, untouched there: honour the delete.
    const twin = before ? undefined : newHere.get(linkOf(t) ?? '');
    if (twin && !twinOf.has(twin)) twinOf.set(twin, t);
    else fromTheirs.push(t);
  }
  const kept: Memory[] = [];
  for (const m of mine.memories) {
    if (deletions.has(m.id)) continue;
    const before = baseById.get(m.id);
    const other = theirsById.get(m.id);
    const twin = twinOf.get(m.id);
    if (other) kept.push(mergeTwoMemories(before, m, other));
    else if (twin) kept.push({ ...mergeTwoMemories(undefined, m, twin), id: m.id });
    else if (!before || !same(before, m)) kept.push(m);
  }
  // Newest first, like a new save made in this tab.
  const merged = [...fromTheirs, ...kept];

  return {
    version: 2,
    onboarded: mine.onboarded || theirs.onboarded,
    memories: merged,
    ...(deletions.size ? { deletedMemoryIds: [...deletions] } : {}),
    categories: mergeById(base.categories, mine.categories, theirs.categories),
    projects: mergeById(base.projects, mine.projects, theirs.projects),
    rules: mergeById(base.rules, mine.rules, theirs.rules),
    settings,
    waitlist: [...new Set([...theirs.waitlist, ...mine.waitlist])],
  };
}
