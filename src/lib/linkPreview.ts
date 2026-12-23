import { CapacitorHttp } from '@capacitor/core';
import { onNative } from './nativeShares';
import { decodeEntities } from './imports';
import { detectPlatform, isMeta, normaliseUrl, webUrl } from './urls';

export interface LinkPreview {
  title?: string;
  description?: string;
  imageUrl?: string;
  /** The page itself was not read: the title only comes from the file name in the link. */
  fromAddress?: boolean;
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;
const HOUR = 3_600_000;
const MAX_BYTES = 384 * 1024;
export const PREVIEW_MAX_AGE = 24 * HOUR;
export const PREVIEW_RETRY_AFTER = HOUR / 12;

const clean = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) || undefined : undefined;

function previewUrl(raw: unknown, base: string): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const url = webUrl(new URL(raw, base).href);
    if (!url || isMeta(detectPlatform(url.href)) || /(^|\.)(cdninstagram\.com|fbcdn\.net|facebook\.net)\.?$/i.test(url.hostname)) return undefined;
    // Background previews are limited to public HTTPS hostnames.
    if (url.protocol !== 'https:' || url.port || !/\.[a-z]{2,}\.?$/i.test(url.hostname) ||
        /\.(local|localhost|internal|test|invalid|example)\.?$/i.test(url.hostname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

type Attributes = Record<string, string>;

function attributes(tag: string): Attributes {
  const values: Attributes = Object.create(null);
  const fields = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const [, name, double, single, raw] of tag.matchAll(fields)) {
    values[name.toLowerCase()] ??= decodeEntities(double ?? single ?? raw ?? '');
  }
  return values;
}

const GENERIC_TITLES = new Set([
  'x', 'twitter', 'x (formerly twitter)', 'instagram', 'facebook', 'reddit',
  'just a moment...', 'attention required! | cloudflare', 'access denied',
  '403 forbidden', '404 not found', 'sign in', 'log in', 'login', 'robot check',
]);

function usableTitle(raw: string | undefined): string | undefined {
  const t = clean(raw, 240);
  if (!t) return undefined;
  return GENERIC_TITLES.has(t.toLowerCase()) ? undefined : t;
}

export function pdfTitleFromUrl(raw: string): string | undefined {
  const url = webUrl(raw);
  if (!url || !/\.pdf$/i.test(url.pathname)) return undefined;
  const last = url.pathname.split('/').filter(Boolean).pop();
  if (!last) return undefined;
  try {
    const decoded = decodeURIComponent(last).replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim();
    return decoded ? `${decoded} (PDF)` : 'PDF document';
  } catch {
    return `${last.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim()} (PDF)`;
  }
}

export function readOpenGraph(html: string, url: string): { preview: LinkPreview; endpoint?: string } {
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0].replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const metadata = new Map<string, string>();
  let endpoint: string | undefined;
  for (const [, key, tag] of head.matchAll(/<(meta|link)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const entry = attributes(tag);
    if (key.toLowerCase() === 'meta') {
      const name = (entry.property || entry.name)?.toLowerCase();
      if (name && entry.content && !metadata.has(name)) metadata.set(name, entry.content);
    } else if (entry.rel?.toLowerCase().split(/\s+/).includes('alternate') && entry.type?.toLowerCase() === 'application/json+oembed') {
      const candidate = previewUrl(entry.href, url);
      if (candidate && new URL(candidate).origin === new URL(url).origin) endpoint ??= candidate;
    }
  }
  const title = head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];
  const ogTitle = metadata.get('og:title') ?? metadata.get('twitter:title') ?? (title && decodeEntities(title));
  const desc = metadata.get('og:description') ?? metadata.get('twitter:description') ?? metadata.get('description');
  const img = metadata.get('og:image:secure_url') ?? metadata.get('og:image') ?? metadata.get('twitter:image') ?? metadata.get('twitter:image:src');
  return {
    preview: {
      title: usableTitle(ogTitle),
      description: clean(desc, 600),
      imageUrl: previewUrl(img, url),
    },
    endpoint,
  };
}

export function readOEmbed(value: unknown, url: string): LinkPreview {
  if (!value || typeof value !== 'object') return {};
  const item = value as Record<string, unknown>;
  const author = clean(item.author_name, 120);
  const desc = clean(item.description, 600) ?? (author ? `By ${author}` : undefined);
  return {
    title: usableTitle(typeof item.title === 'string' ? item.title : undefined),
    description: desc,
    imageUrl: previewUrl(item.thumbnail_url ?? (item.type === 'photo' ? item.url : undefined), url),
  };
}

