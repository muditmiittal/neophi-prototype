import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { Detail } from '../src/app/Detail';
import { PlatformView } from '../src/app/PlatformView';
import { getState, seedSamples } from '../src/store/store';

// Renders the new screens on the synthetic sample library, the way the server renders public pages.
const at = (location: string) =>
  renderToStaticMarkup(
    createElement(
      StaticRouter,
      { location },
      createElement(Routes, null, createElement(Route, { path: '/app/p/:platform', element: createElement(PlatformView) }), createElement(Route, { path: '/app/m/:id', element: createElement(Detail) })),
    ),
  );
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

beforeAll(() => seedSamples('all'));

describe('platform view', () => {
  it('shows one source with its count, its own sub-filters, its honest limits line and an Open button', () => {
    const html = at('/app/p/instagram');
    const insta = getState().memories.filter((m) => m.source.platform === 'instagram');
    expect(insta.length).toBeGreaterThan(0);
    for (const text of ['<h1>Instagram</h1>', `${insta.length} saves`, 'Open Instagram', 'Reels', 'Posts', 'Instagram previews are not stored', 'Has my words', 'Grid layout'])
      expect(html).toContain(text);
    expect(html).not.toContain('YouTube');
  });
  it('lays YouTube out as a wide list by default', () => {
    expect(at('/app/p/youtube')).toContain('pview-wide');
  });
  it('says plainly when a source is unknown', () => {
    expect(at('/app/p/unknown')).toContain('Not a source Manikarnika knows');
  });
});

describe('item detail states and the plain card', () => {
  it('shows the source-gone banner and the user\'s note on the plain card, word for word', () => {
    const m = getState().memories.find((x) => x.id === 's-deleted')!;
    const html = at('/app/m/s-deleted');
    expect(html).toContain('The original seems to be gone.');
    expect(html).toContain('plain plain-hero');
    expect(html).toContain(esc(m.note!));
  });
  it('says the platform did not allow a preview and offers a screenshot', () => {
    const html = at('/app/m/s-private-acct');
    expect(html).toContain(esc("Instagram didn't allow a preview for this post."));
    expect(html).toContain('Add screenshot');
  });
  it('keeps a private memory quiet about its source and still shows the plain card', () => {
    const html = at('/app/m/s-private');
    expect(html).not.toContain('detail-notice');
    expect(html).toContain('plain plain-hero');
  });
});
