import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { SearchDock } from '../src/app/SearchDock';
import { SlideTabs } from '../src/app/SlideTabs';
import { SourcePill, SourceRiver } from '../src/app/SourceRiver';
import { CHANNEL_SOURCES, PLATFORM_SOURCES, WEEK_MS, copiesNeeded, matchesSource, shuffled, sourceCounts, usedPlatforms, weekCounts } from '../src/lib/sources';
import type { Memory } from '../src/store/types';

const memory = (id: string, platform: Memory['source']['platform'], channel: Memory['source']['channel'], patch: Partial<Memory> = {}): Memory => ({
  id, createdAt: '2026-11-20T10:00:00.000Z', title: `Synthetic save ${id}`, sample: false, source: { channel, platform },
  mediaKind: 'none', note: null, extraNotes: [], noteLanguage: 'en', chosenIntent: null, private: false,
  status: 'ready', sourceNow: 'unsupported', analysis: null, categoryId: null, categoryPinned: false,
  projectIds: [], momentPins: [], ledger: [], ...patch,
});

const lib = [
  memory('a', 'instagram', 'link'),
  memory('b', 'instagram', 'dm'),
  memory('c', 'instagram', 'import'),
  memory('d', 'youtube', 'share'),
  memory('e', 'upload', 'upload', { private: true }),
];

