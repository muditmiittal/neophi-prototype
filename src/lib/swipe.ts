// Swiping a "Back to this" card away on Today, with undo.
//
// The swipe is a touch shortcut for the card's own "Not now" button, never
// the only way: the buttons stay, and the undo line works from the keyboard.
// These are the pure parts; Today.tsx holds the pointer handling.

/** Past this share of the card's width, a released drag counts as a swipe. */
export const SWIPE_SHARE = 0.35;
/** A quick flick counts too, in px per ms, if it has moved this far. */
export const FLICK_SPEED = 0.6;
export const FLICK_MIN = 48;
/** Movement before a drag is decided to be sideways or a scroll. */
export const SLOP = 10;

/** Whether a gesture that has moved (dx, dy) is a sideways drag, a scroll, or not yet known. */
export function axisOf(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
}

/** What a released sideways drag does: leave, or spring back. */
export function releaseOutcome(dx: number, width: number, speed: number): 'away' | 'back' {
  if (width > 0 && Math.abs(dx) >= width * SWIPE_SHARE) return 'away';
  if (Math.abs(speed) >= FLICK_SPEED && Math.abs(dx) >= FLICK_MIN && Math.sign(speed) === Math.sign(dx)) return 'away';
  return 'back';
}

/** The card fades as it travels, so it is clear it is going somewhere. */
export function dragOpacity(dx: number, width: number): number {
  if (width <= 0) return 1;
  return Math.max(0.35, 1 - Math.abs(dx) / width);
}

export type LeftCard = {
  id: string;
  title: string;
  kind: 'snoozed' | 'done';
  /** What the memory held before, so undo restores it exactly. */
  before: { resurfaceSnoozedUntil?: string; resurfaceDoneAt?: string };
};

/** The line that says what happened, and offers undo. */
export function leftLine(card: Pick<LeftCard, 'title' | 'kind'>): string {
  return card.kind === 'snoozed'
    ? `“${card.title}” will come back in 7 days.`
    : `“${card.title}” will not come back on its own.`;
}
