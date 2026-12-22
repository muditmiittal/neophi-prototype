import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { effectivePlan, featureFlags, hasFeature } from '../src/lib/entitlements';
import { toCsv, toJson } from '../src/lib/exporting';
import { createPreviewFetcher, readOpenGraph, readOEmbed } from '../src/lib/linkPreview';
import { metaEmbedUrl } from '../src/lib/metaEmbed';
import { drainShares } from '../src/lib/nativeShares';
import { indexSaves, searchLibrary } from '../src/lib/saveSearch';
import { extractLink, sharedLink } from '../src/lib/shareTarget';
import { detectPlatform, isWebLink, normaliseUrl, urlIdentity } from '../src/lib/urls';
import { asSave, LEGACY_KEY, migrateLegacy } from '../src/store/migrations';
import { IndexedDbSaveRepository, LibraryConflict } from '../src/store/repository';
import { stubCloudAdapter } from '../src/store/sync';
import type { AppState, Memory } from '../src/store/types';

const createdAt = '2026-01-01T00:00:00.000Z';
const note = '  रविवार को देखना, "later"\nsecond line  ';
const memory = (patch: Partial<Memory> = {}): Memory => ({
  id: 'fixture', title: 'Pantry soup', createdAt, note, tags: ['weekend', 'रेसिपी'],
  source: { channel: 'link', platform: 'web', url: 'https://example.org/recipes/342' },
  sample: false, mediaKind: 'none', extraNotes: [], noteLanguage: 'hi', chosenIntent: null, private: false,
  analysis: null, status: 'ready', sourceNow: 'unsupported', categoryId: null, categoryPinned: false,
  projectIds: ['project-1'], momentPins: [], ledger: [], ...patch,
});
const state = (memories: Memory[] = []): AppState => ({
  version: 2, onboarded: true, memories, categories: [], projects: [], rules: [], waitlist: [],
  settings: { noteLanguage: 'hi', provider: 'mock', view: 'list', retentionDays: 0, features: { duplicates: true } },
});

describe('capture links', () => {
  it.each([
    ['instagram', 'https://www.instagram.com/reel/abc?igsh=a'],
    ['youtube', 'https://youtu.be/sample?si=b'],
    ['x', 'https://mobile.twitter.com/sample/status/123'],
    ['reddit', 'https://redd.it/sample'],
    ['linkedin', 'https://lnkd.in/sample'],
    ['tiktok', 'https://vm.tiktok.com/sample'],
    ['pinterest', 'https://pin.it/sample'],
    ['facebook', 'https://fb.watch/sample'],
    ['whatsapp', 'https://chat.whatsapp.com/Invite'],
    ['medium', 'https://author.medium.com/a-story'],
    ['substack', 'https://writer.substack.com/p/a-story'],
    ['web', 'https://notinstagram.com/path'],
  ] as const)('detects %s by its host', (platform, url) => {
    expect(detectPlatform(url)).toBe(platform);
  });

  it('normalizes tracking, preserves functional parameters, and matches bookmark duplicates', () => {
    expect(normaliseUrl(' HTTPS://WWW.YouTube.COM/watch?v=a&si=b&utm_source=x#t=30 ')).toBe('https://www.youtube.com/watch?v=a#t=30');
    expect(normaliseUrl('https://example.org/app?si=keep#/details')).toBe('https://example.org/app?si=keep#/details');
    expect(urlIdentity('https://example.org/guide/#notes')).toBe('https://example.org/guide');
    expect(urlIdentity('https://example.org/#/route')).not.toBe(urlIdentity('https://example.org/'));
    expect(isWebLink('file:///test')).toBe(false);
    expect(isWebLink('https://name@instagram.com/')).toBe(false);
  });

  it('extracts a forwarded link without using the message as a note', () => {
    const text = 'WhatsApp forward — see (https://example.org/food_(test)).';
    expect(extractLink(text)).toBe('https://example.org/food_(test)');
    expect(sharedLink({ text, url: 'https://youtu.be/first' })).toBe('https://youtu.be/first');
    expect(sharedLink({ text })).toBe('https://example.org/food_(test)');
    expect(extractLink('No links here')).toBeUndefined();
  });

  it('acknowledges native shares only after a durable save', async () => {
    const queue = {
      pending: vi.fn(async () => ({ items: [{ id: 'delivery', url: 'https://example.org/' }] })),
      acknowledge: vi.fn(async () => undefined),
    };
    const save = vi.fn();
    await expect(drainShares(queue, save, async () => false)).resolves.toEqual({ count: 1, persisted: false });
    expect(queue.acknowledge).not.toHaveBeenCalled();
    await expect(drainShares(queue, save, async () => true)).resolves.toEqual({ count: 1, persisted: true });
    expect(save).toHaveBeenCalledWith('https://example.org', { id: 'delivery', url: 'https://example.org/' });
    expect(queue.acknowledge).toHaveBeenCalledWith({ ids: ['delivery'] });
  });
});