describe('sources: counted from the library, never estimated', () => {
  it('counts every platform and way in, including zero', () => {
    const c = sourceCounts(lib);
    expect(c.get('platform:instagram')).toBe(3);
    expect(c.get('platform:youtube')).toBe(1);
    expect(c.get('platform:web')).toBe(0);
    expect(c.get('platform:upload')).toBe(1);
    expect(c.get('channel:link')).toBe(1);
    expect(c.get('channel:dm')).toBe(1);
    expect(c.get('channel:share')).toBe(1);
    expect(c.get('channel:import')).toBe(1);
    // Uploads appear once, as a platform: no chip for the upload channel.
    expect(c.has('channel:upload')).toBe(false);
    expect(sourceCounts([]).get('platform:instagram')).toBe(0);
  });

  it('lists only platforms that hold a save, busiest first', () => {
    expect(usedPlatforms(lib).map((x) => [x.def.label, x.count])).toEqual([
      ['Instagram', 3],
      ['YouTube', 1],
      ['Your uploads', 1],
    ]);
  });

  it('filters by platform or by way in', () => {
    expect(lib.filter((m) => matchesSource(m, { kind: 'platform', id: 'instagram' })).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(lib.filter((m) => matchesSource(m, { kind: 'channel', id: 'share' })).map((m) => m.id)).toEqual(['d']);
    expect(lib.filter((m) => matchesSource(m, null))).toHaveLength(lib.length);
  });

  it('defines one chip per real platform and per way in, with no duplicates', () => {
    const ids = [...PLATFORM_SOURCES, ...CHANNEL_SOURCES].map((d) => `${d.key.kind}:${d.key.id}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PLATFORM_SOURCES.map((d) => d.key.id).sort()).toEqual(['instagram', 'upload', 'web', 'youtube']);
  });

  it('shuffles into a permutation of the same chips', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const out = shuffled(PLATFORM_SOURCES, rand);
    expect(out).toHaveLength(PLATFORM_SOURCES.length);
    expect([...out].sort((a, b) => a.label.localeCompare(b.label))).toEqual([...PLATFORM_SOURCES].sort((a, b) => a.label.localeCompare(b.label)));
    expect(PLATFORM_SOURCES[0].label).toBe('Instagram'); // the source list itself is untouched
  });

  it('asks for enough marquee copies to cover the viewport while sliding one copy', () => {
    expect(copiesNeeded(1000, 600)).toBe(3);
    expect(copiesNeeded(390, 600)).toBe(2);
    expect(copiesNeeded(1440, 300)).toBe(6);
    expect(copiesNeeded(0, 0)).toBe(2);
    for (const [vw, sw] of [[1440, 333], [390, 512], [1000, 999]]) {
      const n = copiesNeeded(vw, sw);
      expect((n - 1) * sw).toBeGreaterThanOrEqual(vw);
    }
  });
});

describe('this week: saves from the last seven days, read from their own dates', () => {
  const now = Date.parse('2026-11-20T10:00:00.000Z');
  const at = (ms: number) => new Date(now - ms).toISOString();
  const recent = [
    memory('w1', 'instagram', 'link', { createdAt: at(0) }),
    memory('w2', 'instagram', 'dm', { createdAt: at(WEEK_MS - 1) }),
    memory('w3', 'instagram', 'link', { createdAt: at(WEEK_MS) }),
    memory('w4', 'youtube', 'share', { createdAt: at(-60_000) }),
  ];

  it('counts a save made just now and one just inside the week', () => {
    const w = weekCounts(recent, now);
    expect(w.get('platform:instagram')).toBe(2);
    expect(w.get('channel:dm')).toBe(1);
  });

  it('leaves out a save exactly a week old and one dated after now', () => {
    const w = weekCounts(recent, now);
    expect(w.get('channel:link')).toBe(1);
    expect(w.get('platform:youtube')).toBe(0);
    expect(w.get('channel:share')).toBe(0);
  });

  it('shows the figure on the chip and says it in the chip\'s name', () => {
    const html = renderToStaticMarkup(
      createElement(SourceRiver, { memories: [memory('n', 'instagram', 'link', { createdAt: new Date().toISOString() })], isActive: () => false, onPick: () => {} }),
    );
    expect(html).toContain('aria-label="Instagram, 1 save, 1 this week"');
    expect(html).toContain('class="river-week tnum"');
    expect(html).toContain('aria-label="YouTube, 0 saves"');
  });
});

describe('river markup: each chip once for Tab and for screen readers', () => {
  const html = renderToStaticMarkup(
    createElement(SourceRiver, { memories: lib, isActive: (k) => k.kind === 'platform' && k.id === 'youtube', onPick: () => {} }),
  );

  it('hides every duplicate copy and takes its buttons out of the tab order', () => {
    const sets = html.match(/<ul class="river-set"[^>]*>/g) ?? [];
    expect(sets.length).toBe(4); // two rows, a real copy and a hidden copy each
    expect(sets.filter((s) => s.includes('aria-hidden="true"'))).toHaveLength(2);
    expect(sets.filter((s) => s.includes('aria-label='))).toHaveLength(2);
    const chips = html.match(/<button[^>]*class="river-chip"[^>]*>/g) ?? [];
    expect(chips).toHaveLength(16);
    expect(chips.filter((c) => c.includes('tabindex="-1"'))).toHaveLength(8);
  });

  it('names each chip with its real count and marks the active filter', () => {
    expect(html).toContain('aria-label="Instagram, 3 saves"');
    expect(html).toContain('aria-label="Web pages, 0 saves"');
    expect(html).toContain('aria-label="Phone share sheet, 1 save"');
    expect(html.match(/aria-pressed="true"[^>]*aria-label="YouTube/g)).toHaveLength(1);
  });

  it('has a named pause toggle and a shuffle button', () => {
    expect(html).toMatch(/aria-pressed="false" aria-label="Pause the moving sources"/);
    expect(html).toContain('aria-label="Shuffle the sources"');
  });
});

describe('pill, tabs and dock', () => {
  it('pill counts distinct platforms and saves, and says when samples are included', () => {
    const plain = renderToStaticMarkup(createElement(SourcePill, { memories: lib }));
    expect(plain.replace(/<[^>]+>/g, '')).toBe('3 sources · 5 saved');
    const withSample = renderToStaticMarkup(createElement(SourcePill, { memories: [memory('s', 'web', 'link', { sample: true })] }));
    expect(withSample.replace(/<[^>]+>/g, '')).toBe('1 source · 1 saved (includes samples)');
    expect(renderToStaticMarkup(createElement(SourcePill, { memories: [] }))).toBe('');
  });

  it('tabs are a labelled radio group with the pill index on the active choice', () => {
    const html = renderToStaticMarkup(
      createElement(SlideTabs, { label: 'Saved', value: '30', options: [{ value: 'any', label: 'Any time' }, { value: '7', label: '7 days' }, { value: '30', label: '30 days' }], onChange: () => {} }),
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('--n:3');
    expect(html).toContain('--i:2');
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });

  it('dock placeholder carries the library count', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SearchDock, { count: 15 })));
    expect(html).toContain('placeholder="Search 15 saves"');
    expect(html).toContain('role="search"');
  });
});
