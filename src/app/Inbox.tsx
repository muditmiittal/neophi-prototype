// Inbox triage (SCREEN_SPEC section 5): one save at a time, with Archive, Move and Keep buttons.
// A sideways swipe on a touch screen does the same as the buttons (right keeps, left archives);
// every gesture has a button, and the last action can be undone.

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { describeAction, inboxQueue, type TriageAction, type TriageUndo } from '../lib/inbox';
import { fmtDate } from '../lib/reason';
import { resurface } from '../lib/resurface';
import { triageMemory, undoTriageAction, useStore } from '../store/store';
import type { Memory } from '../store/types';
import { hasReelCover, ReelMedia } from './ReelMedia';
import { EmptyState, PLATFORM_LABEL, ReasonLine, Thumb } from './ui';

const CHANNEL_LABEL: Record<Memory['source']['channel'], string> = {
  link: 'Saved link',
  upload: 'Your upload',
  import: 'Imported from a file',
  share: 'From the share sheet',
  dm: 'From an Instagram DM',
};

const SWIPE = 80;

export function Inbox() {
  const { memories, categories, projects, settings } = useStore();
  const queue = inboxQueue(memories);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const [last, setLast] = useState<TriageUndo | null>(null);
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState('');
  const start = useRef<{ x: number; y: number } | null>(null);

  // Stay on the save being looked at even if a new one arrives in the meantime.
  const current = queue.find((m) => m.id === currentId) ?? queue[0];
  const projectsOn = settings.features.projects;

  const act = (action: TriageAction) => {
    if (!current) return;
    const undo = triageMemory(current.id, action);
    if (!undo) return setMessage('That could not be done for this save.');
    setLast(undo);
    setMessage('');
    setDone((n) => n + 1);
    setTarget('');
    setCurrentId(null);
  };

  const undo = () => {
    if (!last) return;
    if (undoTriageAction(last)) {
      setCurrentId(last.memoryId);
      setDone((n) => Math.max(0, n - 1));
      setMessage(`Undone. "${last.title}" is back in the Inbox.`);
    } else setMessage('That save was deleted, so there is nothing to undo.');
    setLast(null);
  };

  const move = () => {
    const [kind, id] = [target.slice(0, 1), target.slice(2)];
    if (kind === 'c') {
      const c = categories.find((x) => x.id === id);
      if (c) act({ kind: 'move', target: { kind: 'category', id: c.id, name: c.name } });
    } else if (kind === 'p') {
      const p = projects.find((x) => x.id === id);
      if (p) act({ kind: 'move', target: { kind: 'project', id: p.id, name: p.name } });
    }
  };

  const status = (
    <p className="inbox-status" role="status" aria-live="polite">
      {last ? (
        <>
          {describeAction(last.action)}: "{last.title}".{' '}
          <button type="button" className="btn btn-small btn-quiet" onClick={undo}>
            <Icon name="undo" /> Undo
          </button>
        </>
      ) : (
        message
      )}
    </p>
  );

  if (!current) {
    const next = resurface(memories, new Date())[0];
    return (
      <div className="inbox">
        <header className="page-top">
          <h1>Inbox</h1>
        </header>
        {status}
        <EmptyState title={done > 0 ? 'Inbox clear' : 'Nothing new'} icon="folder">
          <p>Things you save or import land here first.</p>
          {next && (
            <p>
              Back to this: <Link to={`/app/m/${next.memory.id}`}>{next.memory.title}</Link>. {next.reasons[0]}.
            </p>
          )}
          <div className="empty-actions">
            <Link className="btn" to="/app/library">
              Open the library
            </Link>
            <Link className="btn btn-quiet" to="/app/capture">
              Save something
            </Link>
          </div>
        </EmptyState>
      </div>
    );
  }

  const m = current;
  const position = done + 1;
  const total = done + queue.length;
  const canCategory = !m.private && categories.length > 0;
  const canProject = projectsOn && projects.length > 0;

  return (
    <div className="inbox">
      <header className="page-top">
        <h1>Inbox</h1>
        <p>New saves land here first. Keep, move or archive them one at a time. Nothing is deleted, and your words are never changed.</p>
      </header>

      <p className="inbox-progress">
        <span className="tnum">
          {position} of {total}
        </span>
        <span className="inbox-bar" aria-hidden="true">
          <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
        </span>
      </p>

      <article
        className="index-card inbox-card"
        aria-labelledby={`inbox-title-${m.id}`}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse') start.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const s = start.current;
          start.current = null;
          if (!s) return;
          const dx = e.clientX - s.x;
          const dy = e.clientY - s.y;
          if (Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(dy) * 1.5) act({ kind: dx > 0 ? 'keep' : 'archive' });
        }}
        onPointerCancel={() => {
          start.current = null;
        }}
      >
        {hasReelCover(m) ? (
          <ReelMedia memory={m} />
        ) : (
          <Link to={`/app/m/${m.id}`} className="inbox-pic polaroid" aria-label={`Open ${m.title}`}>
            <Thumb m={m} />
          </Link>
        )}
        <div className="inbox-body">
          <p className="hint">
            {CHANNEL_LABEL[m.source.channel]} · {PLATFORM_LABEL[m.source.platform]} · {fmtDate(m.createdAt)}
            {m.private && ' · Private'}
          </p>
          <h2 id={`inbox-title-${m.id}`}>
            <Link to={`/app/m/${m.id}`}>{m.title}</Link>
          </h2>
          {m.source.url && <p className="inbox-url">{m.source.url}</p>}
          {m.note || m.extraNotes.length > 0 ? (
            <div className="today-words">
              <span className="label">Your words</span>
              {m.note && (
                <p className="today-note" lang={m.noteLanguage === 'hi' ? 'hi' : undefined}>
                  {m.note}
                </p>
              )}
              {m.extraNotes.map((n, i) => (
                <p className="today-note" key={i}>
                  {n.text}
                </p>
              ))}
            </div>
          ) : (
            <p className="hint">No note yet. You can add your words from the memory page.</p>
          )}
          {m.status === 'ready' ? <ReasonLine m={m} projects={projects} /> : m.status === 'analysing' ? <p className="hint">Analysing</p> : null}
        </div>
      </article>

      <div className="inbox-actions" role="group" aria-label="What to do with this save">
        <button type="button" className="btn" onClick={() => act({ kind: 'archive' })}>
          <Icon name="x" /> Archive
        </button>
        {(canCategory || canProject) && (
          <form
            className="inbox-move"
            onSubmit={(e) => {
              e.preventDefault();
              move();
            }}
          >
            <label>
              <span className="sr-only">Move to a category{canProject ? ' or project' : ''}</span>
              <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Move to…</option>
                {canCategory && (
                  <optgroup label="Categories">
                    {categories.map((c) => (
                      <option key={c.id} value={`c:${c.id}`}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {canProject && (
                  <optgroup label="Projects">
                    {projects.map((p) => (
                      <option key={p.id} value={`p:${p.id}`}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            <button type="submit" className="btn" disabled={!target}>
              <Icon name="folder" /> Move
            </button>
          </form>
        )}
        <button type="button" className="btn btn-primary" onClick={() => act({ kind: 'keep' })}>
          <Icon name="check" /> Keep
        </button>
      </div>
      <p className="hint inbox-hint">On a touch screen you can also swipe the card: right keeps, left archives. Archived saves stay in your library and are not resurfaced.</p>
      {status}
    </div>
  );
}