describe('local repository', () => {
  it('migrates a legacy library and discards Meta metadata while preserving user content', () => {
    const meta = memory({
      title: 'Remote caption', description: 'Remote description', imageUrl: 'https://images.example.org/copy.jpg',
      source: { platform: 'web', channel: 'share', url: 'https://facebook.com/example/posts/123', caption: 'Remote caption', sharedText: 'Remote text' },
      thumb: 'data:image/jpeg;base64,abc', triage: 'archived',
    });
    const raw = JSON.stringify({ ...state([meta]), version: 1, settings: { features: { duplicates: false } } });
    const migrated = migrateLegacy(raw, state());
    const saved = migrated.memories[0];
    expect(migrated.version).toBe(2);
    expect(migrated.settings.features.duplicates).toBe(false);
    expect(saved).toMatchObject({ title: 'facebook.com', note, thumb: meta.thumb, triage: 'archived' });
    expect(saved.source).toMatchObject({ platform: 'facebook', url: meta.source.url });
    expect(JSON.stringify(saved)).not.toMatch(/Remote|copy.jpg/);
  });

  it('commits migrations, updates and deletes atomically and rejects a stale writer', async () => {
    const factory = new IDBFactory();
    const legacy = new Map([[LEGACY_KEY, JSON.stringify({ ...state([memory()]), version: 1 })]]);
    const storage = { getItem: (key: string) => legacy.get(key) ?? null, removeItem: (key: string) => { legacy.delete(key); } };
    const repository = new IndexedDbSaveRepository(factory, storage);
    const initial = await repository.load(state());
    expect(initial.revision).toBe(1);
    expect(legacy.size).toBe(0);
    const other = new IndexedDbSaveRepository(factory);
    const stale = await other.load(state());
    const tagged = { ...initial.state.memories[0], tags: ['fresh'] };
    const revised = await repository.commit(initial, { ...initial.state, memories: [tagged, memory({ id: 'second' })] });
    await expect(other.commit(stale, state())).rejects.toBeInstanceOf(LibraryConflict);
    expect((await other.load(state())).state.memories.map((m) => m.id)).toEqual(['fixture', 'second']);
    await repository.commit(revised, { ...revised.state, memories: [tagged] });
    const reloaded = await other.load(state());
    expect(reloaded.state.memories).toHaveLength(1);
    expect(asSave(reloaded.state.memories[0])).toMatchObject({ note, tags: ['fresh'], collectionIds: ['project-1'], updatedAt: createdAt });
  });

  it('keeps an unreadable legacy library available for recovery', async () => {
    const removeItem = vi.fn();
    const repository = new IndexedDbSaveRepository(new IDBFactory(), { getItem: () => 'invalid JSON', removeItem });
    await expect(repository.load(state())).rejects.toThrow();
    expect(removeItem).not.toHaveBeenCalled();
  });

  it('keeps the cloud cursor and local updates pending when the adapter is a stub', async () => {
    await expect(stubCloudAdapter.sync({ cursor: 'cursor', upserts: [asSave(memory())], deletedIds: ['id'] })).resolves.toEqual({ status: 'unavailable' });
  });
});

