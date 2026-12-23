// First run: who sees the welcome screen, and what each app screen is called in the tab or task switcher.

import type { AppState } from '../store/types';

/** The front door of the app. Only these show the welcome; any other address was asked for by name. */
const FRONT_DOOR = new Set(['/app', '/app/today']);

/**
 * A shared link, bookmark or home-screen shortcut to Inbox, Search or Settings must open that screen, even
 * for someone new. The welcome waits at the front door until they choose a start or save something.
 */
export function showsWelcome(pathname: string, state: Pick<AppState, 'onboarded' | 'memories'>): boolean {
  return !state.onboarded && state.memories.length === 0 && FRONT_DOOR.has(pathname.replace(/\/+$/, ''));
}

const TITLES: [prefix: string, title: string][] = [
  ['/app/inbox', 'Inbox'],
  ['/app/library', 'Library'],
  ['/app/capture', 'Save something'],
  ['/app/m/', 'Saved item'],
  ['/app/p/', 'Saves by source'],
  ['/app/search', 'Search'],
  ['/app/projects', 'Projects'],
  ['/app/settings', 'Settings'],
  ['/app/pro', 'Plans'],
];

export const screenTitle = (pathname: string): string => TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? 'Today';
