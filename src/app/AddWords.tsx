import { useState } from 'react';
import { Icon } from '../components/Icon';
import { addOwnNote } from '../store/store';
import type { Memory } from '../store/types';
import { NoteInput } from './NoteInput';

/** Adds the user's own words to a save, stored exactly as typed. An existing note is never edited: a later one is kept beside it. */
export function AddWords({ memory }: { memory: Memory }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  if (!editing)
    return (
      <button type="button" className="btn btn-small add-words" onClick={() => setEditing(true)}>
        <Icon name="pen" /> {memory.note ? 'Add another note' : 'Add your words'}
      </button>
    );
  return (
    <form
      className="add-words-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!note.trim()) return;
        addOwnNote(memory.id, note);
        setNote('');
        setEditing(false);
      }}
    >
      <label className="field">
        <span>Your exact words</span>
        <NoteInput value={note} onChange={setNote} lang={memory.noteLanguage === 'hi' ? 'hi' : undefined} autoFocus />
      </label>
      <p>
        <button type="submit" className="btn btn-small btn-primary" disabled={!note.trim()}>
          Keep my words
        </button>{' '}
        <button type="button" className="btn btn-small btn-quiet" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </p>
    </form>
  );
}
