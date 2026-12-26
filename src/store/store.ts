// Local application state and actions. Durable writes go through the save repository.

import { useSyncExternalStore } from 'react';
import { guardAnalysis } from '../ai/guard';
import { getProvider } from '../ai/provider';
import type { AnalyseInput, LocalImageFacts, SourceAccessState } from '../ai/types';
import { SAMPLE_CATEGORIES, SAMPLE_PROJECTS, SAMPLE_SAVES, sampleDate, type SampleSave } from '../data/sample/saves';
import { placeMemory, whyFor } from '../lib/categorise';
import { snoozeUntil } from '../lib/resurface';
import { detectPlatform, isMeta, isWebLink, normaliseUrl, urlIdentity } from '../lib/urls';
import { applyTriage, undoTriage, type TriageAction, type TriageUndo } from '../lib/inbox';
import { IndexedDbSaveRepository, LibraryConflict, type LibrarySnapshot, type SaveRepository } from './repository';
import { mergeConcurrentStates } from './concurrency';
import { clearJournals, explainStorageError, readJournals, recoverWalMemories, scrubJournals, WAL_KEY, writeWal, type SaveStatusInfo } from './durability';
import { linkTitle } from './migrations';
import { getLinkPreview, PREVIEW_MAX_AGE, PREVIEW_RETRY_AFTER } from '../lib/linkPreview';
import { chipLabel } from '../lib/reason';
import { mergeLibrary, type LibraryFile, type MergeResult } from '../lib/restore';
import type { AppState, Category, IntentChip, LedgerEntry, Memory, Platform, Project, Rule, Settings } from './types';

export const FEATURES: { id: string; label: string; hint: string }[] = [
  { id: 'intentChips', label: 'Intent chips at capture', hint: 'One tap instead of typing: Buy, Try, Go there and so on.' },
  { id: 'momentPins', label: 'Moment pins', hint: 'Pin the exact seconds of a clip that matter.' },
  { id: 'projects', label: 'Projects and outcome builders', hint: 'Group saves under a goal and turn them into a plan.' },
  { id: 'privateMemories', label: 'Private memories', hint: 'Link and note only. Never analysed.' },
  { id: 'insights', label: 'Insights card', hint: 'A few labelled patterns in what you save.' },
  { id: 'rules', label: 'Plain-language rules', hint: 'Preview only in the prototype.' },
  { id: 'resurface', label: 'Resurface one', hint: 'Bring back a save using the explainable Today rules.' },
  { id: 'duplicates', label: 'Duplicate detection', hint: 'The same link saved twice becomes one memory with both notes.' },
];

const defaultSettings = (): Settings => ({
  features: Object.fromEntries(FEATURES.map((f) => [f.id, true])),
  noteLanguage: 'en',
  retentionDays: 0,
  view: 'grid',
  provider: 'mock',
});

const empty = (): AppState => ({ version: 2, onboarded: false, memories: [], categories: [], projects: [], rules: [], settings: defaultSettings(), waitlist: [] });

export const newId = (prefix: string) => `${prefix}-${Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('')}`;
const entry = (actor: LedgerEntry['actor'], what: string, at = new Date().toISOString(), undo?: LedgerEntry['undo']): LedgerEntry => ({ id: newId('l'), at, actor, what, undo });

const frameExpiry = (m: Memory): number => m.thumb && m.thumbExpiresAt ? Date.parse(m.thumbExpiresAt) : Infinity;
const withoutExpiredFrame = (m: Memory, now: number): Memory =>
  frameExpiry(m) <= now ? { ...m, thumb: undefined } : m;

function sweep(state: AppState): AppState {
  const now = Date.now();
  const deleted = new Set(state.deletedMemoryIds ?? []);
  let changed = false;
  const memories = state.memories.flatMap(m => {
    if (deleted.has(m.id)) { changed = true; return []; }
    const clean = withoutExpiredFrame(m, now);
    if (clean === m) return [m];
    changed = true;
    return [{ ...clean, ledger: [...m.ledger, entry('neophi', 'Key frame removed: it reached the retention time you set.')] }];
  });
  return changed ? { ...state, memories } : state;
}

export let storageFailed = false;
export let storageConflict = false;
export let storageReady = false;
export let storageReason: string | null = null;
let state = empty();
let repository: SaveRepository | undefined;
let committed: LibrarySnapshot | undefined;
let boot: Promise<void> | undefined;
let pending: Promise<boolean> = Promise.resolve(false);
let batchDepth = 0;
let inFlightCount = 0;
const saveStatuses = new Map<string, SaveStatusInfo>();
const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
let unloadBound = false;
let retentionTimer: ReturnType<typeof setTimeout> | undefined;
const journalKey = `${WAL_KEY}.${newId('tab')}`;

const emit = () => listeners.forEach((listener) => listener());

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function scrubLocalCopies(deletedIds: string[] = state.deletedMemoryIds ?? []): void {
  const deleted = new Set(deletedIds);
  const now = Date.now();
  scrubJournals(safeLocalStorage(), (m) => deleted.has(m.id) ? undefined : withoutExpiredFrame(m, now));
}

