import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AppState, Memory } from '../src/store/types';

const START = Date.parse('2026-12-01T00:00:00.000Z');
const DAY = 86_400_000;
const fixtureFrame = 'data:image/png;base64,c3ludGhldGlj';
const memory = (patch: Partial<Memory> = {}): Memory => ({
  id: 'fixture', title: 'Synthetic link', createdAt: new Date(START).toISOString(),
  note: 'परीक्षण नोट', extraNotes: [], noteLanguage: 'hi', source: { channel: 'upload', platform: 'upload' },
  private: true, mediaKind: 'image', sample: false, chosenIntent: null, status: 'ready', sourceNow: 'user_provided',
  analysis: null, categoryId: null, categoryPinned: false, projectIds: [], momentPins: [], ledger: [], ...patch,
});
const library = (memories: Memory[] = []): AppState => ({
  version: 2, onboarded: true, memories, categories: [], projects: [], rules: [], waitlist: [],
  settings: { noteLanguage: 'hi', provider: 'mock', view: 'list', retentionDays: 1, features: { duplicates: true } },
});
const storage = () => {
  const values = new Map<string, string>();
  return {
    values, get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
};
const rawSave = (factory: IDBFactory, id: string): Promise<Memory | undefined> => new Promise((resolve, reject) => {
  const opening = factory.open('neophi-library');
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const db = opening.result;
    const read = db.transaction('saves').objectStore('saves').get(id);
    read.onsuccess = () => { db.close(); resolve(read.result); };
    read.onerror = () => { db.close(); reject(read.error); };
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});
const clock = () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(START);
};

describe('bounded data retention', () => {
  it.each([1, 7])('purges a %s-day thumbnail in IndexedDB and stale journals with the app open at the deadline', async days => {
    clock();
    const local = storage();
    const factory = new IDBFactory();
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('indexedDB', factory);
    vi.stubGlobal('localStorage', local);
    const { IndexedDbSaveRepository } = await import("../src/store/repository");
    const base = new IndexedDbSaveRepository(factory);
    const item = memory({ thumb: fixtureFrame, thumbExpiresAt: new Date(START + days * DAY).toISOString() });
    await base.commit(await base.load(library()), library([item]));
    const app = await import('../src/store/store');
    await app.startStorage();
    expect((await base.load(library())).state.memories[0].thumb).toBe(fixtureFrame);
    local.setItem('neophi.wal.v1.stale', JSON.stringify({ version: 1, savedAt: item.createdAt, memories: [item] }));
    await vi.advanceTimersByTimeAsync(days * DAY - 1);
    expect((await base.load(library())).state.memories[0].thumb).toBe(fixtureFrame);
    await vi.advanceTimersByTimeAsync(1);
    await app.flushLocal();
    expect((await base.load(library())).state.memories[0]).toMatchObject({ note: item.note });
    expect((await rawSave(factory, item.id))?.thumb).toBeUndefined();
    expect([...local.values.values()].join('')).not.toContain(fixtureFrame);
  });

  it('deletes a saved record and its WAL payload even against another tab’s newer edit', async () => {
    clock();
    const local = storage();
    const factory = new IDBFactory();
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('indexedDB', factory);
    const { IndexedDbSaveRepository } = await import("../src/store/repository");
    const a = new IndexedDbSaveRepository(factory);
    const b = new IndexedDbSaveRepository(factory);
    const item = memory({ thumb: fixtureFrame, analysis: null });
    const start = await a.commit(await a.load(library()), library([item]));
    const newer = memory({ note: 'Unsaved words from another tab', thumb: fixtureFrame });
    await b.commit(start, library([newer]));
    local.setItem('neophi.wal.v1.other', JSON.stringify({ version: 1, savedAt: item.createdAt, memories: [newer] }));
    const app = await import('../src/store/store');
    app.__configureStoreForTest(a, start);
    app.deleteMemory(item.id);
    expect(await app.flushLocal()).toBe(true);
    expect((await b.load(library())).state.memories).toEqual([]);
    expect(await rawSave(factory, item.id)).toBeUndefined();
    expect([...local.values.values()].join('')).not.toContain(newer.note);
    // Simulate a stale tab journaling again and then closing before a later app launch.
    local.setItem('neophi.wal.v1.other', JSON.stringify({ version: 1, savedAt: item.createdAt, memories: [newer] }));
    vi.resetModules();
    const restarted = await import('../src/store/store');
    await restarted.startStorage();
    await restarted.flushLocal();
    expect(restarted.getState().memories).toEqual([]);
    expect([...local.values.values()].join('')).not.toContain(newer.note);
  });

  it('persists queue expiry at exactly 24 hours even without a queue read or a second write', async () => {
    clock();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neophi-expiry-'));
    let server: Server | undefined;
    try {
      const old = { id: 'test-first', mid: 'first', kind: 'ig_post', receivedAt: new Date(START).toISOString(),
        permalink: 'https://www.instagram.com/p/example/', note: 'Unclaimed test words', taken: false };
      const recent = { ...old, id: 'test-next', mid: 'next', receivedAt: new Date(START + 10_000).toISOString(),
        note: 'Later test words' };
      const file = path.join(dir, 'inbox.json');
      await fs.writeFile(file, JSON.stringify([old, recent]));
      vi.stubEnv('NEOPHI_DATA', dir);
      vi.stubEnv('NEOPHI_NO_LISTEN', '1');
      // @ts-expect-error plain JavaScript module
      server = (await import('../server/index.mjs')).server;
      await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
      await vi.advanceTimersByTimeAsync(DAY - 1);
      expect(await fs.readFile(file, 'utf8')).toContain(old.note);
      await vi.advanceTimersByTimeAsync(1);
      expect(JSON.parse(await fs.readFile(file, 'utf8')).map((item: { id: string }) => item.id)).toEqual([recent.id]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([]);
    } finally {
      if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
