import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUSTOM_TITLE } from '../src/lib/customTitle';
import { indexSaves, searchLibrary } from '../src/lib/saveSearch';
import { mergeConcurrentStates } from '../src/store/concurrency';
import { readWal, recoverWalMemories, WAL_KEY } from '../src/store/durability';
import { IndexedDbSaveRepository, type SaveRepository } from '../src/store/repository';
import { __configureStoreForTest, capture, deleteAll, deleteMemory, flushLocal, getDurabilitySummary, getSaveStatus, getState, hasUnsavedChanges, retryPendingSave, storageFailed } from '../src/store/store';
import type { AppState, Memory, Rule } from '../src/store/types';

const T0 = '2026-12-01T08:00:00.000Z';
const T1 = '2026-12-02T08:00:00.000Z';
const T2 = '2026-12-03T08:00:00.000Z';

const save = (id: string, patch: Partial<Memory> = {}): Memory => ({
  id, createdAt: T0, updatedAt: T0, title: `Title ${id}`, sample: false,
  source: { channel: 'link', platform: 'web', url: `https://example.org/${id}` },
  mediaKind: 'none', note: `Note ${id}`, extraNotes: [], noteLanguage: 'en', chosenIntent: null, private: false,
  status: 'ready', sourceNow: 'unsupported', analysis: null, categoryId: null, categoryPinned: false,
  projectIds: [], momentPins: [], reminderAt: null, tags: [], ledger: [], ...patch,
});
const library = (memories: Memory[] = [], patch: Partial<AppState> = {}): AppState => ({
  version: 2, onboarded: true, memories, categories: [], projects: [], rules: [], waitlist: [],
  settings: { features: { duplicates: true }, noteLanguage: 'en', retentionDays: 0, view: 'grid', provider: 'mock' }, ...patch,
});
const link = (path: string, isPrivate = true) => ({ url: `https://example.org/${path}`, note: `Note ${path}`, noteLanguage: 'en' as const, chosenIntent: null, isPrivate });

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}
const journalText = (storage: ReturnType<typeof fakeStorage>) => [...storage.map].filter(([k]) => k.startsWith(WAL_KEY)).map(([, v]) => v).join('');

/** A device whose storage can be switched full and back. */
async function fullDevice(initial: AppState) {
  const backing = new IndexedDbSaveRepository(new IDBFactory());
  const first = await backing.commit(await backing.load(library()), initial);
  const device = { full: true, backing };
  const repo: SaveRepository = {
    load: (d) => backing.load(d),
    commit: async (prev, next) => {
      if (device.full) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      return backing.commit(prev, next);
    },
  };
  __configureStoreForTest(repo, first);
  return device;
}

afterEach(() => vi.unstubAllGlobals());

describe('journal recovery', () => {
  it('puts a recovered edit on its own save when a new save is recovered with it', () => {
    const existing = [save('a'), save('b'), save('c')];
    const edited = save('b', { updatedAt: T1, tags: ['edited'] });
    const { memories, recovered } = recoverWalMemories(existing, [save('new', { updatedAt: T1 }), edited]);
    expect(recovered).toBe(2);
    expect(memories.map((m) => m.id)).toEqual(['new', 'a', 'b', 'c']);
    expect(memories.map((m) => m.note)).toEqual(['Note new', 'Note a', 'Note b', 'Note c']);
    expect(memories[2].tags).toEqual(['edited']);
  });

  it('keeps recovered new saves in their order', () => {
    const { memories } = recoverWalMemories([save('old')], [save('n1'), save('n2')]);
    expect(memories.map((m) => m.id)).toEqual(['n1', 'n2', 'old']);
  });

  it('does not bring back a save that was deleted while storage was full', async () => {
    const storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    await fullDevice(library([save('kept')]));
    const { id } = capture(link('unwanted'));
    await flushLocal();
    expect(readWal(storage).map((m) => m.id)).toEqual([id]);
    deleteMemory(id);
    await flushLocal();
    expect(readWal(storage)).toEqual([]);
  });

  it('leaves no words in the journal after Delete everything, even when storage is full', async () => {
    const storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    await fullDevice(library());
    capture(link('secret'));
    await flushLocal();
    expect(journalText(storage)).toContain('Note secret');
    deleteAll();
    await flushLocal();
    expect(journalText(storage)).not.toContain('Note secret');
  });

  it("does not clear another tab's journal when this tab saves", async () => {
    const storage = fakeStorage();
    storage.map.set(`${WAL_KEY}.other-tab`, JSON.stringify({ version: 1, savedAt: T1, memories: [save('theirs')] }));
    vi.stubGlobal('localStorage', storage);
    const repo = new IndexedDbSaveRepository(new IDBFactory());
    __configureStoreForTest(repo, await repo.load(library()));
    capture(link('mine'));
    expect(await flushLocal()).toBe(true);
    expect(readWal(storage).map((m) => m.id)).toEqual(['theirs']);
  });
});

