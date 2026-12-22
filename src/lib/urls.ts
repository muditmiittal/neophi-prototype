// URL normalisation shared by capture, duplicate detection and file imports.

/** Drops the fragment, tracking parameters and a trailing slash, so the same link saved twice compares equal. */
export function normaliseUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|igsh|igshid|si$|fbclid)/.test(k)) u.searchParams.delete(k);
    return u.toString().replace(/\/$/, '');
  } catch {
    return raw.trim();
  }
}

/** True only for http: and https: links. javascript:, place:, file:, data: and browser-internal links are not saves. */
export function isWebLink(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}
