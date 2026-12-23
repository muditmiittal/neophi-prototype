import { webUrl } from './urls';

/** Build only official embed URLs for known public permalink shapes. */
export function metaEmbedUrl(raw: string): { url: string; platform: 'Instagram' | 'Facebook' } | null {
  const source = webUrl(raw);
  if (source?.protocol !== 'https:' || source.port) return null;
  if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(source.hostname)) {
    const post = /^\/(reel|reels|p|tv)\/([\w-]+)\/?$/.exec(source.pathname);
    if (!post) return null;
    const route = post[1] === 'reels' ? 'reel' : post[1];
    return { url: `https://www.instagram.com/${route}/${post[2]}/embed/`, platform: 'Instagram' };
  }
  if (!['facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(source.hostname)) return null;
  const video = /^\/reel\/\d+\/?$|^\/[\w.-]+\/videos\/\d+\/?$/.test(source.pathname) ||
    (source.pathname.startsWith('/watch') && /^\d+$/.test(source.searchParams.get('v') ?? ''));
  const post = /^\/(?:[\w.-]+\/posts|groups\/\d+\/posts)\/[\w.-]+\/?$/.test(source.pathname);
  if (!video && !post) return null;
  source.hostname = 'www.facebook.com';
  source.hash = '';
  for (const key of [...source.searchParams.keys()]) if (key !== 'v' || !video) source.searchParams.delete(key);
  return {
    url: `https://www.facebook.com/plugins/${video ? 'video' : 'post'}.php?${new URLSearchParams({ href: source.href })}`,
    platform: 'Facebook',
  };
}
