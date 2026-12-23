import type { Memory } from '../store/types';

/** The history line that marks a title as the user's own. */
export const CUSTOM_TITLE = 'You typed a custom title.';

export const hasTypedTitle = (memory: Memory) => memory.ledger.some((l) => l.actor === 'you' && l.what === CUSTOM_TITLE);
