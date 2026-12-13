import { describe, expect, it } from 'vitest';
import { finishedWhileOpen, settledLine } from '../src/lib/settle';

describe('settled line', () => {
  it('names the category a save was sorted into', () => {
    const s = settledLine('Weekend trips', false);
    expect(s.kind).toBe('sorted');
    expect(s.text).toContain('Sorted into Weekend trips');
  });
  it('says a placement the reader chose was kept, not sorted', () => {
    const s = settledLine('Recipes', true);
    expect(s.kind).toBe('kept');
    expect(s.text).toContain('where you put it');
    expect(s.text).not.toContain('Sorted into');
  });
  it('keeps a reader who chose Not sure yet there, without blaming Neophi', () => {
    const s = settledLine(null, true);
    expect(s.kind).toBe('kept');
    expect(s.text).toContain('Not sure yet, where you put it');
  });
  it('says plainly when nothing was chosen', () => {
    const s = settledLine(null, false);
    expect(s.kind).toBe('unsure');
    expect(s.text).toContain('Not sure yet');
  });
});

describe('finished while open', () => {
  it('is true only for analysing to ready', () => {
    expect(finishedWhileOpen('analysing', 'ready')).toBe(true);
    expect(finishedWhileOpen('ready', 'ready')).toBe(false);
    expect(finishedWhileOpen(undefined, 'ready')).toBe(false);
    expect(finishedWhileOpen('analysing', 'error')).toBe(false);
  });
});
