import { beforeEach, describe, expect, it } from 'vitest';
import { toJson } from '../src/lib/exporting';
import { mergeLibrary, readLibraryFile, restoreMessage, type LibraryFile } from '../src/lib/restore';
import { addCategory, addOwnNote, capture, deleteAll, getState, moveMemory, restoreLibrary, seedSamples, setReminder, setTags } from '../src/store/store';
import type { AppState, Memory } from '../src/store/types';

// Invented saves only. Links use reserved example domains.
const now = new Date('2026-12-23T10:00:00.000Z');
const createdAt = '2026-01-01T00:00:00.000Z';
const words = '  रविवार को देखना, "later"\nsecond line  ';
const memory = (patch: Partial<Memory> = {}): Memory => ({
  id: 'one', title: 'Pantry soup', createdAt, updatedAt: createdAt, note: words, tags: ['weekend'],
  source: { channel: 'link', platform: 'web', url: 'https://example.org/recipes/342' },
  sample: false, mediaKind: 'none', extraNotes: [], noteLanguage: 'hi', chosenIntent: 'try', private: false,
  analysis: null, status: 'ready', sourceNow: 'unsupported', categoryId: null, categoryPinned: false,
  projectIds: [], momentPins: [], ledger: [], ...patch,
});
const library = (patch: Partial<AppState> = {}): AppState => ({
  version: 2, onboarded: true, memories: [], categories: [], projects: [], rules: [], waitlist: [],
  settings: { noteLanguage: 'hi', provider: 'mock', view: 'list', retentionDays: 0, features: { duplicates: true } }, ...patch,
});
const read = (value: unknown): LibraryFile => {
  const result = readLibraryFile(typeof value === 'string' ? value : JSON.stringify(value), now);
  if (!result.ok) throw new Error(result.reason);
  return result.file;
};
let n = 0;
const stamp = { at: now.toISOString(), newId: () => `l-${n++}` };
const merge = (here: AppState, file: AppState) => mergeLibrary(here, read(toJson(file)), stamp);

describe('a whole library survives export, reset and restore', () => {
  beforeEach(() => deleteAll());

  it('brings back every save, category and project exactly', () => {
    seedSamples('all');
    const { id } = capture({ url: 'https://example.org/trek', note: words, noteLanguage: 'hi', chosenIntent: 'go_there', isPrivate: true, createdAt });
    addOwnNote(id, 'दूसरी बात');
    setTags(id, 'पहाड़, trek');
    setReminder(id, '2027-01-05T04:00:00.000Z');
    moveMemory(id, addCategory('Treks'));
    const before = JSON.parse(toJson(getState()));
    deleteAll();
    expect(getState().memories).toEqual([]);

    const merged = restoreLibrary(read(before));
    const after = JSON.parse(toJson(getState()));
    expect(merged.added).toBe(before.memories.length);
    expect(after.memories).toEqual(before.memories);
    expect(after.categories).toEqual(before.categories);
    expect(after.projects).toEqual(before.projects);
    expect(after.onboarded).toBe(true);
  });

  it('changes nothing when the same file is restored twice', () => {
    capture({ url: 'https://example.org/trek', note: words, noteLanguage: 'hi', chosenIntent: null, isPrivate: true, createdAt });
    const file = read(toJson(getState()));
    const before = toJson(getState());
    const merged = restoreLibrary(file);
    expect([merged.added, merged.already, merged.wordsAdded]).toEqual([0, 1, 0]);
    expect(toJson(getState())).toBe(before);
    expect(restoreMessage({ ok: true, file }, merged)).toBe('There were no new saves in that file. 1 save already here was left in place.');
  });
});

