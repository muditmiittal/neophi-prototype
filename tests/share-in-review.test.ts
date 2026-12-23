import { afterEach, describe, expect, it, vi } from 'vitest';
import * as preview from '../src/lib/preview';
import { pdfTitleFromUrl } from '../src/lib/linkPreview';
import { capture, getState, refreshPreview, setCustomTitle } from '../src/store/store';
import type { Memory } from '../src/store/types';

afterEach(() => vi.unstubAllGlobals());

const add = (url: string, sharedTitle?: string) => capture({ url, sharedTitle, note: '', noteLanguage: 'en', chosenIntent: null, isPrivate: false }).id;
const saved = (id: string) => getState().memories.find((m) => m.id === id)!;
const page = (title: string) => vi.fn(async () => new Response(`<head><title>${title}</title></head>`, { headers: { 'content-type': 'text/html' } }));
const blocked = () => vi.fn(async () => { throw new TypeError('Failed to fetch'); });

describe('refreshing a preview', () => {
  it('takes the page title when the user typed none', async () => {
    vi.stubGlobal('fetch', page('Real page title'));
    const id = add('https://example.org/refresh-a');
    await refreshPreview(id);
    expect(saved(id).title).toBe('Real page title');
    expect(saved(id).sourceNow).toBe('available');
  });

  it('never replaces a title the user typed', async () => {
    vi.stubGlobal('fetch', page('Real page title'));
    const id = add('https://example.org/refresh-b');
    setCustomTitle(id, 'मेरा शीर्षक');
    await refreshPreview(id);
    expect(saved(id).title).toBe('मेरा शीर्षक');
  });

  it('names a PDF from its link but does not claim the source was read', async () => {
    vi.stubGlobal('fetch', blocked());
    const id = add('https://example.org/files/Annual_Report-2026.pdf');
    await refreshPreview(id);
    expect(saved(id).title).toBe('Annual Report 2026 (PDF)');
    expect(saved(id).sourceNow).toBe('unsupported');
  });

  it('keeps the title that came with a shared PDF', async () => {
    vi.stubGlobal('fetch', blocked());
    const id = add('https://example.org/files/dl-88213.pdf', 'Cafe licence checklist');
    await refreshPreview(id);
    expect(saved(id).title).toBe('Cafe licence checklist');
  });
});

it('marks a PDF as one even when its name cannot be decoded', () => {
  expect(pdfTitleFromUrl('https://example.org/bad%E0%A4%A.pdf')).toMatch(/ \(PDF\)$/);
});

describe('the line on a card without words', () => {
  const memory = (patch: Partial<Memory> = {}) => ({ sample: false, private: false, sourceNow: 'unsupported', source: { channel: 'link', platform: 'web', url: 'https://example.org/a' }, ...patch }) as Memory;
  const line = (patch?: Partial<Memory>) => preview.noWordsLine(memory(patch));

  it('says there is no preview only after looking for one', () => {
    expect(line()).toBe('No note');
    expect(line({ previewCheckedAt: '2026-12-23T00:00:00.000Z' })).toMatch(/^No preview from this site/);
    expect(line({ previewCheckedAt: '2026-12-23T00:00:00.000Z', imageUrl: 'https://example.org/a.jpg' })).toBe('No note');
  });

  it('says nothing about a site for private saves and uploads', () => {
    expect(line({ private: true })).toBe('No note');
    expect(line({ source: { channel: 'upload', platform: 'upload' } })).toBe('No note');
  });

  it('is honest that Meta links are kept without a preview', () => {
    expect(line({ source: { channel: 'link', platform: 'instagram', url: 'https://www.instagram.com/p/a/' } })).toMatch(/^Link kept only/);
  });
});