describe('preview metadata', () => {
  const page = 'https://example.org/story';
  const html = `<head><script>const fake = '<meta property="og:title" content="Fake">';</script>
    <meta content="Soup &amp; tea" property="og:title"><meta name="description" content="Good > fine">
    <meta property="og:image" content="/thumb.png">
    <link rel="alternate" type="application/json+oembed" href="/oembed?url=story"></head>`;
  const htmlResponse = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });

  it('reads Open Graph, resolves relative URLs and discovers only same-origin oEmbed', () => {
    expect(readOpenGraph(html, page)).toEqual({
      preview: { title: 'Soup & tea', description: 'Good > fine', imageUrl: 'https://example.org/thumb.png' },
      endpoint: 'https://example.org/oembed?url=story',
    });
    expect(readOpenGraph(html.replace('/oembed?url=story', 'https://another.org/oembed'), page).endpoint).toBeUndefined();
  });

  it('extracts safe metadata from oEmbed without rendering provider HTML', () => {
    expect(readOEmbed({ title: ' One video ', html: '<iframe src="https://untrusted.org"></iframe>', thumbnail_url: 'javascript:void(0)' }, page))
      .toEqual({ title: 'One video', description: undefined, imageUrl: undefined });
  });

  it('reads known oEmbed endpoints when Open Graph is blocked', async () => {
    const transport = vi.fn(async (url: string) => {
      if (url.includes('/oembed?')) return Response.json({ title: 'Video', thumbnail_url: 'https://images.example.org/video.jpg' });
      throw new TypeError('CORS');
    });
    await expect(createPreviewFetcher(transport)('https://youtu.be/abc')).resolves.toMatchObject({ title: 'Video' });
  });

  it('reuses a preview, coalesces requests, expires cache entries and never requests Meta', async () => {
    let time = 100;
    const transport = vi.fn(async () => htmlResponse(html.replace(/<link[^>]+>/, '')));
    const get = createPreviewFetcher(transport, () => time);
    const first = get(page);
    expect(get(page)).toBe(first);
    await expect(first).resolves.toMatchObject({ title: 'Soup & tea' });
    await get(page + '?utm_source=test');
    await get('https://instagram.com/p/example');
    await get('https://fb.watch/example');
    expect(transport).toHaveBeenCalledTimes(1);
    time += 25 * 3_600_000;
    await get(page);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('times out and caches a plain fallback briefly', async () => {
    const transport = vi.fn(() => new Promise<Response>(() => {}));
    const get = createPreviewFetcher(transport, Date.now, 5);
    await expect(get(page)).resolves.toBeNull();
    await expect(get(page)).resolves.toBeNull();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('builds embeds only for supported public Meta permalink shapes', () => {
    expect(metaEmbedUrl('https://www.instagram.com/p/abc')).toEqual({ url: 'https://www.instagram.com/p/abc/embed/', platform: 'Instagram' });
    expect(metaEmbedUrl('https://m.facebook.com/reel/123?tracking=1')?.url).toContain('facebook.com/plugins/video.php?');
    expect(metaEmbedUrl('https://www.facebook.com/person/posts/123')?.url).toContain('facebook.com/plugins/post.php?');
    expect(metaEmbedUrl('https://fb.watch/short')).toBeNull();
  });
});

describe('search, export and entitlements', () => {
  const first = memory();
  const second = memory({ id: 'insta', title: 'Soup', source: { channel: 'link', platform: 'instagram', url: 'https://instagram.com/p/342' } });
  const saves = [first, second];
  const query = indexSaves(saves);
  it('indexes title, exact notes, tags and URL fragments across languages with platform filters', () => {
    for (const term of ['pantr', 'weekend', 'रेसिपी', 'रविवार', 'recipes', '342', 'pantry weekend recipes']) {
      expect(query(term)[0]?.memory.id).toBe('fixture');
    }
    expect(query('soup', 'instagram').map((m) => m.memory.id)).toEqual(['insta']);
    expect(searchLibrary('', saves, [], query, 'web').map((m) => m.memory.id)).toEqual(['fixture']);
    expect(query('soup blueberries')).toEqual([]);
  });

  it('exports all save fields and exact user text in JSON and CSV', () => {
    const source = state([memory({ note: '=SUM(1,2)\nऔर "words"', triage: 'archived', description: 'Summary' })]);
    expect(JSON.parse(toJson(source)).saves[0]).toEqual(asSave(source.memories[0]));
    const output = toCsv(source);
    expect(output).toContain('updated_at,archived,source_status,record_json');
    expect(output).toContain('"\'=SUM(1,2)\nऔर ""words"""');
    expect(output).toContain('"true"');
    expect(output).toContain('"Summary"');
  });

  it('keeps the free library usable and requires both Pro and the flag for cloud sync', () => {
    const pro = { plan: 'pro', validUntil: 10 } as const;
    expect(hasFeature('capture')).toBe(true);
    expect(hasFeature('export')).toBe(true);
    expect(hasFeature('paywall')).toBe(true);
    expect(hasFeature('cloudSync', pro, featureFlags, 5)).toBe(false);
    expect(hasFeature('cloudSync', pro, { ...featureFlags, cloudSync: true }, 5)).toBe(true);
    expect(hasFeature('cloudSync', pro, { ...featureFlags, cloudSync: true }, 10)).toBe(false);
    expect(effectivePlan(pro, 10)).toBe('free');
  });
});