function scheduleRetention(): void {
  if (typeof window === 'undefined') return;
  clearTimeout(retentionTimer);
  let at = Infinity;
  for (const item of state.memories) {
    const expiry = frameExpiry(item);
    if (Number.isFinite(expiry)) at = Math.min(at, expiry);
  }
  for (const journal of readJournals(safeLocalStorage())) for (const item of journal.memories) {
    const expiry = frameExpiry(item);
    if (Number.isFinite(expiry)) at = Math.min(at, expiry);
  }
  // A refused storage write must not leave a zero-delay retry spinning.
  if (Number.isFinite(at)) retentionTimer = setTimeout(runRetention, at <= Date.now() ? 1000 : Math.min(2_147_483_647, at - Date.now()));
}

function runRetention(): void {
  scrubLocalCopies();
  const cleaned = sweep(state);
  if (cleaned !== state) set(cleaned, true);
  else scheduleRetention();
}

export function getSaveStatus(id: string): SaveStatusInfo {
  const info = saveStatuses.get(id);
  if (info) return info;
  // Every unsaved change has an entry above, unless the library never opened and nothing could be written.
  if (storageFailed && !committed) return { state: 'needs_help', reason: storageReason ?? undefined };
  return { state: 'saved' };
}

export function getDurabilitySummary(): { saved: number; waiting: number; needsHelp: number } {
  let saved = 0;
  let waiting = 0;
  let needsHelp = 0;
  for (const m of state.memories) {
    const s = getSaveStatus(m.id).state;
    if (s === 'waiting') waiting++;
    else if (s === 'needs_help') needsHelp++;
    else saved++;
  }
  return { saved, waiting, needsHelp };
}

export function hasUnsavedChanges(): boolean {
  if (inFlightCount > 0 || saveStatuses.size > 0) return true;
  return storageFailed && (Boolean(committed) || state.memories.length > 0);
}

function dirtyMemories(previous: AppState | undefined, next: AppState): Memory[] {
  const prevById = new Map((previous?.memories ?? []).map((m) => [m.id, m]));
  return next.memories.filter((m) => prevById.get(m.id) !== m);
}

/** Records the state of every save that is not on disk yet. A save without an entry is saved. */
function markUnsaved(memories: Memory[], info: SaveStatusInfo): void {
  saveStatuses.clear();
  for (const { id } of memories) saveStatuses.set(id, info);
}

const sameLibrary = (a: AppState, b: AppState) => (Object.keys({ ...a, ...b }) as (keyof AppState)[]).every((key) => a[key] === b[key]);

