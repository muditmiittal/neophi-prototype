// File imports that run entirely on the device: the file is read as text, parsed here, and only the
// links it contains are captured. Nothing is uploaded and no link is fetched.
//
// Browser bookmarks: Chrome, Edge, Firefox and Safari all export the "Netscape bookmark file" format,
// an HTML file shaped like:
//   <!DOCTYPE NETSCAPE-Bookmark-file-1>
//   <DL><p>
//     <DT><H3 ADD_DATE="1700000000">Folder</H3>
//     <DL><p>
//       <DT><A HREF="https://example.com/" ADD_DATE="1700000000">Title</A>
//     </DL><p>
//   </DL><p>
// The reader below does not need a DOM, so it runs in tests and on any device. Safari's export carries
// no ADD_DATE, so a missing date is normal, not an error.
//
// Reddit and TikTok data exports are not read here: the capture research (CAPTURE_FLOW sections 8 and 11)
// does not name their export files or their shape, and a guessed format would be worse than none.

import type { Memory } from '../store/types';
import { isWebLink, normaliseUrl, urlIdentity } from './urls';

export interface ImportedLink {
  url: string;
  title?: string;
  savedAt?: string;
  /** Folder names from the outermost to the innermost. Kept for the summary; no category is made from them. */
  folder?: string[];
}

export interface ParsedImport {
  /** False when the text does not look like a bookmarks file at all. */
  recognised: boolean;
  links: ImportedLink[];
  /** Entries dropped because they are not web links (javascript:, place:, file: and the like). */
  skipped: number;
  /** Entries dropped because the same link appears earlier in the same file. */
  repeated: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  if (!m) return undefined;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

const stripTags = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/**
 * ADD_DATE is a claim made by the file, so it is checked before use: it must be a whole number of
 * seconds (or milliseconds or microseconds, which some tools write), after 1 Jan 1995 and not in the future.
 */
export function bookmarkDate(raw: string | undefined, now: Date = new Date()): string | undefined {
  if (!raw || !/^\d{1,17}$/.test(raw.trim())) return undefined;
  let n = Number(raw.trim());
  if (n > 1e14) n = n / 1e6; // microseconds
  else if (n > 1e11) n = n / 1e3; // milliseconds
  const ms = n * 1000;
  if (ms < Date.UTC(1995, 0, 1) || ms > now.getTime()) return undefined;
  return new Date(ms).toISOString();
}

/** Reads an exported bookmarks file (Netscape format). Pure: text in, links out. */
export function readBookmarksHtml(text: string, now: Date = new Date()): ParsedImport {
  const recognised = /<!DOCTYPE\s+NETSCAPE-Bookmark-file/i.test(text) || /<A\s[^>]*\bHREF\s*=/i.test(text);
  if (!recognised) return { recognised: false, links: [], skipped: 0, repeated: 0 };

  const links: ImportedLink[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let repeated = 0;
  const folders: string[] = [];
  let pendingFolder: string | null = null;
  // One pass over the tokens that matter: folder names, list open and close, and links.
  const token = /<H3\b[^>]*>([\s\S]*?)<\/H3\s*>|<DL\b[^>]*>|<\/DL\s*>|(<A\b[^>]*>)([\s\S]*?)<\/A\s*>/gi;
  for (const m of text.matchAll(token)) {
    const whole = m[0];
    if (/^<H3/i.test(whole)) {
      pendingFolder = stripTags(m[1] ?? '') || 'Untitled folder';
    } else if (/^<DL/i.test(whole)) {
      if (pendingFolder !== null) folders.push(pendingFolder);
      else folders.push(''); // the outer list, or a list with no heading
      pendingFolder = null;
    } else if (/^<\/DL/i.test(whole)) {
      folders.pop();
    } else if (m[2]) {
      const href = attr(m[2], 'HREF');
      if (!href || !isWebLink(href)) {
        skipped++;
        continue;
      }
      const url = normaliseUrl(href);
      if (seen.has(urlIdentity(url))) {
        repeated++;
        continue;
      }
      seen.add(urlIdentity(url));
      const title = stripTags(m[3] ?? '');
      const path = folders.filter(Boolean);
      links.push({ url, title: title || undefined, savedAt: bookmarkDate(attr(m[2], 'ADD_DATE'), now), folder: path.length ? path : undefined });
    }
  }
  return { recognised: true, links, skipped, repeated };
}

/** Splits imported links into those that are new and those already saved, comparing normalised URLs. */
export function splitNew<T extends { url: string }>(links: T[], memories: Pick<Memory, 'source'>[]): { fresh: T[]; already: T[] } {
  const have = new Set(memories.flatMap((m) => (m.source.url ? [urlIdentity(m.source.url)] : [])));
  const fresh: T[] = [];
  const already: T[] = [];
  for (const link of links) (have.has(urlIdentity(link.url)) ? already : fresh).push(link);
  return { fresh, already };
}

/** The honest one-paragraph status shown after a bookmarks import. Counts only; no guesses. */
export function bookmarksImportMessage(r: { parsed: ParsedImport; added: number; already: number; overLimit: number }): string {
  const { parsed, added, already, overLimit } = r;
  if (!parsed.recognised) return 'That file does not look like a bookmarks export. In your browser, export bookmarks as an HTML file (Chrome and Edge: Bookmark manager, Export bookmarks; Firefox: Library, Import and Backup, Export Bookmarks to HTML; Safari: File, Export, Bookmarks) and choose that file.';
  if (!parsed.links.length) return `No web links were found in that bookmarks file.${parsed.skipped ? ` ${parsed.skipped} ${parsed.skipped === 1 ? 'entry was' : 'entries were'} skipped because ${parsed.skipped === 1 ? 'it is not a web link' : 'they are not web links'} (for example javascript: or place: entries).` : ''}`;
  const parts = [`Imported ${added} ${added === 1 ? 'bookmark' : 'bookmarks'} into your Inbox; ${already} ${already === 1 ? 'was' : 'were'} already in your library.`];
  if (parsed.repeated) parts.push(`${parsed.repeated} repeated ${parsed.repeated === 1 ? 'link' : 'links'} in the file ${parsed.repeated === 1 ? 'was' : 'were'} counted once.`);
  if (parsed.skipped) parts.push(`${parsed.skipped} ${parsed.skipped === 1 ? 'entry was' : 'entries were'} skipped because ${parsed.skipped === 1 ? 'it is not a web link' : 'they are not web links'} (for example javascript: or place: entries).`);
  if (overLimit) parts.push(`${overLimit} ${overLimit === 1 ? 'link was' : 'links were'} not processed because this import handles up to 500 at a time.`);
  parts.push('They are links and titles only: nothing was fetched, and folders were not turned into categories.');
  return parts.join(' ');
}
