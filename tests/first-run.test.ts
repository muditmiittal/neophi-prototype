import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { screenTitle, showsWelcome } from '../src/lib/firstRun';
import { addOwnNote, capture, getState } from '../src/store/store';
import type { Memory } from '../src/store/types';

const fresh = { onboarded: false, memories: [] as Memory[] };

describe('who sees the welcome screen', () => {
  it('shows it to a new person at the front door', () => {
    for (const path of ['/app', '/app/', '/app/today']) expect(showsWelcome(path, fresh), path).toBe(true);
  });

  it('opens the screen a link asked for, even for a new person', () => {
    for (const path of ['/app/inbox', '/app/library', '/app/search', '/app/projects', '/app/projects/x', '/app/settings', '/app/pro', '/app/m/x', '/app/p/instagram', '/app/capture', '/app/share'])
      expect(showsWelcome(path, fresh), path).toBe(false);
  });

  it('never comes back once a start was chosen or something is saved', () => {
    expect(showsWelcome('/app', { ...fresh, onboarded: true })).toBe(false);
    expect(showsWelcome('/app', { ...fresh, memories: [{} as Memory] })).toBe(false);
  });

  it('names each screen', () => {
    expect(screenTitle('/app/inbox')).toBe('Inbox');
    expect(screenTitle('/app/projects/x')).toBe('Projects');
    expect(screenTitle('/app/pro')).toBe('Plans');
    expect(screenTitle('/app')).toBe('Today');
  });
});

describe('words added later', () => {
  it('keeps the first note unchanged and stores the next one beside it, exactly as typed', () => {
    const { id } = capture({ url: 'https://example.com/later-words', note: ' पहला note ', noteLanguage: 'hi', chosenIntent: null, isPrivate: true });
    const first = getState().memories.find((m) => m.id === id)!.note;
    addOwnNote(id, '  dusra  note ');
    const after = getState().memories.find((m) => m.id === id)!;
    expect(after.note).toBe(first);
    expect(after.extraNotes.map((n) => n.text)).toEqual(['  dusra  note ']);
  });
});

describe('theme before first paint', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))![1];
  const themeFor = (stored: string | null, systemDark: boolean) => {
    const dataset: Record<string, string> = {};
    runInNewContext(script, { localStorage: { getItem: () => stored }, document: { documentElement: { dataset } }, matchMedia: () => ({ matches: systemDark }) });
    return dataset.theme;
  };
  it('follows the phone until a choice is made, then keeps the choice', () => {
    expect(themeFor(null, true)).toBe('dark');
    expect(themeFor(null, false)).toBe('light');
    expect(themeFor('light', true)).toBe('light');
    expect(themeFor('dark', false)).toBe('dark');
  });
});