describe('two open tabs', () => {
  it("keeps the other tab's save when several writes are queued behind the conflict", async () => {
    const factory = new IDBFactory();
    const tabA = new IndexedDbSaveRepository(factory);
    const tabB = new IndexedDbSaveRepository(factory);
    const base = await tabA.commit(await tabA.load(library()), library([save('shared')]));
    await tabB.commit(await tabB.load(library()), library([save('from-b'), save('shared')]));

    __configureStoreForTest(tabA, base);
    capture(link('a-1'));
    capture(link('a-2'));
    expect(await flushLocal()).toBe(true);

    const stored = await tabA.load(library());
    expect(stored.state.memories.map((m) => m.source.url).sort()).toEqual(['a-1', 'a-2', 'from-b', 'shared'].map((p) => `https://example.org/${p}`));
    expect(getState().memories).toHaveLength(4);
  });

  it('honours a rule deleted here and a rename made in the other tab', () => {
    const rule: Rule = { id: 'r1', text: 'x', keyword: 'x', targetKind: 'category', targetId: 'c1', createdAt: T0 };
    const cat = { id: 'c1', name: 'Old name', why: '', origin: 'you' as const, accepted: true, pinned: false };
    const base = library([], { rules: [rule], categories: [cat] });
    const merged = mergeConcurrentStates(base, library([], { rules: [], categories: [cat] }), library([], { rules: [rule], categories: [{ ...cat, name: 'New name' }] }));
    expect(merged.rules).toEqual([]);
    expect(merged.categories.map((c) => c.name)).toEqual(['New name']);
  });

  it('does not fold two saves of one link together when duplicate detection is off, or when both were already here', () => {
    const twice = [save('one', { source: { channel: 'link', platform: 'web', url: 'https://example.org/same' } }), save('two', { source: { channel: 'link', platform: 'web', url: 'https://example.org/same' } })];
    const merged = mergeConcurrentStates(library(twice), library(twice), library([...twice, save('b')]));
    expect(merged.memories.map((m) => m.id).sort()).toEqual(['b', 'one', 'two']);

    const off = { settings: { ...library().settings, features: { duplicates: false } } };
    const apart = mergeConcurrentStates(library([], off), library([twice[0]], off), library([twice[1]], off));
    expect(apart.memories.map((m) => m.id).sort()).toEqual(['one', 'two']);
  });

  it('keeps edits to different parts of one save, whichever tab wrote last', () => {
    const base = save('s', { categoryId: 'c0' });
    const mine = save('s', { categoryId: 'c0', updatedAt: T2, lastOpenedAt: T2, momentPins: [{ id: 'p1', from: 1, to: 2, label: 'Mine' }] });
    const theirs = save('s', { categoryId: 'c9', updatedAt: T1, reminderAt: T2, momentPins: [{ id: 'p2', from: 3, to: 4, label: 'Theirs' }] });
    const [m] = mergeConcurrentStates(library([base]), library([mine]), library([theirs])).memories;
    expect(m.categoryId).toBe('c9');
    expect(m.reminderAt).toBe(T2);
    expect(m.lastOpenedAt).toBe(T2);
    expect(m.momentPins.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
  });
});

it('keeps a title typed in one tab when the other tab filled one in from the page later', () => {
  const typed = save('s', { title: 'My title', updatedAt: T1, ledger: [{ id: 'l1', at: T1, actor: 'you', what: CUSTOM_TITLE }] });
  const refreshed = save('s', { title: 'Page title', updatedAt: T2 });
  expect(mergeConcurrentStates(library([save('s')]), library([refreshed]), library([typed])).memories[0].title).toBe('My title');
});

describe('the state shown for each save is true', () => {
  it('says only the unsaved save needs help when storage fills up', async () => {
    const device = await fullDevice(library([save('old-1'), save('old-2')]));
    const { id } = capture(link('new'));
    await flushLocal();
    expect(storageFailed).toBe(true);
    expect(getSaveStatus(id).state).toBe('needs_help');
    expect(getSaveStatus('old-1').state).toBe('saved');
    expect(getDurabilitySummary()).toEqual({ saved: 2, waiting: 0, needsHelp: 1 });
    device.full = false;
    expect(await retryPendingSave()).toBe(true);
    expect(getDurabilitySummary()).toEqual({ saved: 3, waiting: 0, needsHelp: 0 });
  });

  it('stops warning about unsaved work once the failed save was deleted and storage works again', async () => {
    const device = await fullDevice(library());
    const { id } = capture(link('gone'));
    await flushLocal();
    deleteMemory(id);
    device.full = false;
    expect(await retryPendingSave()).toBe(true);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('Retry opens storage again when it could not be opened at the start, and keeps both libraries', async () => {
    const storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    const backing = new IndexedDbSaveRepository(new IDBFactory());
    await backing.commit(await backing.load(library()), library([save('on-disk')]));
    let blocked = true;
    const repo: SaveRepository = {
      load: async (d) => { if (blocked) throw new Error('blocked'); return backing.load(d); },
      commit: (p, n) => backing.commit(p, n),
    };
    __configureStoreForTest(repo, undefined, library());
    const { id } = capture(link('while-blocked'));
    expect(getSaveStatus(id).state).toBe('needs_help');
    expect(readWal(storage).map((m) => m.id)).toEqual([id]);
    expect(await retryPendingSave()).toBe(false);
    blocked = false;
    expect(await retryPendingSave()).toBe(true);
    const stored = await backing.load(library());
    expect(stored.state.memories.map((m) => m.id).sort()).toEqual([id, 'on-disk'].sort());
    expect(getSaveStatus(id).state).toBe('saved');
    expect(readWal(storage)).toEqual([]);
  });
});

describe('search still finds what it found before', () => {
  const find = (q: string, memories: Memory[]) => searchLibrary(q, memories, [], indexSaves(memories)).map((h) => h.memory.id);

  it('matches "laal shirt" to a note that says red shirt on a save that was never analysed', () => {
    const reel = save('reel', { source: { channel: 'link', platform: 'instagram', url: 'https://www.instagram.com/reel/abc/' }, title: 'instagram.com', note: 'red shirt dance', chosenIntent: 'try' });
    expect(find('laal shirt', [reel, save('other')])).toEqual(['reel']);
  });

  it('still offers a save when one remembered word is wrong', () => {
    const reel = save('reel', { note: 'red shirt dance', chosenIntent: 'try' });
    expect(find('laal shirt wedding', [reel, save('other')])).toEqual(['reel']);
  });

  it('matches a price typed with a comma when the note also has a rupee sign or Hindi', () => {
    expect(find('10,000', [save('sofa', { note: 'सोफा ₹10,000 में' })])).toEqual(['sofa']);
  });
});