const providers: Record<string, string> = {
  youtube: 'https://www.youtube.com/oembed',
  tiktok: 'https://www.tiktok.com/oembed',
  reddit: 'https://www.reddit.com/oembed',
  x: 'https://publish.twitter.com/oembed',
};

async function readBody(response: Response, accept: RegExp): Promise<string> {
  if (!response.ok || !accept.test(response.headers.get('content-type') ?? '') || !response.body ||
      Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    return '';
  }
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let count = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await stream.read();
      if (done) return text + decoder.decode();
      count += value.byteLength;
      if (count > MAX_BYTES) return text;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}

const pdfPreview = (url: string): LinkPreview => ({
  title: pdfTitleFromUrl(url) ?? 'PDF document',
  description: 'PDF file — no web preview available; link kept safely.',
  fromAddress: true,
});

async function fetchPreview(url: string, transport: Transport, timeout: number): Promise<LinkPreview | null> {
  const platform = detectPlatform(url);
  if (!previewUrl(url, url) || platform === 'whatsapp') return null;
  const controller = new AbortController();
  const init: RequestInit = { signal: controller.signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' };
  const getOEmbed = async (endpoint: string): Promise<LinkPreview> => {
    try {
      const response = await transport(endpoint, init);
      return readOEmbed(JSON.parse(await readBody(response, /(?:json|javascript)/i)), url);
    } catch {
      return {};
    }
  };
  const getPage = async () => {
    try {
      const response = await transport(url, init);
      const ct = response.headers.get('content-type') ?? '';
      if (/application\/pdf/i.test(ct)) {
        await response.body?.cancel();
        return { preview: pdfPreview(url), endpoint: undefined };
      }
      return readOpenGraph(await readBody(response, /(?:html|xhtml)/i), url);
    } catch {
      return { preview: pdfTitleFromUrl(url) ? pdfPreview(url) : {}, endpoint: undefined };
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pagePreview: LinkPreview = {};
  let embedded: LinkPreview = {};
  function best(): LinkPreview | null {
    const preview = {
      title: pagePreview.title ?? embedded.title,
      description: pagePreview.description ?? embedded.description,
      imageUrl: pagePreview.imageUrl ?? embedded.imageUrl,
      ...(pagePreview.fromAddress ? { fromAddress: true } : {}),
    };
    return Object.values(preview).some(Boolean) ? preview : null;
  }
  try {
    const provider = providers[platform];
    const work = Promise.all([
      getPage().then(async ({ preview, endpoint }) => {
        pagePreview = preview;
        if (endpoint && !provider) embedded = await getOEmbed(endpoint);
      }),
      provider ? getOEmbed(`${provider}?${new URLSearchParams({ url, format: 'json' })}`).then((result) => { embedded = result; }) : undefined,
    ]).then(best);
    return await Promise.race([work, new Promise<LinkPreview | null>((resolve) => {
      timer = setTimeout(() => { resolve(best()); controller.abort(); }, timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Memory cache also coalesces repeated callers while a fetch is in flight. */
export function createPreviewFetcher(transport: Transport = fetch, now = Date.now, timeout = 4500) {
  const cache = new Map<string, { result: LinkPreview | null; expires: number }>();
  const pending = new Map<string, Promise<LinkPreview | null>>();
  return (raw: string): Promise<LinkPreview | null> => {
    const url = normaliseUrl(raw);
    if (isMeta(detectPlatform(url))) return Promise.resolve(null);
    const saved = cache.get(url);
    if (saved && saved.expires > now()) return Promise.resolve(saved.result);
    const active = pending.get(url);
    if (active) return active;
    const work = fetchPreview(url, transport, timeout).then((result) => {
      cache.delete(url);
      cache.set(url, { result, expires: now() + (result ? PREVIEW_MAX_AGE : PREVIEW_RETRY_AFTER) });
      if (cache.size > 256) cache.delete(cache.keys().next().value!);
      return result;
    }).finally(() => pending.delete(url));
    pending.set(url, work);
    return work;
  };
}

const officialOEmbed = new Set(Object.values(providers));

async function deviceTransport(url: string, init: RequestInit): Promise<Response> {
  const { origin, pathname } = new URL(url);
  if (!onNative || !officialOEmbed.has(origin + pathname)) return fetch(url, init);
  const response = await CapacitorHttp.get({
    url, responseType: 'text', connectTimeout: 2200, readTimeout: 2200, disableRedirects: true,
    headers: { Accept: 'application/json' },
  });
  if (response.status !== 200) return new Response(null, { status: 502 });
  const body = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
  return new Response(body.slice(0, MAX_BYTES), { headers: response.headers });
}

export const getLinkPreview = createPreviewFetcher(deviceTransport);
