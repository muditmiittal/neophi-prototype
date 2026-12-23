// Small questions about the browser, safe to ask where there is none (tests, server rendering).

/** True when Back stays inside the app: the router numbers its own history entries from 0. */
export const canGoBack = (): boolean => typeof window !== 'undefined' && (window.history.state?.idx ?? 0) > 0;

export const isWide = (): boolean => typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
