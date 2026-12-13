// The places Neophi can save from, in one file. Only what the prototype really handles:
// the four platforms `platformOf` in the store recognises, and the four ways a save
// arrives (`Memory['source']['channel']`). Uploads appear once, as a platform.
import type { Memory, Platform } from '../store/types';

export type Channel = Memory['source']['channel'];
export type SourceKey = { kind: 'platform'; id: Platform } | { kind: 'channel'; id: Channel };

export type SourceGlyph = 'instagram' | 'youtube' | 'web' | 'upload' | 'link' | 'dm' | 'share' | 'import';

export interface SourceDef {
  key: SourceKey;
  label: string;
  glyph: SourceGlyph;
}

/** Row one of the river: where the thing was posted. */
export const PLATFORM_SOURCES: SourceDef[] = [
  { key: { kind: 'platform', id: 'instagram' }, label: 'Instagram', glyph: 'instagram' },
  { key: { kind: 'platform', id: 'youtube' }, label: 'YouTube', glyph: 'youtube' },
  { key: { kind: 'platform', id: 'web' }, label: 'Web pages', glyph: 'web' },
  { key: { kind: 'platform', id: 'upload' }, label: 'Your uploads', glyph: 'upload' },
];

/** Row two of the river: how it reached Neophi. */
export const CHANNEL_SOURCES: SourceDef[] = [
  { key: { kind: 'channel', id: 'link' }, label: 'Pasted link', glyph: 'link' },
  { key: { kind: 'channel', id: 'dm' }, label: 'Instagram DM', glyph: 'dm' },
  { key: { kind: 'channel', id: 'share' }, label: 'Phone share sheet', glyph: 'share' },
  { key: { kind: 'channel', id: 'import' }, label: 'Instagram data import', glyph: 'import' },
];

export const sourceId = (k: SourceKey) => `${k.kind}:${k.id}`;
export const sameSource = (a: SourceKey | null, b: SourceKey | null) => Boolean(a && b && a.kind === b.kind && a.id === b.id);

export function matchesSource(m: Memory, k: SourceKey | null): boolean {
  if (!k) return true;
  return k.kind === 'platform' ? m.source.platform === k.id : m.source.channel === k.id;
}

/** How many saves each source holds. Counted from the library, never estimated. */
export function sourceCounts(memories: Memory[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const def of [...PLATFORM_SOURCES, ...CHANNEL_SOURCES]) out.set(sourceId(def.key), 0);
  for (const m of memories) {
    for (const key of [sourceId({ kind: 'platform', id: m.source.platform }), sourceId({ kind: 'channel', id: m.source.channel })]) {
      if (out.has(key)) out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

/** A week, for the "this week" figure beside each source's total. */
export const WEEK_MS = 7 * 86_400_000;

/** The same counts for saves made in the seven days up to `now` (a save dated later than `now` is not counted). */
export function weekCounts(memories: Memory[], now: number): Map<string, number> {
  return sourceCounts(memories.filter((m) => {
    const at = Date.parse(m.createdAt);
    return at <= now && now - at < WEEK_MS;
  }));
}

/** Platforms that hold at least one save, busiest first (ties keep the list order). */
export function usedPlatforms(memories: Memory[]): { def: SourceDef; count: number }[] {
  const counts = sourceCounts(memories);
  return PLATFORM_SOURCES.map((def) => ({ def, count: counts.get(sourceId(def.key)) ?? 0 }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);
}

/** Fisher–Yates. `rand` is injectable so the order can be tested. */
export function shuffled<T>(items: readonly T[], rand: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * How many copies of a row the marquee needs so that, while the track slides by one
 * copy, the viewport is never short of chips. At least 2 (one real, one hidden copy).
 */
export function copiesNeeded(viewportWidth: number, setWidth: number): number {
  if (!(setWidth > 0) || !(viewportWidth > 0)) return 2;
  return Math.max(2, Math.ceil(viewportWidth / setWidth) + 1);
}
