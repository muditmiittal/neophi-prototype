import { normaliseUrl, webUrl } from './urls';

export interface SharedPayload {
  id?: string;
  url?: string;
  text?: string;
  title?: string;
}

export function extractLink(text: string): string | undefined {
  const direct = webUrl(text);
  if (direct && !/\s/.test(text.trim())) return normaliseUrl(text);
  for (const match of text.matchAll(/https?:\/\/[^\s<>"\u0964]+/gi)) {
    let candidate = match[0].replace(/[.,!?;:'"’”]+$/, '');
    for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      while (candidate.endsWith(close) && candidate.split(close).length > candidate.split(open).length) {
        candidate = candidate.slice(0, -1);
      }
    }
    if (webUrl(candidate)) return normaliseUrl(candidate);
  }
  return undefined;
}

export function sharedLink(payload: SharedPayload): string | undefined {
  return [payload.url, payload.text, payload.title].flatMap((text) => text ? extractLink(text) ?? [] : [])[0];
}

/** Shared source text is never promoted into a user's note. */
export function sharedUrl(params: URLSearchParams): string {
  return sharedLink({
    url: params.get('url') ?? undefined,
    text: params.get('text') ?? undefined,
    title: params.get('title') ?? undefined,
  }) ?? '';
}
