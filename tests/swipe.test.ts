import { describe, expect, it } from 'vitest';
import { axisOf, dragOpacity, leftLine, releaseOutcome } from '../src/lib/swipe';

describe('swiping a resurfaced card aside', () => {
  it('waits until the finger has moved before deciding the axis', () => {
    expect(axisOf(4, 3)).toBeNull();
    expect(axisOf(30, 5)).toBe('x');
    expect(axisOf(5, 30)).toBe('y');
    expect(axisOf(20, 18)).toBe('y');
  });

  it('a long drag or a quick flick leaves; a short slow one springs back', () => {
    expect(releaseOutcome(120, 300, 0)).toBe('away');
    expect(releaseOutcome(-120, 300, 0)).toBe('away');
    expect(releaseOutcome(60, 300, 0.1)).toBe('back');
    expect(releaseOutcome(60, 300, 1)).toBe('away');
    expect(releaseOutcome(30, 300, 1)).toBe('back');
    expect(releaseOutcome(60, 300, -1)).toBe('back');
  });

  it('fades as it travels but stays readable', () => {
    expect(dragOpacity(0, 300)).toBe(1);
    expect(dragOpacity(150, 300)).toBe(0.5);
    expect(dragOpacity(600, 300)).toBe(0.35);
    expect(dragOpacity(50, 0)).toBe(1);
  });

  it('says what happened in words', () => {
    expect(leftLine({ title: 'Tea', kind: 'snoozed' })).toBe('“Tea” will come back in 7 days.');
    expect(leftLine({ title: 'Tea', kind: 'done' })).toBe('“Tea” will not come back on its own.');
  });
});
