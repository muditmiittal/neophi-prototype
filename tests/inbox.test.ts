import { describe, expect, it } from 'vitest';
import { applyTriage, describeAction, inboxQueue, inInbox, undoTriage, type TriageAction } from '../src/lib/inbox';
import { resurfaceReasons } from '../src/lib/resurface';
import { capture, getState, triageMemory, undoTriageAction } from '../src/store/store';
import type { Memory } from '../src/store/types';

// Synthetic memories only.
const memory = (patch: Partial<Memory> = {}): Memory => ({
  id: 'm1', createdAt: '2026-12-20T10:00:00.000Z', title: 'Sample save', sample: false, source: { channel: 'import', platform: 'web', url: 'https://example.com/a' },
  mediaKind: 'none', note: '  मेरे शब्द · keep exactly  ', extraNotes: [{ text: 'second thought', at: '2026-12-20T11:00:00.000Z' }], noteLanguage: 'hinglish', chosenIntent: null, private: false,
  status: 'ready', sourceNow: 'unsupported', analysis: null, categoryId: null, categoryPinned: false, projectIds: [], momentPins: [], ledger: [], triage: 'inbox', ...patch,
});
const stamp = (n: number) => ({ at: `2026-12-22T10:00:0${n}.000Z`, entryId: `l-test-${n}` });
const words = (m: Memory) => ({ note: m.note, extraNotes: m.extraNotes });

describe('which saves are in the Inbox', () => {
  it('holds saves marked inbox and older unsorted own saves, not samples, kept or archived ones', () => {
    expect(inInbox(memory())).toBe(true);
    expect(inInbox(memory({ triage: 'kept' }))).toBe(false);
    expect(inInbox(memory({ triage: 'archived' }))).toBe(false);
    expect(inInbox(memory({ triage: undefined }))).toBe(true);
    expect(inInbox(memory({ triage: undefined, sample: true }))).toBe(false);
    expect(inInbox(memory({ triage: undefined, categoryId: 'c1' }))).toBe(false);
    expect(inInbox(memory({ triage: undefined, categoryPinned: true }))).toBe(false);
  });
  it('orders newest first and leaves out everything else', () => {
    const q = inboxQueue([memory({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' }), memory({ id: 'kept', triage: 'kept' }), memory({ id: 'new', createdAt: '2026-12-21T00:00:00.000Z' })]);
    expect(q.map((m) => m.id)).toEqual(['new', 'old']);
  });
});

describe('triage actions', () => {
  const cases: [TriageAction, Partial<Memory>][] = [
    [{ kind: 'keep' }, { triage: 'kept', categoryId: null, projectIds: [] }],
    [{ kind: 'archive' }, { triage: 'archived', categoryId: null, projectIds: [] }],
    [{ kind: 'move', target: { kind: 'category', id: 'c1', name: 'Sample trips' } }, { triage: 'kept', categoryId: 'c1', categoryPinned: true }],
    [{ kind: 'move', target: { kind: 'project', id: 'p1', name: 'Sample project' } }, { triage: 'kept', projectIds: ['p1'] }],
  ];
  it.each(cases)('%o takes it out of the Inbox, writes the ledger and never touches the user\'s words', (action, expected) => {
    const before = memory();
    const { memory: after, undo } = applyTriage(before, action, stamp(1));
    expect(after).toMatchObject(expected);
    expect(inInbox(after)).toBe(false);
    expect(words(after)).toEqual(words(before));
    expect(after.ledger.at(-1)).toMatchObject({ id: 'l-test-1', actor: 'you' });
    expect(undo).toMatchObject({ memoryId: 'm1', entryId: 'l-test-1', action });
    expect(before.triage).toBe('inbox'); // pure: the input is not changed
  });
  it.each(cases)('undo of %o puts it back exactly', (action) => {
    const before = memory({ categoryId: null, projectIds: ['p0'] });
    const { memory: after, undo } = applyTriage(before, action, stamp(1));
    const back = undoTriage(after, undo!, stamp(2));
    expect(back.triage).toBe('inbox');
    expect(back.categoryId).toBe(before.categoryId);
    expect(back.categoryPinned).toBe(before.categoryPinned);
    expect(back.projectIds).toEqual(['p0']);
    expect(words(back)).toEqual(words(before));
    expect(back.ledger.find((e) => e.id === 'l-test-1')?.undone).toBe(true);
    expect(back.ledger.at(-1)?.what).toBe(`You undid "${describeAction(action)}". It is back in the Inbox.`);
    expect(inInbox(back)).toBe(true);
  });
  it('undo does not remove a project the save was already in', () => {
    const before = memory({ projectIds: ['p1'] });
    const { memory: after, undo } = applyTriage(before, { kind: 'move', target: { kind: 'project', id: 'p1', name: 'Sample project' } }, stamp(1));
    expect(after.projectIds).toEqual(['p1']);
    expect(undoTriage(after, undo!, stamp(2)).projectIds).toEqual(['p1']);
  });
  it('undo for another memory changes nothing', () => {
    const { undo } = applyTriage(memory(), { kind: 'keep' }, stamp(1));
    const other = memory({ id: 'm2', triage: 'kept' });
    expect(undoTriage(other, undo!, stamp(2))).toBe(other);
  });
  it('a private save is never sorted into a category', () => {
    const m = memory({ private: true });
    const r = applyTriage(m, { kind: 'move', target: { kind: 'category', id: 'c1', name: 'Sample trips' } }, stamp(1));
    expect(r.undo).toBeNull();
    expect(r.memory).toBe(m);
  });
  it('an archived save is not resurfaced', () => {
    const pinned = memory({ momentPins: [{ id: 'p', from: 0, to: 1, label: 'pin' }] });
    expect(resurfaceReasons(pinned, [pinned], new Date('2026-12-22T12:00:00.000Z'))).not.toEqual([]);
    expect(resurfaceReasons({ ...pinned, triage: 'archived' }, [pinned], new Date('2026-12-22T12:00:00.000Z'))).toEqual([]);
  });
});

describe('the store', () => {
  it('puts a new save in the Inbox, and keep then undo round-trips without touching the note', () => {
    const typed = '  कल देखना · sample note  ';
    const { id } = capture({ url: 'https://example.com/inbox-store-test', note: typed, noteLanguage: 'hinglish', chosenIntent: null, isPrivate: true, channel: 'import' });
    const find = () => getState().memories.find((m) => m.id === id)!;
    expect(find().triage).toBe('inbox');
    const undo = triageMemory(id, { kind: 'archive' });
    expect(undo).not.toBeNull();
    expect(find().triage).toBe('archived');
    expect(undoTriageAction(undo!)).toBe(true);
    expect(find().triage).toBe('inbox');
    expect(find().note).toBe(typed);
    expect(triageMemory('missing-id', { kind: 'keep' })).toBeNull();
  });
});
