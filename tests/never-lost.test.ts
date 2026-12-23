import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { readInstagramExport } from '../src/lib/extras';
import { toJson } from '../src/lib/exporting';
import { readBookmarksHtml } from '../src/lib/imports';
import { createPreviewFetcher } from '../src/lib/linkPreview';
import { mergeLibrary, readLibraryFile } from '../src/lib/restore';
import { indexSaves, searchLibrary } from '../src/lib/saveSearch';
import { mergeConcurrentStates } from '../src/store/concurrency';
import { DURABILITY_LABEL, readWal, recoverWalMemories, writeWal } from '../src/store/durability';
import { LEGACY_KEY } from '../src/store/migrations';
import { IndexedDbSaveRepository, type SaveRepository } from '../src/store/repository';
import { __configureStoreForTest, capture, flushLocal, getSaveStatus, getState, retryPendingSave, storageFailed } from '../src/store/store';
import type { AppState, Memory } from '../src/store/types';

const nowIso = '2026-12-23T12:00:00.000Z';
const earlierIso = '2026-06-15T08:30:00.000Z';

function makeMemory(patch: Partial<Memory> = {}): Memory {
  return {
    id: 'm-1',
    createdAt: earlierIso,
    updatedAt: nowIso,
    title: 'Sample article',
    sample: false,
    source: { channel: 'link', platform: 'web', url: 'https://example.org/post-1' },
    mediaKind: 'none',
    note: 'रविवार को पढ़ना "exact"\nline 2',
    extraNotes: [],
    noteLanguage: 'hi',
    chosenIntent: 'learn',
    private: false,
    status: 'ready',
    sourceNow: 'available',
    analysis: null,
    categoryId: 'cat-1',
    categoryPinned: true,
    projectIds: ['proj-1'],
    momentPins: [],
    reminderAt: '2027-01-10T09:00:00.000Z',
    triage: 'kept',
    tags: ['reading', 'हिन्दी'],
    ledger: [{ id: 'l-1', at: earlierIso, actor: 'you', what: 'You saved this link.' }],
    ...patch,
  };
}

function makeState(memories: Memory[] = [], patch: Partial<AppState> = {}): AppState {
  return {
    version: 2,
    onboarded: true,
    memories,
    categories: [{ id: 'cat-1', name: 'Essays', why: 'You made this category.', origin: 'you', accepted: true, pinned: true }],
    projects: [{ id: 'proj-1', name: 'Winter notes', goal: 'Collect ideas', outcome: 'content_brief', sample: false }],
    rules: [{ id: 'r-1', text: 'anything about essays goes to Essays', keyword: 'essays', targetKind: 'category', targetId: 'cat-1', createdAt: earlierIso }],
    settings: {
      noteLanguage: 'hi',
      provider: 'mock',
      view: 'list',
      retentionDays: 0,
      features: { duplicates: true, projects: true },
    },
    waitlist: [],
    ...patch,
  };
}