describe('the library on this phone always wins', () => {
  it('keeps the current save and adds only the words it does not have', () => {
    const here = library({ memories: [memory({ id: 'phone', title: 'My title', note: 'mine', extraNotes: [{ text: 'shared', at: createdAt }] })] });
    const file = library({ memories: [memory({ id: 'file', title: 'Other title', note: words, extraNotes: [{ text: 'shared', at: createdAt }] })] });
    const merged = merge(here, file);
    expect(merged).toMatchObject({ added: 0, already: 1, wordsAdded: 1 });
    expect(merged.state.memories).toHaveLength(1);
    expect(merged.state.memories[0]).toMatchObject({ id: 'phone', title: 'My title', note: 'mine', extraNotes: [{ text: 'shared' }, { text: words, at: createdAt }] });
    expect(merged.state.memories[0].ledger.at(-1)?.what).toMatch(/nothing was replaced/);
  });

  it('uses the words in the file as the note when this phone has none', () => {
    const merged = merge(library({ memories: [memory({ note: null })] }), library({ memories: [memory()] }));
    expect(merged.state.memories[0].note).toBe(words);
    expect(merged.state.memories[0].extraNotes).toEqual([]);
  });

  it('never moves private words onto a save that AI may read', () => {
    const here = library({ memories: [memory({ id: 'phone', note: null, description: 'Public text' })] });
    const merged = merge(here, library({ memories: [memory({ private: true })] }));
    expect(merged.state.memories[0]).toMatchObject({ id: 'phone', note: words, private: true, analysis: null });
    expect(merged.state.memories[0].description).toBeUndefined();
  });

  it('leaves settings alone and joins groups that have the same name', () => {
    const group = { why: '', origin: 'you', accepted: true, pinned: false } as const;
    const here = library({ categories: [{ id: 'c-here', name: 'Food', ...group }] });
    const file = library({
      memories: [memory({ categoryId: 'c-file', projectIds: ['p-file', 'p-missing'] })],
      categories: [{ id: 'c-file', name: 'food', ...group }],
      projects: [{ id: 'p-file', name: 'Goa', goal: '', outcome: 'itinerary', sample: false }],
      rules: [
        { id: 'r1', text: 'soup goes to food', keyword: 'soup', targetKind: 'category', targetId: 'c-file', createdAt },
        { id: 'r2', text: 'x goes nowhere', keyword: 'x', targetKind: 'category', targetId: 'gone', createdAt },
      ],
      settings: { ...library().settings, provider: 'gemini', noteLanguage: 'en' },
    });
    const { state } = merge(here, file);
    expect(state.settings).toEqual(here.settings);
    expect(state.categories.map((c) => c.id)).toEqual(['c-here']);
    expect(state.memories[0]).toMatchObject({ categoryId: 'c-here', projectIds: ['p-file'] });
    expect(state.rules.map((r) => [r.id, r.targetId])).toEqual([['r1', 'c-here']]);
  });
});

describe('the file is checked, not trusted', () => {
  it('refuses other files without changing anything', () => {
    for (const [raw, reason] of [['not json', 'not-json'], ['[]', 'not-ours'], ['{"saved_saved_media":[]}', 'not-ours'], ['{"version":3,"memories":[]}', 'newer']] as const) {
      const result = readLibraryFile(raw, now);
      expect(result).toEqual({ ok: false, reason });
      expect(restoreMessage(result)).toMatch(/Nothing was changed/);
    }
  });

  it('skips saves it cannot read and says how many', () => {
    const file = read({ version: 2, memories: [memory(), null, { ...memory({ id: 'two' }), note: 7 }, { ...memory({ id: 'three' }), createdAt: 'soon' }, memory()] });
    expect(file.memories.map((m) => m.id)).toEqual(['one']);
    expect(file.unreadable).toBe(4);
    expect(restoreMessage({ ok: true, file }, mergeLibrary(library(), file, stamp))).toBe('1 save brought back. 4 saves in the file could not be read and were skipped.');
  });

  it('drops unsafe links, pictures and key frames past their date', () => {
    const [m] = read(library({ memories: [memory({
      source: { channel: 'link', platform: 'web', url: 'javascript:alert(1)' },
      imageUrl: 'http://example.org/a.png', thumb: 'https://example.org/track.png',
    })] })).memories;
    expect([m.source.url, m.imageUrl, m.thumb]).toEqual([undefined, undefined, undefined]);
    const thumb = 'data:image/jpeg;base64,AAAA';
    const kept = read(library({ memories: [memory({ thumb, thumbExpiresAt: '2026-12-24T00:00:00.000Z' })] })).memories[0];
    const gone = read(library({ memories: [memory({ thumb, thumbExpiresAt: '2026-12-22T00:00:00.000Z' })] })).memories[0];
    expect([kept.thumb, gone.thumb]).toEqual([thumb, undefined]);
  });

  it('keeps the Meta policy even when the file calls the save a sample', () => {
    const [m] = read(library({ memories: [memory({
      sample: true, title: 'Copied caption', description: 'Copied caption',
      source: { channel: 'link', platform: 'web', url: 'https://www.instagram.com/reel/abc', caption: 'Copied caption', author: 'someone' },
    })] })).memories;
    expect(m.sample).toBe(false);
    expect(m.note).toBe(words);
    expect(JSON.stringify(m)).not.toMatch(/Copied caption|someone/);
  });

  it('puts an analysis back through the guard and drops it on a private save', () => {
    const analysis = { explicit_user_intent: 'invented words', source_access_state: 'available', provider: 'mock', inferred_possible_intents: [{ intent: 'Cook it', confidence: 9, origin: 'you', label: 'Your words' }] };
    const raw = { version: 2, memories: [{ ...memory(), analysis }, { ...memory({ id: 'two', private: true }), analysis }] };
    const [open, hidden] = read(raw).memories;
    expect(open.analysis).toMatchObject({ explicit_user_intent: null, inferred_possible_intents: [{ origin: 'ai', label: 'AI suggestion', confidence: 1, uncertain: true }] });
    expect(hidden.analysis).toBeNull();
  });
});