function bindWindowHooks(): void {
  if (typeof window === 'undefined' || unloadBound) return;
  unloadBound = true;
  window.addEventListener('pageshow', runRetention);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runRetention(); });
  window.addEventListener('beforeunload', (event) => {
    if (!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  if (typeof BroadcastChannel !== 'undefined' && !channel) {
    try {
      channel = new BroadcastChannel('neophi-library');
      channel.addEventListener('message', (event) => {
        if (event.data?.type === 'library-updated') void syncFromStorage();
      });
    } catch {
      /* Conflict merge still protects concurrent tabs if BroadcastChannel is unavailable. */
    }
  }
}

async function syncFromStorage(): Promise<void> {
  if (!repository || !committed || inFlightCount > 0) return;
  try {
    const latest = await repository.load(empty());
    // A write that started meanwhile finds the new revision itself and merges.
    if (inFlightCount > 0 || latest.revision <= committed.revision) return;
    const merged = hasUnsavedChanges()
      ? mergeConcurrentStates(committed.state, state, latest.state)
      : latest.state;
    const unsaved = hasUnsavedChanges();
    committed = latest;
    state = sweep(merged);
    scrubLocalCopies();
    if (unsaved || state !== merged) persist();
    scheduleRetention();
    emit();
  } catch {
    /* Next write retries sync automatically. */
  }
}

/** Opens the library. Anything saved in this tab while it could not be opened is merged in, not replaced. */
async function openLibrary(): Promise<boolean> {
  const session = storageFailed ? state : undefined;
  const storage = safeLocalStorage();
  try {
    if (!repository) {
      if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is unavailable');
      repository = new IndexedDbSaveRepository(indexedDB, storage);
    }
    const loaded = await repository.load(empty());
    const library = session ? mergeConcurrentStates(empty(), session, loaded.state) : loaded.state;
    scrubLocalCopies(library.deletedMemoryIds);
    const journals = readJournals(storage);
    const deleted = new Set(library.deletedMemoryIds ?? []);
    const { memories } = recoverWalMemories(library.memories, journals.flatMap((journal) => journal.memories.filter(m => !deleted.has(m.id))));
    committed = loaded;
    pending = Promise.resolve(true);
    state = sweep({
      ...library,
      memories: session ? memories : memories.map((memory) => (memory.status === 'analysing' ? { ...memory, status: 'error' as const } : memory)),
    });
    if (sameLibrary(state, { ...loaded.state, memories: state.memories }) &&
        state.memories.length === loaded.state.memories.length &&
        state.memories.every((memory, i) => memory === loaded.state.memories[i])) clearJournals(storage, journals);
    else if (persist()) clearJournals(storage, journals.filter(({ key }) => key !== journalKey));
    return true;
  } catch (error) {
    storageFailed = true;
    storageReason = explainStorageError(error);
    return false;
  }
}

export function startStorage(): Promise<void> {
  boot ??= (async () => {
    bindWindowHooks();
    await openLibrary();
    storageReady = true;
    state = { ...state };
    scheduleRetention();
    emit();
  })();
  return boot;
}

/** Queues a write. Returns true when everything unsaved is also in this tab's journal. */
function persist(): boolean {
  state = sweep(state);
  const unsaved = dirtyMemories(committed?.state, state);
  markUnsaved(unsaved, { state: 'waiting' });
  const journalled = writeWal(safeLocalStorage(), unsaved, journalKey);
  inFlightCount++;
  pending = pending.then(async () => {
    try {
      if (!repository || !committed) throw new Error('Device storage is unavailable');
      // Write the library as it is now, not as it was when this write was queued: an earlier write may have
      // merged in saves from another tab since, and an older copy would delete them again.
      state = sweep(state);
      const snapshot = state;
      if (!sameLibrary(snapshot, committed.state)) {
        let base = committed;
        let candidate = snapshot;
        for (let attempt = 0; ; attempt++) {
          try {
            committed = await repository.commit(base, candidate);
            break;
          } catch (error) {
            if (!(error instanceof LibraryConflict) || attempt >= 5) throw error;
            const latest = await repository.load(empty());
            candidate = sweep(mergeConcurrentStates(base.state, candidate, latest.state));
            base = latest;
          }
        }
        if (state === snapshot) state = committed.state;
        else if (candidate !== snapshot) state = sweep(mergeConcurrentStates(snapshot, state, committed.state));
        channel?.postMessage({ type: 'library-updated', revision: committed.revision });
      }
      const stillUnsaved = dirtyMemories(committed.state, state);
      markUnsaved(stillUnsaved, { state: 'waiting' });
      writeWal(safeLocalStorage(), stillUnsaved, journalKey);
      if (committed.state.deletedMemoryIds?.length) scrubLocalCopies(committed.state.deletedMemoryIds);
      storageFailed = false;
      storageConflict = false;
      storageReason = null;
      return true;
    } catch (error) {
      storageFailed = true;
      storageConflict = error instanceof LibraryConflict;
      storageReason = storageConflict
        ? 'Your library changed in another tab. Export a backup or retry to merge safely.'
        : explainStorageError(error);
      markUnsaved(dirtyMemories(committed?.state, state), { state: 'needs_help', reason: storageReason });
      return false;
    } finally {
      inFlightCount--;
      state = { ...state };
      emit();
    }
  });
  return journalled;
}

/** After every change: write it, or while the library cannot be opened at least journal it. */
function keep(): void {
  if (repository && committed) persist();
  else if (storageFailed) writeWal(safeLocalStorage(), state.memories, journalKey);
  scheduleRetention();
}

export async function retryPendingSave(): Promise<boolean> {
  if (!committed && !(await openLibrary())) {
    state = { ...state };
    emit();
    return false;
  }
  persist();
  return flushLocal();
}

export const flushLocal = () => pending;

/** Test helper for simulating multi-tab conflicts, quota failures, and mid-save recovery. Without `initial`, the library failed to open. */
export function __configureStoreForTest(nextRepo: SaveRepository, initial: LibrarySnapshot | undefined, initialState?: AppState): void {
  repository = nextRepo;
  committed = initial;
  state = initialState ?? initial?.state ?? empty();
  pending = Promise.resolve(true);
  storageFailed = !initial;
  storageConflict = false;
  storageReason = null;
  storageReady = true;
  inFlightCount = 0;
  saveStatuses.clear();
  emit();
}

export function batchLocal<T>(work: () => T): T {
  const before = state;
  batchDepth++;
  try {
    return work();
  } catch (error) {
    state = before;
    throw error;
  } finally {
    batchDepth--;
    if (!batchDepth && state !== before) {
      keep();
      emit();
    }
  }
}

function set(next: AppState | ((s: AppState) => AppState), keepDates = false) {
  const previous = state;
  const snapshot = typeof next === 'function' ? next(state) : next;
  if (previous === snapshot) return;
  if (!keepDates && snapshot.memories !== previous.memories) {
    const before = new Map(previous.memories.map((memory) => [memory.id, memory]));
    const at = new Date().toISOString();
    snapshot.memories = snapshot.memories.map((memory) =>
      before.get(memory.id) === memory ? memory : { ...memory, updatedAt: at, tags: memory.tags ?? [] },
    );
  }
  state = snapshot;
  if (batchDepth) return;
  keep();
  emit();
}

export function useStore(): AppState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}
export const getState = () => state;

const patchMemory = (id: string, fn: (m: Memory) => Memory) => set((s) => {
  const index = s.memories.findIndex((memory) => memory.id === id);
  if (index < 0) return s;
  const memory = fn(s.memories[index]);
  if (memory === s.memories[index]) return s;
  const memories = [...s.memories];
  memories[index] = memory;
  return { ...s, memories };
});

// ---------- seeding ----------

function fromSample(s: SampleSave, now: Date): Memory {
  const at = sampleDate(s.when, now);
  const input: AnalyseInput = { sampleId: s.id, note: s.note, mediaKind: s.mediaKind, sourceState: s.stateAtSave, caption: s.caption, url: s.url };
  const analysis = s.private ? null : guardAnalysis(s.raw, input, 'mock');
  const catName = SAMPLE_CATEGORIES.find((c) => c.id === s.category)?.name;
  const ledger: LedgerEntry[] = [entry('you', s.platform === 'upload' ? 'You uploaded a screenshot. A small key frame was kept; the original file was not.' : 'You saved this link.', at)];
  if (s.note) ledger.push(entry('you', 'You wrote a note. Stored exactly as typed.', at));
  if (s.chosenIntent) ledger.push(entry('you', `You chose "${chipLabel(s.chosenIntent)}".`, at));
  if (s.private) ledger.push(entry('you', 'You marked this private. AI is off: nothing was read or analysed.', at));
  else if (analysis) {
    const readable = analysis.source_access_state === 'available' || analysis.source_access_state === 'user_provided';
    ledger.push(
      entry('ai', readable ? `AI described the source: ${analysis.observed_objects.length} observations, each tied to evidence or marked not sure (mock provider).` : 'The source could not be read. Nothing about it was recorded.', at),
    );
    if (analysis.inferred_possible_intents.length) ledger.push(entry('ai', `AI added ${analysis.inferred_possible_intents.length} suggestion${analysis.inferred_possible_intents.length > 1 ? 's' : ''}, labelled as AI.`, at, 'suggestions'));
    if (catName) ledger.push(entry('ai', `AI placed it in "${catName}".`, at, 'category'));
    if (s.stateNow !== s.stateAtSave) ledger.push(entry('neophi', 'The source is no longer available. The recorded text is kept; the media was never stored.', new Date(new Date(at).getTime() + 9 * 86_400_000).toISOString()));
  }
  s.projects.forEach((p) => ledger.push(entry('you', `You added it to the project "${SAMPLE_PROJECTS.find((x) => x.id === p)?.name}".`, at)));
  return {
    id: s.id,
    createdAt: at,
    title: s.title,
    sample: true,
    source: { channel: s.platform === 'upload' ? 'upload' : 'link', platform: s.platform, url: s.url || undefined, caption: s.caption || undefined, author: s.author || undefined },
    mediaKind: s.mediaKind,
    sceneId: s.stateNow === 'available' || s.stateNow === 'user_provided' ? s.scene : 'none',
    durationSec: s.durationSec,
    note: s.note,
    extraNotes: [],
    noteLanguage: s.noteLanguage,
    chosenIntent: s.chosenIntent,
    private: Boolean(s.private),
    status: 'ready',
    sourceNow: s.stateNow,
    analysis,
    analysedAt: at,
    categoryId: s.category,
    categoryPinned: false,
    projectIds: s.projects,
    momentPins: (s.pins ?? []).map((p, i) => ({ id: `${s.id}-pin${i}`, ...p })),
    reminderAt: null,
    ledger,
  };
}

export function seedSamples(ids: string[] | 'all') {
  const now = new Date();
  set((s) => {
    const want = SAMPLE_SAVES.filter((x) => (ids === 'all' || ids.includes(x.id)) && !s.memories.some((m) => m.id === x.id));
    const memories = [...s.memories, ...want.map((x) => fromSample(x, now))];
    const chosen = new Set(want.map((x) => x.id));
    const deletedMemoryIds = s.deletedMemoryIds?.filter((id) => !chosen.has(id));
    const usedCats = new Set(memories.map((m) => m.categoryId));
    const usedProjects = new Set(memories.flatMap((m) => m.projectIds));
    const categories: Category[] = [
      ...s.categories,
      ...SAMPLE_CATEGORIES.filter((c) => usedCats.has(c.id) && !s.categories.some((x) => x.id === c.id)).map((c) => ({ ...c, origin: 'auto' as const, accepted: false, pinned: false })),
    ];
    const projects: Project[] = [...s.projects, ...SAMPLE_PROJECTS.filter((p) => usedProjects.has(p.id) && !s.projects.some((x) => x.id === p.id)).map((p) => ({ ...p, sample: true }))];
    return { ...s, onboarded: true, memories, categories, projects, deletedMemoryIds };
  });
}

export const finishOnboarding = () => set((s) => ({ ...s, onboarded: true }));

// ---------- capture ----------

export interface CaptureInput {
  sharedTitle?: string;
  sharedText?: string;
  url?: string;
  note: string;
  noteLanguage: Settings['noteLanguage'];
  chosenIntent: IntentChip | null;
  isPrivate: boolean;
  upload?: { thumb: string; mediaKind: 'image' | 'video'; durationSec?: number; local: LocalImageFacts; fileName: string };
  channel?: Memory['source']['channel'];
  createdAt?: string;
  nativeShareId?: string;
  /** A share that arrived as an Instagram DM (replayed sample payload in the prototype). */
  dm?: { mid: string; kind: 'ig_reel' | 'ig_post' | 'other' };
}

export { normaliseUrl };

function titleFor(input: CaptureInput, platform: Platform): string {
  if (input.sharedTitle) return input.sharedTitle;
  if (input.dm) return input.dm.kind === 'ig_reel' ? 'Reel shared by DM' : input.dm.kind === 'ig_post' ? 'Post shared by DM' : 'Shared by DM';
  if (input.upload) return input.upload.fileName.replace(/\.[a-z0-9]+$/i, '').slice(0, 60) || 'Upload';
  try {
    const u = new URL(input.url!);
    const kind = /\/reel\//.test(u.pathname) ? 'Reel' : /\/shorts\//.test(u.pathname) ? 'Short' : platform === 'instagram' ? 'Post' : 'Page';
    return `${kind} on ${u.hostname.replace(/^www\./, '')}`;
  } catch {
    return 'Saved link';
  }
}

export interface CaptureResult {
  id: string;
  duplicate: boolean;
}

export function capture(input: CaptureInput): CaptureResult {
  const now = input.createdAt ?? new Date().toISOString();
  const url = input.url && isWebLink(input.url) ? normaliseUrl(input.url) : undefined;
  const platform = input.dm ? 'instagram' : url ? detectPlatform(url) : 'upload';
  const restricted = isMeta(platform);
  if (restricted && input.upload?.mediaKind === 'video') input = { ...input, upload: undefined };
  const localOnly = restricted || input.isPrivate || input.channel === 'import';
  if (input.nativeShareId) {
    const existing = state.memories.find((m) => m.shareIds?.includes(input.nativeShareId!));
    if (existing) return { id: existing.id, duplicate: true };
  }
  const typed = input.note.trim().length ? input.note : null;

  if (url && !input.dm && (input.nativeShareId || input.upload || state.settings.features.duplicates)) {
    const identity = urlIdentity(url);
    const existing = state.memories.find((m) => m.source.url && urlIdentity(m.source.url) === identity);
    if (existing) {
      patchMemory(existing.id, (m) => ({
        ...m,
        note: m.note ?? typed,
        shareIds: input.nativeShareId ? [...(m.shareIds ?? []), input.nativeShareId] : m.shareIds,
        thumb: input.upload?.thumb ?? m.thumb,
        thumbExpiresAt: input.upload ? (state.settings.retentionDays ? new Date(Date.now() + state.settings.retentionDays * 86_400_000).toISOString() : null) : m.thumbExpiresAt,
        mediaKind: input.upload?.mediaKind ?? m.mediaKind,
        durationSec: input.upload ? input.upload.durationSec : m.durationSec,
        sourceNow: input.upload ? 'user_provided' : m.sourceNow,
        extraNotes: m.note && typed && typed !== m.note && !m.extraNotes.some((n) => n.text === typed) ? [...m.extraNotes, { text: typed, at: now }] : m.extraNotes,
        ledger: [...m.ledger, entry('you', typed ? 'You saved this link again. Your new note was added; nothing was replaced.' : 'You saved this link again. It was already here, so no copy was made.')],
      }));
      return { id: existing.id, duplicate: true };
    }
  }

  if (input.dm) {
    const again = state.memories.find((m) => m.source.externalId === input.dm!.mid);
    if (again) return { id: again.id, duplicate: true }; // Meta can deliver the same message twice
  }
  const sourceState: SourceAccessState = input.upload ? 'user_provided' : 'unsupported';
  const retention = state.settings.retentionDays;
  const ledger: LedgerEntry[] = [];
  if (url) ledger.push(entry('you', input.dm ? 'You saved this link by Instagram DM.' : 'You saved this link.', now));
  if (input.upload) ledger.push(entry('you', `You uploaded ${input.upload.mediaKind === 'video' ? 'a video' : 'an image'}. A small key frame was made on this device; the original file was not stored.`, now));
  if (typed) ledger.push(entry('you', 'You wrote a note. Stored exactly as typed.', now));
  if (input.chosenIntent) ledger.push(entry('you', `You chose "${chipLabel(input.chosenIntent)}".`, now));
  if (input.isPrivate) ledger.push(entry('you', 'You marked this private. AI is off: nothing was read or analysed.', now));

  const memory: Memory = {
    id: newId('m'),
    createdAt: now,
    title: restricted ? linkTitle(url) : titleFor(input, platform),
    shareIds: input.nativeShareId ? [input.nativeShareId] : undefined,
    sample: false,
    source: { sharedText: restricted ? undefined : input.sharedText, channel: input.dm ? 'dm' : (input.channel ?? (input.upload ? 'upload' : 'link')), platform, url, externalId: input.dm?.mid },
    mediaKind: input.upload?.mediaKind ?? (input.dm?.kind === 'ig_reel' ? 'video' : 'none'),
    thumb: input.upload?.thumb,
    thumbExpiresAt: input.upload && retention ? new Date(Date.now() + retention * 86_400_000).toISOString() : null,
    durationSec: input.upload?.durationSec,
    note: typed,
    extraNotes: [],
    noteLanguage: input.noteLanguage,
    chosenIntent: input.chosenIntent,
    private: input.isPrivate,
    status: localOnly ? 'ready' : 'analysing',
    sourceNow: sourceState,
    analysis: null,
    categoryId: null,
    categoryPinned: false,
    projectIds: [],
    momentPins: [],
    reminderAt: null,
    triage: 'inbox',
    ledger,
  };
  set((s) => ({ ...s, onboarded: true, memories: [memory, ...s.memories] }));
  if (!localOnly) void analyseMemory(memory.id, input.upload?.local, input.upload?.thumb);
  if (!localOnly && url && typeof window !== 'undefined') {
    void flushLocal().then((saved) => { if (saved) return refreshPreview(memory.id); });
  }
  return { id: memory.id, duplicate: false };
}

/** A note typed in the DM thread after the share arrived: kept exactly as sent, never merged or rewritten. */
export function attachDmNote(mid: string, text: string, deliveryId?: string): boolean {
  const m = state.memories.find((x) => x.source.externalId === mid);
  if (!m) return false;
  if (deliveryId && m.dmNoteIds?.includes(deliveryId)) return true;
  const now = new Date().toISOString();
  const first = !m.note;
  patchMemory(m.id, (x) => ({
    ...x,
    note: x.note ?? text,
    dmNoteIds: deliveryId ? [...(x.dmNoteIds ?? []), deliveryId] : x.dmNoteIds,
    extraNotes: x.note ? [...x.extraNotes, { text, at: now }] : x.extraNotes,
    ledger: [...x.ledger, entry('you', first ? 'Your note arrived in the DM thread. Stored exactly as sent.' : 'Another note arrived in the DM thread. Added; nothing was replaced.', now)],
  }));
  if (first) void analyseMemory(m.id, undefined, undefined);
  return true;
}

const activeAnalyses = new Map<string, symbol>();

export async function analyseMemory(id: string, local?: LocalImageFacts, imageDataUrl?: string) {
  const m = state.memories.find((x) => x.id === id);
  if (!m || m.private || (!m.sample && isMeta(m.source.platform))) return;
  const run = Symbol();
  activeAnalyses.set(id, run);
  patchMemory(id, (x) => ({ ...x, status: 'analysing' }));
  const input: AnalyseInput = {
    sampleId: m.sample ? m.id : undefined,
    url: m.source.url,
    caption: m.source.caption,
    note: m.note,
    noteLanguage: m.noteLanguage,
    mediaKind: m.mediaKind,
    sourceState: m.sourceNow,
    local,
    imageDataUrl: imageDataUrl ?? m.thumb,
    durationSec: m.durationSec,
    dmMid: m.source.channel === 'dm' ? m.source.externalId : undefined,
  };
  const extra: LedgerEntry[] = [];
  let analysis;
  // Try Gemini for live shares even when the demo uses the mock provider.
  const providerName = m.source.live || state.settings.provider === 'gemini' ? 'gemini' : 'mock';
  try {
    try {
      analysis = await getProvider(providerName).analyse(input);
    } catch (err) {
      if (providerName !== 'gemini') throw err;
      extra.push(entry('neophi', 'The Gemini server did not answer, so the mock provider was used instead.'));
      const fallbackInput = input.dmMid && input.sourceState === 'available'
        ? { ...input, sourceState: 'unsupported' as const }
        : input;
      analysis = await getProvider('mock').analyse(fallbackInput);
    }
  } catch {
    if (activeAnalyses.get(id) !== run) return;
    activeAnalyses.delete(id);
    patchMemory(id, (x) => ({ ...x, status: 'error', ledger: [...x.ledger, entry('neophi', 'Analysis failed. Your link and note are safe; you can try again.')] }));
    return;
  }
  if (activeAnalyses.get(id) !== run) return;
  activeAnalyses.delete(id);
  const current = state.memories.find((x) => x.id === id);
  if (!current || current.private) return;
  const readable = analysis.source_access_state === 'available' || analysis.source_access_state === 'user_provided';
  extra.push(
    entry('ai', readable ? `AI described the source: ${analysis.observed_objects.length} observations, each tied to evidence or marked not sure (${analysis.provider} provider).` : m.source.channel === 'dm' && m.source.caption ? 'Analysis used the caption and any note you sent. Shared media was unavailable for this analysis.' : 'The source was not read, so nothing about it was recorded.'),
  );
  if (analysis.inferred_possible_intents.length) extra.push(entry('ai', `AI added ${analysis.inferred_possible_intents.length} suggestion${analysis.inferred_possible_intents.length > 1 ? 's' : ''}, labelled as AI.`, undefined, 'suggestions'));

  const analysed: Memory = { ...current, analysis, analysedAt: new Date().toISOString(), status: 'ready', suggestionsRemoved: false };
  let categories = state.categories;
  let categoryId = analysed.categoryId;
  if (!analysed.categoryPinned && !categoryId) {
    const placed = placeMemory(analysed, categories, state.memories);
    if (placed.create) {
      const cat: Category = { id: newId('c'), name: placed.create.name, why: placed.create.why, origin: 'auto', accepted: false, pinned: false };
      categories = [...categories, cat];
      categoryId = cat.id;
    } else categoryId = placed.categoryId;
    extra.push(entry('ai', placed.explanation, undefined, categoryId ? 'category' : undefined));
  }
  set((s) => {
    const memories = s.memories.map((x) => (x.id === id ? { ...analysed, categoryId, ledger: [...x.ledger, ...extra] } : x));
    return { ...s, memories, categories: refreshWhy(categories, memories, categoryId) };
  });
}

/** Auto categories that the user has not renamed get a fresh "why" line when their contents change. */
function refreshWhy(categories: Category[], memories: Memory[], touched: string | null): Category[] {
  return categories.map((c) => (c.id === touched && c.origin === 'auto' && !c.id.startsWith('c-') ? { ...c, why: whyFor(memories.filter((m) => m.categoryId === c.id)) } : c));
}

// ---------- memory actions ----------

export function deleteMemory(id: string): void {
  activeAnalyses.delete(id);
  const deletedMemoryIds = [...new Set([...(state.deletedMemoryIds ?? []), id])];
  scrubLocalCopies(deletedMemoryIds);
  set((s) => ({ ...s, deletedMemoryIds, memories: s.memories.filter((m) => m.id !== id) }));
}
export const deleteAll = () => {
  try {
    localStorage.removeItem('neophi.waitlist');
  } catch {
    /* nothing to clear */
  }
  const local = safeLocalStorage();
  const journals = readJournals(local);
  const deletedMemoryIds = [...new Set([
    ...(state.deletedMemoryIds ?? []), ...state.memories.map(m => m.id),
    ...journals.flatMap(journal => journal.memories.map(m => m.id)),
  ])];
  activeAnalyses.clear();
  clearJournals(local, journals);
  set({ ...empty(), onboarded: false, deletedMemoryIds });
};

export function moveMemory(id: string, categoryId: string | null) {
  const name = categoryId ? state.categories.find((c) => c.id === categoryId)?.name : 'Not sure yet';
  patchMemory(id, (m) => ({ ...m, categoryId, categoryPinned: true, triage: m.triage === 'inbox' ? 'kept' : m.triage, ledger: [...m.ledger, entry('you', `You moved it to "${name}". It stays there: automatic sorting will not move it.`)] }));
}

export function undoLedger(memoryId: string, entryId: string) {
  patchMemory(memoryId, (m) => {
    const e = m.ledger.find((x) => x.id === entryId);
    if (!e?.undo || e.undone) return m;
    const ledger = m.ledger.map((x) => (x.id === entryId ? { ...x, undone: true } : x));
    if (e.undo === 'category') return { ...m, categoryId: null, categoryPinned: true, ledger: [...ledger, entry('you', 'You undid the AI placement. It is back in Not sure yet and will stay where you put it.')] };
    return { ...m, suggestionsRemoved: true, ledger: [...ledger, entry('you', 'You removed the AI suggestions from this memory.')] };
  });
}
export const restoreSuggestions = (id: string) => patchMemory(id, (m) => ({ ...m, suggestionsRemoved: false, ledger: [...m.ledger, entry('you', 'You brought the AI suggestions back.')] }));

/** Adds a checked export to the library. Restored saves keep their own dates. */
export function restoreLibrary(file: LibraryFile): MergeResult {
  // The user deliberately restored these ids; retain their identity in the explicit backup path.
  // Old journal records were scrubbed on deletion and are never an implicit restore.
  const restoredIds = new Set(file.memories.map(m => m.id));
  const deletedMemoryIds = state.deletedMemoryIds?.filter(id => !restoredIds.has(id));
  const merged = mergeLibrary({ ...state, deletedMemoryIds }, file, { at: new Date().toISOString(), newId: () => newId('l') });
  // An analysis still running would otherwise write its result onto a save that has just become private.
  for (const memory of merged.state.memories) if (memory.private) activeAnalyses.delete(memory.id);
  set(sweep(merged.state), true);
  return merged;
}

export function setPrivate(id: string, isPrivate: boolean) {
  if (isPrivate) activeAnalyses.delete(id);
  patchMemory(id, (m) =>
    isPrivate
      ? { ...m, private: true, analysis: null, description: undefined, imageUrl: undefined, previewCheckedAt: undefined, status: 'ready', categoryId: null, momentPins: [], ledger: [...m.ledger, entry('you', 'You made this private. The analysis was deleted and AI is off for it.')] }
      : { ...m, private: false, ledger: [...m.ledger, entry('you', 'You turned AI back on for this memory.')] },
  );
  if (!isPrivate) void analyseMemory(id);
}

export function addPin(id: string, from: number, to: number, label: string) {
  patchMemory(id, (m) => ({ ...m, momentPins: [...m.momentPins, { id: newId('pin'), from, to, label }], ledger: [...m.ledger, entry('you', `You pinned a moment: ${label}.`)] }));
}
export const removePin = (id: string, pinId: string) => patchMemory(id, (m) => ({ ...m, momentPins: m.momentPins.filter((p) => p.id !== pinId) }));

export const markOpened = (id: string) => patchMemory(id, (m) => ({ ...m, lastOpenedAt: new Date().toISOString(), ledger: [...m.ledger, entry('you', 'You opened this memory.')] }));
export const snoozeResurface = (id: string) => patchMemory(id, (m) => ({ ...m, resurfaceSnoozedUntil: snoozeUntil(new Date()), ledger: [...m.ledger, entry('you', 'Not now: resurfacing snoozed for 7 days.')] }));
export const doneResurface = (id: string) => patchMemory(id, (m) => ({ ...m, resurfaceDoneAt: new Date().toISOString(), ledger: [...m.ledger, entry('you', 'Done: removed from automatic resurfacing.')] }));
export const markReminderNotified = (id: string, at: string) => patchMemory(id, (m) => ({ ...m, reminderNotifiedAt: at }));
export const addOwnNote = (id: string, text: string) => patchMemory(id, (m) => ({ ...m, note: m.note || text, extraNotes: m.note ? [...m.extraNotes, { text, at: new Date().toISOString() }] : m.extraNotes, ledger: [...m.ledger, entry('you', 'You added your own words, stored exactly as typed.')] }));

export function setReminder(id: string, at: string | null) {
  patchMemory(id, (m) => ({ ...m, reminderAt: at, ledger: [...m.ledger, entry('you', at ? `You set a reminder for ${new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })}.` : 'You removed the reminder.')] }));
}

export function setChosenIntent(id: string, chip: IntentChip | null) {
  patchMemory(id, (m) => ({ ...m, chosenIntent: chip, ledger: [...m.ledger, entry('you', chip ? `You chose "${chipLabel(chip)}".` : 'You cleared your chosen reason.')] }));
}

export function toggleProject(id: string, projectId: string) {
  const name = state.projects.find((p) => p.id === projectId)?.name;
  patchMemory(id, (m) => {
    const has = m.projectIds.includes(projectId);
    return { ...m, projectIds: has ? m.projectIds.filter((p) => p !== projectId) : [...m.projectIds, projectId], ledger: [...m.ledger, entry('you', has ? `You removed it from the project "${name}".` : `You added it to the project "${name}".`)] };
  });
}

// ---------- inbox triage ----------

/** Keep, move or archive one save from the Inbox. Returns what undo needs, or null if nothing changed. */
export function triageMemory(id: string, action: TriageAction): TriageUndo | null {
  const m = state.memories.find((x) => x.id === id);
  if (!m) return null;
  const { memory, undo } = applyTriage(m, action, { at: new Date().toISOString(), entryId: newId('l') });
  if (undo) patchMemory(id, () => memory);
  return undo;
}

/** Undoes the last triage action. Returns false if the memory is gone (for example, deleted since). */
export function undoTriageAction(undo: TriageUndo): boolean {
  if (!state.memories.some((m) => m.id === undo.memoryId)) return false;
  patchMemory(undo.memoryId, (m) => undoTriage(m, undo, { at: new Date().toISOString(), entryId: newId('l') }));
  return true;
}

// ---------- categories, projects, rules, settings ----------

export const acceptCategory = (id: string) => set((s) => ({ ...s, categories: s.categories.map((c) => (c.id === id ? { ...c, accepted: true } : c)) }));
export const pinCategory = (id: string) => set((s) => ({ ...s, categories: s.categories.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)) }));
export const renameCategory = (id: string, name: string) =>
  set((s) => ({ ...s, categories: s.categories.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name, origin: 'you', accepted: true, why: `${c.why} You named it.`.replace(/( You named it\.)+$/, ' You named it.') } : c)) }));

