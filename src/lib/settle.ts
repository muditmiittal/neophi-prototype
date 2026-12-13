/**
 * The line that replaces "Analysing" on a memory's page once the analysis
 * finishes, saying where the save landed.
 *
 * The product's promise is that scattered saves settle into categories; until
 * now the page went quiet when that happened and the result sat further down,
 * in "Where it lives". This names it where the reader was already looking.
 * Every case says only what the store knows: the category's own name, or that
 * nothing was chosen, or that the reader's own placement was kept.
 */
export type Settled = { kind: 'sorted' | 'kept' | 'unsure'; text: string };

export function settledLine(categoryName: string | null, pinned: boolean): Settled {
  if (!categoryName && pinned) return { kind: 'kept', text: 'Analysis finished. It stays in Not sure yet, where you put it.' };
  if (categoryName && pinned) return { kind: 'kept', text: `Analysis finished. It stays in ${categoryName}, where you put it.` };
  if (categoryName) return { kind: 'sorted', text: `Analysis finished. Sorted into ${categoryName}. You can move it under Where it lives.` };
  return { kind: 'unsure', text: 'Analysis finished. Neophi was not sure where this belongs, so it is in Not sure yet. You can choose a category under Where it lives.' };
}

/**
 * True for one memory id once its status has gone from `analysing` to
 * `ready` while the page was open. A memory that was already ready when the
 * page opened never shows the line: there was no wait to end.
 */
export function finishedWhileOpen(previous: string | undefined, now: string | undefined): boolean {
  return previous === 'analysing' && now === 'ready';
}
