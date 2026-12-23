import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { domainOf, filtersOn, kindOf, NO_FILTERS, parsePlatform, platformSaves, platformSummary, statusOf, subFilters } from '../src/lib/platforms';
import type { Memory } from '../src/store/types';

// Synthetic memories only.
let n = 0;
const memory = (patch: Partial<Memory> = {}, source: Partial<Memory['source']> = {}): Memory => ({
  id: `m${++n}`, createdAt: '2026-12-20T10:00:00.000Z', title: 'Sample save', sample: false,
  source: { channel: 'link', platform: 'instagram', url: 'https://www.instagram.com/reel/SAMPLE-a/', ...source },
  mediaKind: 'none', note: null, extraNotes: [], noteLanguage: 'en', chosenIntent: null, private: false,
  status: 'ready', sourceNow: 'unsupported', analysis: null, categoryId: null, categoryPinned: false, projectIds: [], momentPins: [], ledger: [], triage: 'kept', ...patch,
});

describe('where a save belongs inside its platform', () => {
  it('reads Instagram reels and posts from the link, then the media kind, and never guesses beyond that', () => {
    expect(kindOf(memory({}, { url: 'https://www.instagram.com/reel/SAMPLE-a/' }))).toBe('reel');
    expect(kindOf(memory({}, { url: 'https://instagram.com/p/SAMPLE-b' }))).toBe('post');
    expect(kindOf(memory({ mediaKind: 'video' }, { url: undefined }))).toBe('reel');
    expect(kindOf(memory({ mediaKind: 'image' }, { url: 'not a link' }))).toBe('post');
    expect(kindOf(memory({ mediaKind: 'none' }, { url: 'https://www.instagram.com/SAMPLE-profile/' }))).toBe('other');
  });
  it('splits YouTube into videos and Shorts by the link', () => {
    expect(kindOf(memory({}, { platform: 'youtube', url: 'https://www.youtube.com/shorts/SAMPLE' }))).toBe('short');
    expect(kindOf(memory({}, { platform: 'youtube', url: 'https://www.youtube.com/watch?v=SAMPLE' }))).toBe('video');
    expect(kindOf(memory({}, { platform: 'youtube', url: 'https://youtu.be/SAMPLE' }))).toBe('video');
    expect(kindOf(memory({ mediaKind: 'video' }, { platform: 'youtube', url: 'https://www.youtube.com/@SAMPLE' }))).toBe('other');
  });
  it('groups web pages by site and uploads by media kind', () => {
    expect(kindOf(memory({}, { platform: 'web', url: 'https://www.example.com/a' }))).toBe('example.com');
    expect(kindOf(memory({}, { platform: 'web', url: 'javascript:alert(1)' }))).toBe('other');
    expect(kindOf(memory({ mediaKind: 'image' }, { platform: 'upload', url: undefined }))).toBe('image');
  });
  it('reads a domain only from http and https links', () => {
    expect(domainOf('https://www.Example.com/x')).toBe('example.com');
    expect(domainOf('ftp://example.com/x')).toBeNull();
    expect(domainOf(undefined)).toBeNull();
  });
});

describe('sub-filters', () => {
  it('lists only the kinds that hold something, in a fixed order, with counts', () => {
    const ms = [memory({}, { url: 'https://www.instagram.com/p/SAMPLE-1/' }), memory(), memory(), memory({}, { platform: 'youtube', url: 'https://youtu.be/SAMPLE' })];
    expect(subFilters('instagram', ms)).toEqual([
      { id: 'reel', label: 'Reels', count: 2 },
      { id: 'post', label: 'Posts', count: 1 },
    ]);
    expect(subFilters('upload', ms)).toEqual([]);
  });
  it('orders web sites by how many saves they hold, with unreadable links last', () => {
    const web = (url: string) => memory({}, { platform: 'web', url });
    const ms = [web('https://b.example/1'), web('not a link'), web('https://a.example/1'), web('https://b.example/2')];
    expect(subFilters('web', ms).map((f) => [f.id, f.count])).toEqual([
      ['b.example', 2],
      ['a.example', 1],
      ['other', 1],
    ]);
  });
});