export function mergeCategory(fromId: string, intoId: string) {
  if (fromId === intoId) return;
  const from = state.categories.find((c) => c.id === fromId);
  const into = state.categories.find((c) => c.id === intoId);
  if (!from || !into) return;
  set((s) => {
    const memories = s.memories.map((m) => (m.categoryId === fromId ? { ...m, categoryId: intoId, ledger: [...m.ledger, entry('you', `You merged "${from.name}" into "${into.name}".`)] } : m));
    const count = memories.filter((m) => m.categoryId === intoId).length;
    return {
      ...s,
      memories,
      categories: s.categories.filter((c) => c.id !== fromId).map((c) => (c.id === intoId ? { ...c, accepted: true, why: `${count} saves. You merged "${from.name}" into this.` } : c)),
    };
  });
}

export function addCategory(name: string): string {
  const cat: Category = { id: newId('c'), name: name.trim(), why: 'You made this category.', origin: 'you', accepted: true, pinned: false };
  set((s) => ({ ...s, categories: [...s.categories, cat] }));
  return cat.id;
}

export function projectFromCategory(categoryId: string, outcome: Project['outcome']): string {
  const cat = state.categories.find((c) => c.id === categoryId)!;
  const project: Project = { id: newId('p'), name: cat.name, goal: '', outcome, sample: false };
  set((s) => ({
    ...s,
    projects: [...s.projects, project],
    memories: s.memories.map((m) => (m.categoryId === categoryId && !m.private ? { ...m, projectIds: [...m.projectIds, project.id], ledger: [...m.ledger, entry('you', `You added it to the project "${project.name}".`)] } : m)),
  }));
  return project.id;
}
export const updateProject = (id: string, patch: Partial<Project>) => set((s) => ({ ...s, projects: s.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
export const deleteProject = (id: string) =>
  set((s) => ({ ...s, projects: s.projects.filter((p) => p.id !== id), memories: s.memories.map((m) => ({ ...m, projectIds: m.projectIds.filter((p) => p !== id) })) }));

export const addRule = (rule: Omit<Rule, 'id' | 'createdAt'>) => set((s) => ({ ...s, rules: [...s.rules, { ...rule, id: newId('r'), createdAt: new Date().toISOString() }] }));
export const deleteRule = (id: string) => set((s) => ({ ...s, rules: s.rules.filter((r) => r.id !== id) }));

export const updateSettings = (patch: Partial<Settings>) => set((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
export const setFeature = (id: string, on: boolean) => set((s) => ({ ...s, settings: { ...s.settings, features: { ...s.settings.features, [id]: on } } }));

export function setTags(id: string, input: string) {
  const tags = [...new Set(input.split(',').map((tag) => tag.trim()).filter(Boolean))];
  patchMemory(id, (m) => ({ ...m, tags }));
}

/** Called after the local save has been committed and on detail open to retry an expired fallback. */
export async function refreshPreview(id: string) {
  const memory = state.memories.find((item) => item.id === id);
  const url = memory?.source.url;
  if (!memory || !url || memory.private || memory.sample || isMeta(memory.source.platform) ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const checked = Date.parse(memory.previewCheckedAt ?? '');
  const age = memory.description || memory.imageUrl || memory.sourceNow === 'available' ? PREVIEW_MAX_AGE : PREVIEW_RETRY_AFTER;
  if (Date.now() - checked < age) return;
  const result = await getLinkPreview(url);
  patchMemory(id, (current) => current.private || current.source.url !== url || current.previewCheckedAt !== memory.previewCheckedAt ? current : {
    ...current,
    title: result?.title ?? current.title,
    description: result?.description ?? current.description,
    imageUrl: result?.imageUrl ?? current.imageUrl,
    sourceNow: result && current.sourceNow === 'unsupported' ? 'available' : current.sourceNow,
    previewCheckedAt: new Date().toISOString(),
  });
}
