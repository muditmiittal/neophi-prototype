// Platform view (SCREEN_SPEC section 7.1): every save from one source, in a layout that suits that source,
// with filters that make sense for it. Every function here is pure and reads only stored fields: the URL,
// the media kind, the triage state and whether the user wrote a note. Nothing is fetched or guessed.

import type { Memory, Platform } from '../store/types';
import { inInbox } from './inbox';

/** The default layout per platform. The aspect ratios are design choices (SCREEN_SPEC 7.1), not platform rules. */
export type PlatformLayout = 'portrait' | 'wide' | 'list';

export interface PlatformInfo {
  id: Platform;
  label: string;
  /** Where the "Open ..." button goes. Null when there is no single app to open (web pages, uploads). */
  home: string | null;
  openLabel: string | null;
  layout: PlatformLayout;
  /** One honest line about what Neophi keeps for this source. Null when there is nothing to say. */
  limits: string | null;
}

export const PLATFORM_ORDER: Platform[] = ['instagram', 'youtube', 'x', 'reddit', 'linkedin', 'tiktok', 'pinterest', 'facebook', 'whatsapp', 'medium', 'substack', 'web', 'upload'];

function source(id: Platform, label: string, home: string): PlatformInfo {
  return { id, label, home, openLabel: `Open ${label}`, layout: 'list', limits: null };
}

export const PLATFORMS: Record<Platform, PlatformInfo> = {
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    home: 'https://www.instagram.com/',
    openLabel: 'Open Instagram',
    layout: 'portrait',
    limits: 'Instagram previews are not stored. Open a save to load the preview, or add a screenshot to keep a picture.',
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    home: 'https://www.youtube.com/',
    openLabel: 'Open YouTube',
    layout: 'wide',
    limits: null,
  },
  x: source('x', 'X', 'https://x.com/'),
  reddit: source('reddit', 'Reddit', 'https://www.reddit.com/'),
  linkedin: source('linkedin', 'LinkedIn', 'https://www.linkedin.com/'),
  tiktok: source('tiktok', 'TikTok', 'https://www.tiktok.com/'),
  pinterest: source('pinterest', 'Pinterest', 'https://www.pinterest.com/'),
  facebook: {
    ...source('facebook', 'Facebook', 'https://www.facebook.com/'),
    limits: 'Open a save to load a supported Facebook preview, or add your own screenshot.',
  },
  whatsapp: source('whatsapp', 'WhatsApp', 'https://www.whatsapp.com/'),
  medium: source('medium', 'Medium', 'https://medium.com/'),
  substack: source('substack', 'Substack', 'https://substack.com/'),
  web: {
    id: 'web',
    label: 'Web pages',
    home: null,
    openLabel: null,
    layout: 'list',
    limits: 'Available link previews are shown here. You can also add your own screenshot.',
  },
  upload: {
    id: 'upload',
    label: 'Your uploads',
    home: null,
    openLabel: null,
    layout: 'portrait',
    limits: 'Key frames stay on this device. The original files were not stored.',
  },
};

export function parsePlatform(raw: string | undefined): Platform | null {
  return raw && (PLATFORM_ORDER as string[]).includes(raw) ? (raw as Platform) : null;
}

/** The host of a link without "www.", or null when there is no readable http(s) link. */
export function domainOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function pathOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/**
 * The sub-filter bucket of a save within its platform. Read from the URL first, then the stored media kind;
 * where neither says, the save goes to "other" instead of being guessed into a bucket.
 */
export function kindOf(m: Memory): string {
  const path = pathOf(m.source.url);
  switch (m.source.platform) {
    case 'instagram':
      if (/^\/(reel|reels)\//.test(path)) return 'reel';
      if (/^\/p\//.test(path)) return 'post';
      return m.mediaKind === 'video' ? 'reel' : m.mediaKind === 'image' ? 'post' : 'other';
    case 'youtube':
      if (/^\/shorts\//.test(path)) return 'short';
      if (path === '/watch' || domainOf(m.source.url) === 'youtu.be') return 'video';
      return 'other';
    case 'upload':
      return m.mediaKind === 'video' ? 'video' : m.mediaKind === 'image' ? 'image' : 'other';
    default:
      return domainOf(m.source.url) ?? 'other';
  }
}

const KIND_LABELS: Partial<Record<Platform, Record<string, string>>> = {
  instagram: { reel: 'Reels', post: 'Posts', other: 'Other links' },
  youtube: { video: 'Videos', short: 'Shorts', other: 'Other links' },
  upload: { video: 'Videos', image: 'Pictures', other: 'Other files' },
};

const KIND_ORDER: Partial<Record<Platform, string[]>> = {
  instagram: ['reel', 'post', 'other'],
  youtube: ['video', 'short', 'other'],
  upload: ['image', 'video', 'other'],
};

export interface SubFilter {
  id: string;
  label: string;
  count: number;
}

/** The sub-filters for one platform, only the ones that hold something. Web pages are grouped by site. */
export function subFilters(platform: Platform, memories: Memory[]): SubFilter[] {
  const counts = new Map<string, number>();
  for (const m of memories) if (m.source.platform === platform) counts.set(kindOf(m), (counts.get(kindOf(m)) ?? 0) + 1);
  const order = KIND_ORDER[platform];
  const ids = order
    ? order.filter((k) => counts.has(k))
    : [...counts.keys()].sort((a, b) => (counts.get(b)! - counts.get(a)!) || (a === 'other' ? 1 : b === 'other' ? -1 : a.localeCompare(b)));
  return ids.map((id) => ({ id, label: KIND_LABELS[platform]?.[id] ?? (id === 'other' ? 'No readable link' : id), count: counts.get(id)! }));
}

export type StatusFilter = 'any' | 'inbox' | 'kept' | 'archived';

/** Where a save stands in triage, for the Status filter. Saves made before the Inbox existed follow `inInbox`. */
export function statusOf(m: Memory): Exclude<StatusFilter, 'any'> {
  if (m.triage === 'archived') return 'archived';
  return inInbox(m) ? 'inbox' : 'kept';
}

export interface PlatformQuery {
  kind: string | 'all';
  status: StatusFilter;
  noteOnly: boolean;
  order: 'newest' | 'oldest';
}

export const NO_FILTERS: PlatformQuery = { kind: 'all', status: 'any', noteOnly: false, order: 'newest' };

export const filtersOn = (q: PlatformQuery) => q.kind !== 'all' || q.status !== 'any' || q.noteOnly;

/** True when the user wrote anything of their own for this save: the note or a later note. */
export const hasOwnWords = (m: Memory) => Boolean(m.note?.trim()) || m.extraNotes.some((n) => n.text.trim());

export function platformSaves(memories: Memory[], platform: Platform, q: PlatformQuery = NO_FILTERS): Memory[] {
  return memories
    .filter((m) => m.source.platform === platform)
    .filter((m) => q.kind === 'all' || kindOf(m) === q.kind)
    .filter((m) => q.status === 'any' || statusOf(m) === q.status)
    .filter((m) => !q.noteOnly || hasOwnWords(m))
    .sort((a, b) => (q.order === 'newest' ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt)));
}

/** Platforms that hold at least one save, in a fixed order, with their counts. */
export function platformSummary(memories: Memory[]): { platform: Platform; label: string; count: number }[] {
  return PLATFORM_ORDER.map((p) => ({ platform: p, label: PLATFORMS[p].label, count: memories.filter((m) => m.source.platform === p).length })).filter((x) => x.count > 0);
}

/** "1 save" or "12 saves". */
export const savesCount = (n: number) => `${n} ${n === 1 ? 'save' : 'saves'}`;
