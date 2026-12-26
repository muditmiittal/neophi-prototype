import { describe, expect, it } from 'vitest';
import { detailNotices, hasPicture, loadsPreviewAtViewTime, plainCardFacts } from '../src/lib/preview';
import type { Memory } from '../src/store/types';

// Synthetic memories only.
const memory = (patch: Partial<Memory> = {}, source: Partial<Memory['source']> = {}): Memory => ({
  id: 'm1', createdAt: '2026-12-20T10:00:00.000Z', title: 'Sample save', sample: false,
  source: { channel: 'link', platform: 'instagram', url: 'https://www.instagram.com/reel/SAMPLEabc/', ...source },
  mediaKind: 'none', note: '  रील देखनी है · keep exactly\nline two  ', extraNotes: [], noteLanguage: 'hinglish', chosenIntent: null, private: false,
  status: 'ready', sourceNow: 'available', analysis: null, categoryId: null, categoryPinned: false, projectIds: [], momentPins: [], ledger: [], triage: 'kept', ...patch,
});

describe('the plain card', () => {
  it('carries the user\'s note exactly as stored, spaces, line breaks and Devanagari included', () => {
    const m = memory();
    const f = plainCardFacts(m);
    expect(f.words).toBe(m.note);
    expect(f.wordsFrom).toBe('note');
    expect(f).toMatchObject({ platform: 'instagram', platformLabel: 'Instagram', domain: 'instagram.com', savedAt: m.createdAt, private: false });
  });
  it('falls back to a later note, untouched, and to nothing at all when there are no words', () => {
    const later = memory({ note: null, extraNotes: [{ text: ' ', at: 'x' }, { text: '  sent from the DM  ', at: 'y' }] });
    expect(plainCardFacts(later)).toMatchObject({ words: '  sent from the DM  ', wordsFrom: 'later_note' });
    expect(plainCardFacts(memory({ note: '   ' }))).toMatchObject({ words: null, wordsFrom: null });
    expect(plainCardFacts(memory({ note: null }, { platform: 'upload', url: undefined }))).toMatchObject({ words: null, domain: null, platformLabel: 'Your uploads' });
  });
  it('never changes the memory it reads', () => {
    const m = memory({ extraNotes: [{ text: 'b', at: 'y' }] });
    const before = structuredClone(m);
    plainCardFacts(m);
    detailNotices(m, false);
    expect(m).toEqual(before);
  });
  it('is used only where there is no picture', () => {
    expect(hasPicture(memory())).toBe(false);
    expect(hasPicture(memory({ sceneId: 'none' }))).toBe(false);
    expect(hasPicture(memory({ thumb: 'data:image/png;base64,AAAA' }))).toBe(true);
  });
});

describe('item detail states', () => {
  it('says the original is gone, without offering a copy Manikarnika does not have', () => {
    const [n, ...rest] = detailNotices(memory({ sourceNow: 'deleted' }), true);
    expect(rest).toEqual([]);
    expect(n.kind).toBe('source_gone');
    expect(n.body).toContain('Your note and anything you added are kept');
    expect(n.addScreenshot).toBe(false);
  });
  it('names the platform when a preview was not allowed, and offers a screenshot only when there is no picture yet', () => {
    const [n] = detailNotices(memory({ sourceNow: 'private' }), true);
    expect(n).toMatchObject({ kind: 'preview_unavailable', title: "Instagram didn't allow a preview for this post.", addScreenshot: true });
    expect(detailNotices(memory({ sourceNow: 'private', thumb: 'data:image/png;base64,AAAA' }), true)[0].addScreenshot).toBe(false);
    expect(detailNotices(memory({ sourceNow: 'private' }, { platform: 'web', url: 'https://example.com/a' }), true)[0].title).toBe("The site didn't allow a preview for this post.");
  });
  it('asks for a connection only for previews that load at view time', () => {
    expect(detailNotices(memory(), false).map((n) => n.kind)).toEqual(['offline']);
    expect(detailNotices(memory(), true)).toEqual([]);
    expect(detailNotices(memory({ sample: true }), false)).toEqual([]);
    expect(detailNotices(memory({}, { platform: 'web', url: 'https://example.com/a' }), false)).toEqual([]);
    expect(loadsPreviewAtViewTime(memory({}, { url: 'https://evil.example/reel/SAMPLEabc/' }))).toBe(false);
    expect(loadsPreviewAtViewTime(memory({}, { url: 'http://www.instagram.com/reel/SAMPLEabc/' }))).toBe(false);
  });
  it('shows a gone source and the offline state together', () => {
    expect(detailNotices(memory({ sourceNow: 'deleted' }), false).map((n) => n.kind)).toEqual(['source_gone', 'offline']);
  });
  it('says nothing about the source of a private memory: nothing is fetched for it', () => {
    expect(detailNotices(memory({ private: true, sourceNow: 'deleted' }), false)).toEqual([]);
  });
});