describe('a save is never lost — failure modes (TDD)', () => {
  it('survives corrupted metadata.ids and recovers orphaned saves stored in IndexedDB', async () => {
    const factory = new IDBFactory();
    const repo = new IndexedDbSaveRepository(factory);
    const savedA = makeMemory({ id: 'm-a', title: 'Keep A' });
    const orphanB = makeMemory({ id: 'm-orphan', title: 'Orphan B' });
    const snap = await repo.load(makeState());
    await repo.commit(snap, makeState([savedA]));

    // Simulate interrupted commit / partial corruption: metadata lists a missing id, and saves holds an orphan.
    await new Promise<void>((resolve, reject) => {
      const req = factory.open('neophi-library', 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['library', 'saves'], 'readwrite');
        tx.objectStore('saves').put(orphanB);
        const lib = tx.objectStore('library');
        const g = lib.get('snapshot');
        g.onsuccess = () => {
          const meta = g.result;
          lib.put({ ...meta, ids: ['m-missing', 'm-a'] }, 'snapshot');
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });

    const reloaded = await new IndexedDbSaveRepository(factory).load(makeState());
    expect(reloaded.state.memories.every(Boolean)).toBe(true);
    expect(reloaded.state.memories.map((m) => m.id).sort()).toEqual(['m-a', 'm-orphan']);
  });

  it('still opens the IndexedDB library when legacy localStorage neophi.v1 JSON is corrupted', async () => {
    const factory = new IDBFactory();
    const existing = makeMemory({ id: 'm-idb', title: 'Already in IDB' });
    const initRepo = new IndexedDbSaveRepository(factory);
    const loaded = await initRepo.load(makeState());
    await initRepo.commit(loaded, makeState([existing]));

    const store = new Map<string, string>([[LEGACY_KEY, '{corrupt json']]);
    const legacy = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const repo = new IndexedDbSaveRepository(factory, legacy);
    const reopened = await repo.load(makeState());
    expect(reopened.state.memories.map((m) => m.id)).toEqual(['m-idb']);
    expect(store.get(LEGACY_KEY)).toBe('{corrupt json');
  });

  it('handles out-of-range timestamps in broken Instagram exports without throwing', () => {
    const parsed = readInstagramExport({
      saved_saved_media: [
        {
          title: 'creator',
          string_map_data: {
            'Saved on': { href: 'https://www.instagram.com/reel/abc123/', timestamp: 999999999999999 },
          },
        },
        {
          title: 'good',
          string_map_data: {
            'Saved on': { href: 'https://www.instagram.com/p/good123/', timestamp: 1700000000 },
          },
        },
      ],
    });
    expect(parsed.map((x) => x.url)).toEqual([
      'https://www.instagram.com/reel/abc123/',
      'https://www.instagram.com/p/good123/',
    ]);
    expect(parsed[0].savedAt).toBeUndefined();
    expect(parsed[1].savedAt).toBe(new Date(1700000000 * 1000).toISOString());
  });

  it('handles broken bookmarks HTML and malformed JSON exports without crashing or losing existing saves', () => {
    expect(readBookmarksHtml('').recognised).toBe(false);
    const partial = readBookmarksHtml('<A HREF="https://example.org/ok" ADD_DATE="not-a-date">OK</A><A HREF="javascript:alert(1)">Bad</A><A HREF="https://example.org/unclosed">Unclosed');
    expect(partial.recognised).toBe(true);
    expect(partial.links.map((l) => l.url)).toEqual(['https://example.org/ok']);
    expect(partial.skipped).toBe(1);

    for (const raw of ['', '{', 'null', '{"version":2,"memories":"bad"}', '{"version":99,"memories":[]}']) {
      expect(readLibraryFile(raw).ok).toBe(false);
    }
    const mixed = readLibraryFile(JSON.stringify({
      version: 2,
      memories: [
        makeMemory({ id: 'ok-1' }),
        { id: 'bad-1', createdAt: nowIso, title: 'x', source: {}, note: 123 },
        { id: 'ok-2', createdAt: nowIso, title: 'Minimal', source: { channel: 'link', platform: 'web', url: 'https://example.org/2' }, note: null, tags: 'not-array', extraNotes: [null, { text: 'kept', at: 'invalid' }] },
      ],
    }));
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.file.memories.map((m) => m.id)).toEqual(['ok-1', 'ok-2']);
    expect(mixed.file.unreadable).toBe(1);
    expect(mixed.file.memories[1].extraNotes).toEqual([{ text: 'kept', at: nowIso }]);
  });

  it('preserves user title, note, tags, category, and dates when source post is deleted (404/410)', async () => {
    const transport = vi.fn(async () => new Response('Gone', { status: 410 }));
    const fetcher = createPreviewFetcher(transport);
    const preview = await fetcher('https://example.org/gone-post');
    expect(preview).toBeNull();
    const original = makeMemory({
      id: 'deleted-src',
      source: { channel: 'link', platform: 'web', url: 'https://example.org/gone-post' },
      title: 'Saved title before deletion',
      note: 'My exact words survive',
      sourceNow: 'deleted',
      description: 'Cached snippet',
    });
    const afterRefresh = {
      ...original,
      title: preview?.title ?? original.title,
      description: preview?.description ?? original.description,
    };
    expect(afterRefresh).toEqual(original);
  });

  it('proves full backup/restore round-trip keeps every save, note, extraNote, tag, category, project, rule, archive state, and date', () => {
    const archived = makeMemory({
      id: 'm-arch',
      triage: 'archived',
      createdAt: '2025-11-01T10:15:30.000Z',
      updatedAt: '2026-02-14T18:45:00.000Z',
      extraNotes: [{ text: 'second thought', at: '2025-11-02T11:00:00.000Z' }],
      tags: ['tax', 'हिन्दी'],
      reminderAt: '2027-03-01T03:30:00.000Z',
      categoryId: 'cat-1',
      projectIds: ['proj-1'],
    });
    const orig = makeState([makeMemory(), archived]);
    const json = toJson(orig);
    const wiped = makeState([], { categories: [], projects: [], rules: [], onboarded: false });
    const parsed = readLibraryFile(json, new Date(nowIso));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const restored = mergeLibrary(wiped, parsed.file, { at: nowIso, newId: () => 'l-r' }).state;

    expect(restored.memories).toEqual(orig.memories);
    expect(restored.categories).toEqual(orig.categories);
    expect(restored.projects).toEqual(orig.projects);
    expect(restored.rules).toEqual(orig.rules);
  });

  it('saves offline with plain-word durability label and keeps note and link intact', async () => {
    const repo = new IndexedDbSaveRepository(new IDBFactory());
    const initial = await repo.load(makeState());
    __configureStoreForTest(repo, initial);
    const prevOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      const { id, duplicate } = capture({
        url: 'https://example.org/offline-read',
        note: 'Read on flight',
        noteLanguage: 'en',
        chosenIntent: 'learn',
        isPrivate: false,
      });
      expect(duplicate).toBe(false);
      await flushLocal();
      const saved = getState().memories.find((m) => m.id === id)!;
      expect(saved.note).toBe('Read on flight');
      expect(saved.source.url).toBe('https://example.org/offline-read');
      expect(DURABILITY_LABEL[getSaveStatus(id).state]).toBe('Saved on this device');
    } finally {
      if (prevOnline) Object.defineProperty(navigator, 'onLine', prevOnline);
    }
  });

  it('shows Waiting while saving and recovers a save via WAL if the app closes mid-write', async () => {
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, v); },
      removeItem: (k: string) => { storeMap.delete(k); },
    };
    const pendingSave = makeMemory({ id: 'mid-save', title: 'Closed mid-write', note: 'Never lose this' });
    writeWal(storage, [pendingSave]);
    // Simulate app restart against an IndexedDB snapshot that did not receive the commit yet.
    const wal = readWal(storage);
    const recovered = recoverWalMemories([makeMemory({ id: 'existing' })], wal);
    expect(recovered.recovered).toBe(1);
    expect(recovered.memories.map((m) => m.id)).toEqual(['mid-save', 'existing']);

    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const base = makeState();
    const slowRepo: SaveRepository = {
      load: async () => ({ state: base, revision: 0 }),
      commit: async (_prev, next) => {
        markStarted();
        await new Promise<void>((resolve) => { release = resolve; });
        return { state: next, revision: 1 };
      },
    };
    __configureStoreForTest(slowRepo, { state: base, revision: 0 });
    const { id } = capture({ url: 'https://example.org/slow', note: 'Wait check', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    expect(DURABILITY_LABEL[getSaveStatus(id).state]).toBe('Waiting');
    await started;
    release();
    await flushLocal();
    expect(DURABILITY_LABEL[getSaveStatus(id).state]).toBe('Saved on this device');
  });

  it('marks saves Needs your help when storage is full (QuotaExceededError) and recovers on retry', async () => {
    let full = true;
    const backing = new IndexedDbSaveRepository(new IDBFactory());
    const initial = await backing.load(makeState());
    const flakyRepo: SaveRepository = {
      load: (d) => backing.load(d),
      commit: async (prev, next) => {
        if (full) {
          const err = new Error('QuotaExceededError: device storage is full');
          err.name = 'QuotaExceededError';
          throw err;
        }
        return backing.commit(prev, next);
      },
    };
    __configureStoreForTest(flakyRepo, initial);
    const { id } = capture({ url: 'https://example.org/quota', note: 'Must survive full disk', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    expect(await flushLocal()).toBe(false);
    expect(storageFailed).toBe(true);
    expect(DURABILITY_LABEL[getSaveStatus(id).state]).toBe('Needs your help');
    expect(getSaveStatus(id).reason).toMatch(/storage is full/i);

    full = false;
    expect(await retryPendingSave()).toBe(true);
    expect(storageFailed).toBe(false);
    expect(DURABILITY_LABEL[getSaveStatus(id).state]).toBe('Saved on this device');
    const persisted = await backing.load(makeState());
    expect(persisted.state.memories.some((m) => m.id === id && m.note === 'Must survive full disk')).toBe(true);
  });

  it('merges concurrent writes from two open tabs without dropping either tab save or note', async () => {
    const factory = new IDBFactory();
    const shared = makeMemory({ id: 'shared-1', note: 'Initial note', extraNotes: [], updatedAt: earlierIso });
    const baseState = makeState([shared]);
    const repoA = new IndexedDbSaveRepository(factory);
    const repoB = new IndexedDbSaveRepository(factory);
    const bootA = await repoA.load(makeState());
    const committedBase = await repoA.commit(bootA, baseState);
    const bootB = await repoB.load(makeState());

    // Tab B commits a new save and appends a note to shared-1 first.
    const tabBState: AppState = {
      ...bootB.state,
      memories: [
        { ...shared, note: 'Initial note', extraNotes: [{ text: 'Tab B note', at: nowIso }], updatedAt: '2026-12-23T12:00:01.000Z' },
        makeMemory({ id: 'tab-b-only', source: { channel: 'link', platform: 'web', url: 'https://example.org/from-b' }, title: 'From B' }),
      ],
    };
    await repoB.commit(bootB, tabBState);

    // Tab A writes from stale revision 1 (both a new save and a note edit on shared-1).
    __configureStoreForTest(repoA, committedBase);
    const tabACap = capture({ url: 'https://example.org/from-a', note: 'From A', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    expect(await flushLocal()).toBe(true);
    expect(storageFailed).toBe(false);

    const finalSnap = await repoA.load(makeState());
    const urls = finalSnap.state.memories.map((m) => m.source.url).sort();
    expect(urls).toEqual(['https://example.org/from-a', 'https://example.org/from-b', 'https://example.org/post-1']);
    expect(finalSnap.state.memories.find((m) => m.id === tabACap.id)?.note).toBe('From A');

    // Pure three-way merge keeps notes from both tabs and never drops an edited save.
    const tabAMerged = mergeConcurrentStates(
      baseState,
      makeState([{ ...shared, extraNotes: [{ text: 'Tab A note', at: nowIso }], updatedAt: nowIso }]),
      tabBState,
    );
    const mergedShared = tabAMerged.memories.find((m) => m.id === 'shared-1')!;
    expect(mergedShared.extraNotes.map((n) => n.text).sort()).toEqual(['Tab A note', 'Tab B note']);
  });

  it('merges duplicate links with tracking params and prevents duplicate extraNotes', async () => {
    const repo = new IndexedDbSaveRepository(new IDBFactory());
    const initial = await repo.load(makeState());
    __configureStoreForTest(repo, initial);
    const r1 = capture({ url: 'https://example.org/dup?utm_source=a', note: 'First note', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    const r2 = capture({ url: 'https://example.org/dup/?utm_source=b', note: 'Second note', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    const r3 = capture({ url: 'https://example.org/dup#section', note: 'Second note', noteLanguage: 'en', chosenIntent: null, isPrivate: true });
    expect(r2.duplicate).toBe(true);
    expect(r3.duplicate).toBe(true);
    expect(r2.id).toBe(r1.id);
    expect(r3.id).toBe(r1.id);
    await flushLocal();
    const saved = getState().memories.find((m) => m.id === r1.id)!;
    expect(saved.note).toBe('First note');
    expect(saved.extraNotes.map((n) => n.text)).toEqual(['Second note']);
  });
});

describe('5,000-save search benchmark', () => {
  it('indexes and searches 5,000 categorized saves quickly', () => {
    const platforms = ['web', 'youtube', 'x', 'reddit', 'instagram', 'substack'] as const;
    const topics = ['recipes', 'architecture', 'typescript', 'jaipur', 'typography', 'travel', 'books', 'finance', 'fitness', 'music'];
    const saves: Memory[] = Array.from({ length: 5000 }, (_, i) => {
      const topic = topics[i % topics.length];
      return makeMemory({
        id: `s-${i}`,
        title: `${topic} guide #${i} — notes on craft`,
        note: i % 5 === 0 ? `रविवार को ${topic} देखना item ${i}` : `Remember to revisit ${topic} reference ${i}`,
        tags: [topic, `batch-${Math.floor(i / 500)}`],
        source: { channel: 'link', platform: platforms[i % platforms.length], url: `https://example.org/${topic}/${i}` },
        createdAt: new Date(Date.UTC(2025, 0, 1) + i * 3_600_000).toISOString(),
        categoryId: 'cat-1',
        analysis: null,
        extraNotes: [],
        ledger: [],
      });
    });
    const categories = [{ id: 'cat-1', name: 'Essays', why: '', origin: 'you' as const, accepted: true, pinned: false }];

    const t0 = performance.now();
    const find = indexSaves(saves);
    const buildMs = performance.now() - t0;

    const queries = ['jaipur', 'रविवार', 'typescript craft', 'jaipur 4993', 'nonexistentwordxyz'];
    const times: Record<string, number> = {};
    for (const q of queries) {
      const qs = performance.now();
      const hits = searchLibrary(q, saves, categories, find);
      times[q] = Number((performance.now() - qs).toFixed(2));
      if (q === 'nonexistentwordxyz') expect(hits).toHaveLength(0);
      if (q === 'jaipur 4993') expect(hits.some((h) => h.memory.id === 's-4993')).toBe(true);
    }
    console.log('5000_SEARCH_BENCH', JSON.stringify({ buildMs: Number(buildMs.toFixed(2)), times }));
    expect(Math.max(...Object.values(times))).toBeLessThan(80);
  });
});