describe('the platform view list', () => {
  const ms = [
    memory({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z', note: 'मेरे शब्द' }),
    memory({ id: 'new', createdAt: '2026-12-21T00:00:00.000Z', note: '   ' }),
    memory({ id: 'later', createdAt: '2026-06-01T00:00:00.000Z', extraNotes: [{ text: 'second thought', at: '2026-06-02T00:00:00.000Z' }], triage: 'archived' }),
    memory({ id: 'inbox', createdAt: '2026-07-01T00:00:00.000Z', triage: 'inbox' }, { url: 'https://www.instagram.com/p/SAMPLE-x/' }),
    memory({ id: 'yt' }, { platform: 'youtube', url: 'https://youtu.be/SAMPLE' }),
  ];
  it('shows only that platform, newest first by default, oldest first on request', () => {
    expect(platformSaves(ms, 'instagram').map((m) => m.id)).toEqual(['new', 'inbox', 'later', 'old']);
    expect(platformSaves(ms, 'instagram', { ...NO_FILTERS, order: 'oldest' }).map((m) => m.id)).toEqual(['old', 'later', 'inbox', 'new']);
  });
  it('filters by kind, triage status and the user\'s own words (a blank note is not words)', () => {
    expect(platformSaves(ms, 'instagram', { ...NO_FILTERS, kind: 'post' }).map((m) => m.id)).toEqual(['inbox']);
    expect(platformSaves(ms, 'instagram', { ...NO_FILTERS, status: 'archived' }).map((m) => m.id)).toEqual(['later']);
    expect(platformSaves(ms, 'instagram', { ...NO_FILTERS, status: 'inbox' }).map((m) => m.id)).toEqual(['inbox']);
    expect(platformSaves(ms, 'instagram', { ...NO_FILTERS, noteOnly: true }).map((m) => m.id)).toEqual(['later', 'old']);
    expect(filtersOn(NO_FILTERS)).toBe(false);
    expect(filtersOn({ ...NO_FILTERS, order: 'oldest' })).toBe(false);
    expect(filtersOn({ ...NO_FILTERS, noteOnly: true })).toBe(true);
  });
  it('reads status the same way the Inbox does for saves made before triage existed', () => {
    expect(statusOf(memory({ triage: undefined }))).toBe('inbox');
    expect(statusOf(memory({ triage: undefined, categoryId: 'c1' }))).toBe('kept');
    expect(statusOf(memory({ triage: undefined, sample: true }))).toBe('kept');
  });
  it('never changes the saves it lists', () => {
    const before = JSON.stringify(ms);
    platformSaves(ms, 'instagram', { kind: 'reel', status: 'any', noteOnly: true, order: 'oldest' });
    subFilters('instagram', ms);
    expect(JSON.stringify(ms)).toBe(before);
  });
  it('summarises only platforms that hold saves, in a fixed order', () => {
    expect(platformSummary(ms)).toEqual([
      { platform: 'instagram', label: 'Instagram', count: 4 },
      { platform: 'youtube', label: 'YouTube', count: 1 },
    ]);
    expect(parsePlatform('instagram')).toBe('instagram');
    expect(parsePlatform('tiktok')).toBe('tiktok');
    expect(parsePlatform('unknown')).toBeNull();
    expect(parsePlatform(undefined)).toBeNull();
  });
});

describe('platform colours', () => {
  // White text sits on the platform band, in both themes, so each colour must give at least 4.5:1 against white.
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const css = readFileSync(new URL('../src/styles/theme.css', import.meta.url), 'utf8');
  const colours = [...css.matchAll(/--source-([a-z]+): (#[0-9a-f]{6});/g)].map((x) => [x[1], x[2]] as const);
  it('defines theme tokens for the source bands', () => {
    expect(colours.map((c) => c[0]).sort()).toEqual(['social', 'upload', 'video', 'web']);
  });
  it.each(colours)('%s band passes 4.5:1 with white text', (_p, hex) => {
    expect((1 + 0.05) / (lum(hex) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
