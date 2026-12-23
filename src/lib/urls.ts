// Shared by manual capture, mobile shares and bookmark deduplication.
const hosts = {
  instagram: ['instagram.com', 'instagr.am'],
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
  x: ['x.com', 'twitter.com', 't.co'],
  reddit: ['reddit.com', 'redd.it'],
  linkedin: ['linkedin.com', 'lnkd.in'],
  tiktok: ['tiktok.com'],
  pinterest: ['pinterest.com', 'pin.it', 'pinterest.co.uk', 'pinterest.ca', 'pinterest.de', 'pinterest.fr', 'pinterest.jp', 'pinterest.com.au'],
  facebook: ['facebook.com', 'fb.com', 'fb.watch', 'fb.me', 'fbsbx.com'],
  whatsapp: ['whatsapp.com', 'wa.me'],
  medium: ['medium.com'],
  substack: ['substack.com'],
} as const;

export type LinkPlatform = keyof typeof hosts | 'web';

export function webUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return /^(http|https):$/.test(url.protocol) && url.hostname && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function detectPlatform(raw: string): LinkPlatform {
  const host = webUrl(raw)?.hostname.replace(/\.$/, '');
  if (!host) return 'web';
  return (Object.keys(hosts) as (keyof typeof hosts)[]).find((platform) =>
    hosts[platform].some((domain) => host === domain || host.endsWith(`.${domain}`)),
  ) ?? 'web';
}

export const isMeta = (platform: string) => platform === 'instagram' || platform === 'facebook';

export function normaliseUrl(raw: string): string {
  const url = webUrl(raw);
  if (!url) return raw.trim();
  const platform = detectPlatform(url.href);
  // Preserve anchors and functional query parameters. Some platforms reuse short keys.
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i.test(key) ||
        (platform === 'instagram' && /^(igsh|igshid)$/i.test(key)) ||
        (platform === 'youtube' && key === 'si')) url.searchParams.delete(key);
  }
  return url.pathname === '/' && !url.search && !url.hash ? url.origin : url.href;
}

export const isWebLink = (raw: string): boolean => Boolean(webUrl(raw));

/** Match existing bookmark and capture identities while preserving the opened URL itself. */
export function urlIdentity(raw: string): string {
  const u = webUrl(normaliseUrl(raw));
  if (!u) return raw.trim();
  if (!/^#(?:!|\/|:~:)/.test(u.hash)) u.hash = '';
  if (u.pathname !== '/') u.pathname = u.pathname.replace(/\/$/, '');
  return u.pathname === '/' && !u.search && !u.hash ? u.origin : u.href;
}
