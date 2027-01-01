import { APP_NAME } from '../meta';
// Item detail states (SCREEN_SPEC 7.3) and the plain card (7.5). Pure functions over stored fields.
// The plain card carries the user's words exactly as stored: no trimming, no shortening, no translation.
// Any visual shortening is done by CSS, never by changing the string.

import { metaEmbedUrl } from './metaEmbed';
import type { Memory } from '../store/types';
import { domainOf, PLATFORMS } from './platforms';

/** True when there is a picture to show: a key frame from the user's upload, or a sample illustration. */
export const hasPicture = (m: Memory) => Boolean(m.thumb) || Boolean(m.sceneId && m.sceneId !== 'none');

export interface PlainCardFacts {
  platform: Memory['source']['platform'];
  platformLabel: string;
  /** The site the link points to, or null when there is no readable link. */
  domain: string | null;
  /** The user's own words, untouched: the note, or else the first later note. Null when there are none. */
  words: string | null;
  /** Which stored field `words` came from, so the card can say so. */
  wordsFrom: 'note' | 'later_note' | null;
  savedAt: string;
  private: boolean;
}

export function plainCardFacts(m: Memory): PlainCardFacts {
  const later = m.extraNotes.find((n) => n.text.trim());
  const words = m.note?.trim() ? m.note : (later?.text ?? null);
  return {
    platform: m.source.platform,
    platformLabel: PLATFORMS[m.source.platform].label,
    domain: domainOf(m.source.url),
    words,
    wordsFrom: m.note?.trim() ? 'note' : later ? 'later_note' : null,
    savedAt: m.createdAt,
    private: m.private,
  };
}

/** What a plain card says when there are no words of the user's to show. It only reports a missing preview after looking for one. */
export function noWordsLine(m: Memory): string {
  if (m.private || m.sample || !m.source.url) return 'No note';
  if (m.source.platform === 'instagram' || m.source.platform === 'facebook') return 'Link kept only (add your title or note)';
  const looked = m.previewCheckedAt && m.sourceNow !== 'available' && !m.description && !m.imageUrl;
  return looked ? 'No preview from this site. Link kept safely.' : 'No note';
}

export type NoticeKind = 'source_gone' | 'preview_unavailable' | 'offline';

export interface DetailNotice {
  kind: NoticeKind;
  title: string;
  body: string;
  /** Offer "Add screenshot" with this notice. */
  addScreenshot: boolean;
}

/** True for saves whose preview is loaded from the platform when shown (not stored), so it needs a connection. */
export function loadsPreviewAtViewTime(m: Memory): boolean {
  return Boolean(!m.private && !m.sample && m.source.url && metaEmbedUrl(m.source.url));
}

/**
 * What the detail page must say about the source before anything else. Private memories get no notice:
 * nothing is fetched for them, and the page already says so.
 */
export function detailNotices(m: Memory, online: boolean): DetailNotice[] {
  if (m.private) return [];
  const out: DetailNotice[] = [];
  const label = m.source.platform === 'web' || m.source.platform === 'upload' ? 'The site' : PLATFORMS[m.source.platform].label;
  if (m.sourceNow === 'deleted')
    out.push({
      kind: 'source_gone',
      title: 'The original seems to be gone.',
      body: `Your note and anything you added are kept. ${APP_NAME} did not keep a copy of the post, so it cannot show it.`,
      addScreenshot: false,
    });
  else if (m.sourceNow === 'private')
    out.push({
      kind: 'preview_unavailable',
      title: `${label} didn't allow a preview for this post.`,
      body: `It is from a private account, so ${APP_NAME} cannot read it and does not try. Add a screenshot to keep a picture of it.`,
      addScreenshot: !hasPicture(m),
    });
  if (!online && loadsPreviewAtViewTime(m))
    out.push({
      kind: 'offline',
      title: 'You are offline.',
      body: 'Everything stored for this save is shown. Connect to load the preview.',
      addScreenshot: false,
    });
  return out;
}
