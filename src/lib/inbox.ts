// Inbox triage (SCREEN_SPEC section 5): new and unsorted saves wait here until the user keeps, moves or
// archives them, one at a time. Every function below is pure: a memory in, a new memory out.
// None of them touches the user's words (`note`, `extraNotes`); the tests check that.

import type { LedgerEntry, Memory, TriageState } from '../store/types';

export interface TriageTarget {
  kind: 'category' | 'project';
  id: string;
  name: string;
}

export type TriageAction = { kind: 'keep' } | { kind: 'archive' } | { kind: 'move'; target: TriageTarget };

/** What undo needs: the fields the action changed, as they were before, and the ledger line it wrote. */
export interface TriageUndo {
  memoryId: string;
  title: string;
  action: TriageAction;
  entryId: string;
  before: Pick<Memory, 'categoryId' | 'categoryPinned' | 'projectIds'> & { triage: TriageState | undefined };
}

export interface Stamp {
  /** ISO time of the action. */
  at: string;
  /** Id for the ledger line, made by the caller so these functions stay pure. */
  entryId: string;
}

/**
 * In the Inbox: anything marked 'inbox', plus older own saves from before the Inbox existed that were
 * never sorted (no category, not placed by hand). Sample saves and saves still being analysed for the
 * first time without a mark are left out.
 */
export function inInbox(m: Memory): boolean {
  if (m.triage) return m.triage === 'inbox';
  return !m.sample && !m.private && m.categoryId === null && !m.categoryPinned && m.status === 'ready';
}

/** The Inbox, newest first, the same order as the Library. */
export function inboxQueue(memories: Memory[]): Memory[] {
  return memories.filter(inInbox).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export function describeAction(action: TriageAction): string {
  if (action.kind === 'keep') return 'Kept';
  if (action.kind === 'archive') return 'Archived';
  return action.target.kind === 'project' ? `Added to the project "${action.target.name}"` : `Moved to "${action.target.name}"`;
}

const line = (stamp: Stamp, what: string): LedgerEntry => ({ id: stamp.entryId, at: stamp.at, actor: 'you', what });

/** Applies one triage action. Returns the memory unchanged (and no undo) when the action does not apply. */
export function applyTriage(m: Memory, action: TriageAction, stamp: Stamp): { memory: Memory; undo: TriageUndo | null } {
  if (action.kind === 'move' && action.target.kind === 'category' && m.private) return { memory: m, undo: null }; // private saves are never sorted into categories
  const before: TriageUndo['before'] = { triage: m.triage, categoryId: m.categoryId, categoryPinned: m.categoryPinned, projectIds: m.projectIds };
  let next: Memory;
  let what: string;
  if (action.kind === 'keep') {
    next = { ...m, triage: 'kept' };
    what = 'You kept it from the Inbox.';
  } else if (action.kind === 'archive') {
    next = { ...m, triage: 'archived' };
    what = 'You archived it from the Inbox. It is still in your library, and it will not be resurfaced.';
  } else if (action.target.kind === 'category') {
    next = { ...m, triage: 'kept', categoryId: action.target.id, categoryPinned: true };
    what = `You moved it from the Inbox to "${action.target.name}". It stays there: automatic sorting will not move it.`;
  } else {
    const projectIds = m.projectIds.includes(action.target.id) ? m.projectIds : [...m.projectIds, action.target.id];
    next = { ...m, triage: 'kept', projectIds };
    what = `You added it from the Inbox to the project "${action.target.name}".`;
  }
  return { memory: { ...next, ledger: [...m.ledger, line(stamp, what)] }, undo: { memoryId: m.id, title: m.title, action, entryId: stamp.entryId, before } };
}

/** Puts back exactly the fields the action changed, marks its ledger line undone and says so in the ledger. */
export function undoTriage(m: Memory, undo: TriageUndo, stamp: Stamp): Memory {
  if (m.id !== undo.memoryId) return m;
  const { before } = undo;
  // A project added by the action is removed; any other project change since then is left alone.
  const added = undo.action.kind === 'move' && undo.action.target.kind === 'project' && !before.projectIds.includes(undo.action.target.id) ? undo.action.target.id : null;
  const projectIds = added ? m.projectIds.filter((p) => p !== added) : m.projectIds;
  // A save from before the Inbox existed had no mark; it was in the Inbox, so it goes back marked 'inbox'.
  const restored: Memory = { ...m, triage: before.triage ?? 'inbox', projectIds };
  if (undo.action.kind === 'move' && undo.action.target.kind === 'category') {
    restored.categoryId = before.categoryId;
    restored.categoryPinned = before.categoryPinned;
  }
  const ledger = m.ledger.map((e) => (e.id === undo.entryId ? { ...e, undone: true } : e));
  return { ...restored, ledger: [...ledger, line(stamp, `You undid "${describeAction(undo.action)}". It is back in the Inbox.`)] };
}
