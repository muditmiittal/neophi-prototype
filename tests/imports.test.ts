import { describe, expect, it } from 'vitest';
import { bookmarkDate, bookmarksImportMessage, decodeEntities, readBookmarksHtml, splitNew } from '../src/lib/imports';
import { isWebLink } from '../src/lib/urls';

// Invented sample files. Every link, title and folder below is made up for the test.
const now = new Date(Date.UTC(2026, 11, 22, 12));
const FILE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file. -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000100">Sample trips</H3>
    <DL><p>
        <DT><A HREF="https://example.com/sample-trek?utm_source=test" ADD_DATE="1700000000" ICON="data:image/png;base64,AAAA">Sample trek &amp; camp</A>
        <DT><H3>Food</H3>
        <DL><p>
            <DT><A HREF='https://example.org/sample-thali' ADD_DATE="1700000500">नमूना थाली</A>
        </DL><p>
    </DL><p>
    <DT><A HREF="javascript:void(0)">A bookmarklet</A>
    <DT><A HREF="place:sort=8&maxResults=10">Most visited</A>
    <DT><A HREF="https://example.com/sample-trek#top">Same trek again</A>
    <DT><A HREF="https://example.net/no-date">Safari style, no date</A>
</DL><p>
`;

describe('browser bookmarks file (Netscape format)', () => {
  it('reads links with titles, dates and folders', () => {
    const r = readBookmarksHtml(FILE, now);
    expect(r.recognised).toBe(true);
    expect(r.links).toEqual([
      { url: 'https://example.com/sample-trek', title: 'Sample trek & camp', savedAt: new Date(1700000000 * 1000).toISOString(), folder: ['Sample trips'] },
      { url: 'https://example.org/sample-thali', title: 'नमूना थाली', savedAt: new Date(1700000500 * 1000).toISOString(), folder: ['Sample trips', 'Food'] },
      { url: 'https://example.net/no-date', title: 'Safari style, no date', savedAt: undefined, folder: undefined },
    ]);
  });
  it('skips links that are not web links', () => {
    const r = readBookmarksHtml(FILE, now);
    expect(r.skipped).toBe(2);
    expect(r.links.some((l) => /^(javascript|place):/.test(l.url))).toBe(false);
    for (const bad of ['javascript:alert(1)', 'place:sort=8', 'file:///C:/x.html', 'data:text/html,hi', 'chrome://settings', 'about:blank', 'not a url']) expect(isWebLink(bad)).toBe(false);
    expect(isWebLink('http://example.com')).toBe(true);
  });
  it('counts a link repeated in the same file once', () => {
    const r = readBookmarksHtml(FILE, now);
    expect(r.repeated).toBe(1);
    expect(r.links.filter((l) => l.url === 'https://example.com/sample-trek')).toHaveLength(1);
  });
  it('returns nothing for a file that is not a bookmarks export', () => {
    for (const text of ['{"saved_saved_media": []}', 'just some words', '<html><body><p>Hello</p></body></html>']) {
      expect(readBookmarksHtml(text, now)).toEqual({ recognised: false, links: [], skipped: 0, repeated: 0 });
    }
  });
  it('returns nothing for an empty file', () => {
    expect(readBookmarksHtml('', now)).toEqual({ recognised: false, links: [], skipped: 0, repeated: 0 });
    const shell = readBookmarksHtml('<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n</DL><p>', now);
    expect(shell).toEqual({ recognised: true, links: [], skipped: 0, repeated: 0 });
    expect(bookmarksImportMessage({ parsed: shell, added: 0, already: 0, overLimit: 0 })).toMatch(/No web links were found/);
  });
  it('survives a truncated file and unbalanced lists', () => {
    const r = readBookmarksHtml('<!DOCTYPE NETSCAPE-Bookmark-file-1></DL></DL><DL><p><DT><A HREF="https://example.com/cut-off">Cut', now);
    expect(r.recognised).toBe(true);
    expect(r.links).toEqual([]);
  });
  it('treats ADD_DATE as a claim: future, too old or garbled dates are dropped', () => {
    expect(bookmarkDate('1700000000', now)).toBe(new Date(1700000000 * 1000).toISOString());
    expect(bookmarkDate('1700000000000', now)).toBe(new Date(1700000000 * 1000).toISOString());
    expect(bookmarkDate('1700000000000000', now)).toBe(new Date(1700000000 * 1000).toISOString());
    expect(bookmarkDate(String(Math.floor(now.getTime() / 1000) + 86_400), now)).toBeUndefined();
    expect(bookmarkDate('0', now)).toBeUndefined();
    expect(bookmarkDate('-5', now)).toBeUndefined();
    expect(bookmarkDate('17e8', now)).toBeUndefined();
    expect(bookmarkDate(undefined, now)).toBeUndefined();
  });
  it('decodes entities in titles and links', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &#39;d&#39; &#x2764; &unknown;')).toBe("a & b <c> 'd' ❤ &unknown;");
    const r = readBookmarksHtml('<DT><A HREF="https://example.com/?a=1&amp;b=2">x</A>', now);
    expect(r.links[0].url).toBe('https://example.com/?a=1&b=2');
  });
});

describe('dedupe against existing saves', () => {
  const memories = [{ source: { channel: 'link' as const, platform: 'web' as const, url: 'https://example.com/sample-trek/' } }, { source: { channel: 'upload' as const, platform: 'upload' as const } }];
  it('splits fresh links from ones already saved, comparing normalised URLs', () => {
    const { links } = readBookmarksHtml(FILE, now);
    const { fresh, already } = splitNew(links, memories);
    expect(already.map((l) => l.url)).toEqual(['https://example.com/sample-trek']);
    expect(fresh.map((l) => l.url)).toEqual(['https://example.org/sample-thali', 'https://example.net/no-date']);
  });
  it('writes an honest summary with every count', () => {
    const parsed = readBookmarksHtml(FILE, now);
    const text = bookmarksImportMessage({ parsed, added: 2, already: 1, overLimit: 0 });
    expect(text).toContain('Imported 2 bookmarks into your Inbox; 1 was already in your library.');
    expect(text).toContain('1 repeated link in the file was counted once.');
    expect(text).toContain('2 entries were skipped because they are not web links');
    expect(bookmarksImportMessage({ parsed: readBookmarksHtml('nope', now), added: 0, already: 0, overLimit: 0 })).toMatch(/does not look like a bookmarks export/);
  });
});
