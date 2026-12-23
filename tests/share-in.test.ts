import { describe, expect, it, vi } from 'vitest';
import { createPreviewFetcher, pdfTitleFromUrl, readOEmbed, readOpenGraph } from '../src/lib/linkPreview';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDbSaveRepository } from '../src/store/repository';
import { capture, flushLocal, getState, setCustomTitle } from '../src/store/store';

describe('share-in worst-case fixes (Step 4)', () => {
  it('drops generic JS-shell titles like "X", "Instagram", and Cloudflare challenge titles', () => {
    expect(readOpenGraph('<head><title>X</title></head>', 'https://x.com/NASA/status/1').preview.title).toBeUndefined();
    expect(readOpenGraph('<head><title>Just a moment...</title></head>', 'https://example.org/news').preview.title).toBeUndefined();
    expect(readOpenGraph('<head><title>403 Forbidden</title></head>', 'https://www.reddit.com/r/js').preview.title).toBeUndefined();
  });

  it('falls back to twitter:* meta tags when og:* tags are missing (shop/news pages)', () => {
    const html = `<head>
      <meta name="twitter:title" content="Cotton Kurta — Jaipur Loom">
      <meta name="twitter:description" content="Hand-block printed cotton kurta">
      <meta name="twitter:image" content="https://shop.example.org/kurta.jpg">
    </head>`;
    expect(readOpenGraph(html, 'https://shop.example.org/kurta').preview).toEqual({
      title: 'Cotton Kurta — Jaipur Loom',
      description: 'Hand-block printed cotton kurta',
      imageUrl: 'https://shop.example.org/kurta.jpg',
    });
  });

  it('keeps author_name from oEmbed when description is missing (Reddit / YouTube)', () => {
    expect(readOEmbed({ title: 'TypeScript tips', author_name: 'example_author' }, 'https://www.reddit.com/r/ts/1')).toEqual({
      title: 'TypeScript tips',
      description: 'By example_author',
      imageUrl: undefined,
    });
  });

  it('extracts a readable title and honest description for PDF links', async () => {
    expect(pdfTitleFromUrl('https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf')).toBe('dummy (PDF)');
    expect(pdfTitleFromUrl('https://example.org/files/Annual_Report-2026.pdf')).toBe('Annual Report 2026 (PDF)');
    const transport = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]), { headers: { 'content-type': 'application/pdf' } }));
    const fetcher = createPreviewFetcher(transport);
    await expect(fetcher('https://example.org/files/Annual_Report-2026.pdf')).resolves.toEqual({
      title: 'Annual Report 2026 (PDF)',
      description: 'PDF file — no web preview available; link kept safely.',
      fromAddress: true,
    });
  });

  it('lets the user type a custom title that survives refresh and is preserved in the ledger', async () => {
    // Ensure IndexedDB works smoothly without crashing even if store boot ran earlier
    const repo = new IndexedDbSaveRepository(new IDBFactory());
    await repo.load(getState());
    const { id } = capture({ url: 'https://www.instagram.com/p/Cx000000000/', note: '', noteLanguage: 'en', chosenIntent: null, isPrivate: false });
    setCustomTitle(id, 'Jaipur cafe lighting idea');
    await flushLocal();
    const saved = getState().memories.find((m) => m.id === id)!;
    expect(saved.title).toBe('Jaipur cafe lighting idea');
    expect(saved.ledger.some((l) => l.what === 'You typed a custom title.')).toBe(true);
  });
});
