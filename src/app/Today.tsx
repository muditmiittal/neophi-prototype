import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { Link } from 'react-router-dom';
import { dueToday, resurface, weeklyRecap } from '../lib/resurface';
import { addOwnNote, doneResurface, restoreResurface, setReminder, snoozeResurface, useStore } from '../store/store';
import { axisOf, dragOpacity, leftLine, releaseOutcome, type LeftCard } from '../lib/swipe';
import type { Memory } from '../store/types';
import { hasReelCover, ReelMedia } from './ReelMedia';
import { NoteInput } from './NoteInput';

export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 30_000);
    window.addEventListener('focus', tick);
    return () => { clearInterval(timer); window.removeEventListener('focus', tick); };
  }, []);
  return now;
}

function AddWords({ memory }: { memory: Memory }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  return editing ? <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) addOwnNote(memory.id, note); }}>
    <label className="field"><span>Your exact words</span><NoteInput value={note} onChange={setNote} lang={memory.noteLanguage === 'hi' ? 'hi' : undefined} /></label>
    <button className="btn btn-small" disabled={!note.trim()}>Keep my words</button>{' '}
    <button type="button" className="btn btn-small btn-quiet" onClick={() => setEditing(false)}>Cancel</button>
  </form> : <button className="btn btn-small" onClick={() => setEditing(true)}>Add your words</button>;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A "Back to this" card that a finger can slide aside, as a shortcut for its
 * own "Not now" button. Touch and pen only, so a mouse still selects text;
 * a vertical drag stays a scroll (touch-action: pan-y). The card follows the
 * finger even with reduced motion, since that is the person moving it, but it
 * does not fly off or spring back: it simply goes, or returns.
 */
function SwipeAway({ onAway, children }: { onAway: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; axis: 'x' | 'y' | null; lastX: number; lastT: number; speed: number } | null>(null);
  const moved = useRef(false);
  const place = (dx: number) => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = dx ? `translateX(${dx}px)` : '';
    el.style.opacity = dx ? String(dragOpacity(dx, el.offsetWidth)) : '';
  };
  const settle = (dx: number, away: boolean) => {
    const el = ref.current;
    if (!el) return;
    const width = el.offsetWidth;
    const to = away ? Math.sign(dx) * width * 1.1 : 0;
    if (reducedMotion() || typeof el.animate !== 'function') {
      place(0);
      if (away) onAway();
      return;
    }
    const motion = el.animate(
      [{ transform: `translateX(${dx}px)`, opacity: dragOpacity(dx, width) }, { transform: `translateX(${to}px)`, opacity: away ? 0 : 1 }],
      { duration: away ? 180 : 160, easing: away ? 'ease-in' : 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' },
    );
    place(0);
    motion.finished.then(() => (away ? onAway() : motion.cancel()), () => undefined);
  };
  return <div
    ref={ref}
    className="swipe-away"
    onPointerDown={(e) => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      if ((e.target as Element).closest('button, input, textarea, select, summary, [contenteditable]')) return;
      drag.current = { x: e.clientX, y: e.clientY, axis: null, lastX: e.clientX, lastT: e.timeStamp, speed: 0 };
      moved.current = false;
    }}
    onPointerMove={(e) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      d.axis ??= axisOf(dx, e.clientY - d.y);
      if (d.axis === 'y') { drag.current = null; return; }
      if (d.axis !== 'x') return;
      if (!moved.current) {
        moved.current = true;
        try { ref.current?.setPointerCapture(e.pointerId); } catch { /* an unknown pointer: follow without capture */ }
      }
      const dt = e.timeStamp - d.lastT;
      if (dt > 0) d.speed = (e.clientX - d.lastX) / dt;
      d.lastX = e.clientX;
      d.lastT = e.timeStamp;
      place(dx);
    }}
    onPointerUp={(e) => {
      const d = drag.current;
      drag.current = null;
      if (!d || d.axis !== 'x') return;
      const dx = e.clientX - d.x;
      settle(dx, releaseOutcome(dx, ref.current?.offsetWidth ?? 0, d.speed) === 'away');
    }}
    onPointerCancel={() => { drag.current = null; place(0); }}
    onClickCapture={(e) => {
      // A swipe that began on the title link is not a tap on it.
      if (moved.current) { e.preventDefault(); e.stopPropagation(); moved.current = false; }
    }}
  >{children}</div>;
}

export function Today() {
  const { memories, categories } = useStore();
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const counts = new Map<string, number>();
  for (const memory of memories) {
    if (!memory.private && memory.categoryId) counts.set(memory.categoryId, (counts.get(memory.categoryId) ?? 0) + 1);
  }
  const browseCategories = categories.filter((category) => counts.has(category.id));
  const selected = browseCategories.find((category) => category.id === categoryId);
  const now = useNow();
  const picks = resurface(memories, now);
  const due = memories.filter((m) => dueToday(m.reminderAt, now));
  const arrived = memories.filter((m) => ['dm', 'share'].includes(m.source.channel) && Date.parse(m.createdAt) <= now.getTime() && now.getTime() - Date.parse(m.createdAt) <= 86_400_000);
  const needs = memories.filter((m) => !m.note?.trim());
  const recap = weeklyRecap(memories, now);
  const [left, setLeft] = useState<LeftCard | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const leave = (m: Memory, kind: LeftCard['kind']) => {
    const before = { resurfaceSnoozedUntil: m.resurfaceSnoozedUntil, resurfaceDoneAt: m.resurfaceDoneAt };
    if (kind === 'snoozed') snoozeResurface(m.id);
    else doneResurface(m.id);
    setLeft({ id: m.id, title: m.title, kind, before });
  };
  const undo = () => {
    if (!left) return;
    restoreResurface(left.id, left.before);
    setRestored(left.id);
    setLeft(null);
  };
  // The button that was pressed has gone with its card, so focus goes to Undo;
  // after Undo, back to the card that returned.
  useEffect(() => { if (left) undoRef.current?.focus(); }, [left]);
  useEffect(() => {
    if (!restored) return;
    document.querySelector<HTMLElement>(`[data-memory="${CSS.escape(restored)}"] h3 a`)?.focus();
    setRestored(null);
  }, [restored]);
  const card = (m: Memory, content?: React.ReactNode) => <article className="index-card today-card" key={m.id} data-memory={m.id}>
    {hasReelCover(m) && <ReelMedia memory={m} />}
    <p className="hint">Saved {new Date(m.createdAt).toLocaleDateString('en-GB')}{m.sample && <span className="stamp">Sample</span>}{m.private && ' · Private'}</p>
    <h3><Link to={`/app/m/${m.id}`}>{m.title}</Link></h3>
    {(m.note || m.extraNotes.length > 0) && <div className="today-words">
      <span className="label">Your words</span>
      {m.note && <p className="today-note">{m.note}</p>}
      {m.extraNotes.map((note, index) => <p className="today-note" key={index}>{note.text}</p>)}
    </div>}
    {content}
  </article>;
  return <div className="today">
    <header className="page-top"><p className="label">A little space to remember</p><h1>Today</h1><p>Pick up a thought when it is useful to you.</p><Link className="btn btn-primary" to="/app/capture">Save something</Link></header>
    {browseCategories.length > 0 && <div className="today-filters" role="group" aria-label="Browse Today by category">
      <button className="btn btn-small" type="button" aria-pressed={!selected} onClick={() => setCategoryId(null)}>All activity</button>
      {browseCategories.map((category) => <button className="btn btn-small" key={category.id} type="button" aria-pressed={selected?.id === category.id} onClick={() => setCategoryId(category.id)}>
        {category.name} <span className="tnum">{counts.get(category.id)}</span>
      </button>)}
    </div>}
    {selected ? <section aria-labelledby="today-category-title">
      <h2 id="today-category-title">{selected.name}</h2>
      <div className="today-grid">{memories.filter((m) => !m.private && m.categoryId === selected.id).map((m) => card(m))}</div>
    </section> : <>
    {now.getDay() === 0 && <section className="index-card weekly"><h2>Weekly recap</h2><p>{recap.saved} saved this week · {recap.projects} projects touched</p><p className="hint">Your own saves, Monday to now. Sample saves are excluded.</p>{recap.picks.length > 0 && <><h3>Back to these</h3><ul>{recap.picks.map(({ memory, reasons }) => <li key={memory.id}><Link to={`/app/m/${memory.id}`}>{memory.title}</Link> — {reasons[0]}</li>)}</ul></>}</section>}
    {due.length > 0 && <section aria-labelledby="due-title"><h2 id="due-title">Due now</h2><div className="today-grid">{due.map((m) => card(m, <><p className="hint">Reminder: {new Date(m.reminderAt!).toLocaleString('en-GB')}</p><button className="btn btn-small" onClick={() => setReminder(m.id, null)}>Done with reminder</button></>))}</div></section>}
    {(picks.length > 0 || left) && <section aria-labelledby="back-title"><h2 id="back-title">Back to this</h2>
      {picks.length > 0 && <p className="hint swipe-hint">Slide a card aside for Not now.</p>}
      <div role="status" className="today-undo-region">{left && <p className="today-undo"><span>{leftLine(left)}</span> <button ref={undoRef} type="button" className="btn btn-small btn-quiet" onClick={undo}>Undo</button></p>}</div>
      <div className="today-grid">{picks.map(({ memory: m, reasons }) => <SwipeAway key={m.id} onAway={() => leave(m, 'snoozed')}>{card(m, <>
      <p className="today-reason">{reasons[0]}</p>
      <details><summary>Why this came back</summary><ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul><p className="hint">Daily selection from stored dates, projects, categories and pins. Earlier opens were not tracked before this update.</p></details>
      <Link className="today-ledger" to={`/app/m/${m.id}#ledger`}>What happened here · {m.ledger.at(-1)?.what ?? 'Saved on this device'} → Ledger</Link>
      <div className="today-actions"><button className="btn btn-small btn-quiet" onClick={() => leave(m, 'snoozed')}><Icon name="clock" /> Not now</button><button className="btn btn-small" onClick={() => leave(m, 'done')}><Icon name="check" /> Done</button></div>
    </>)}</SwipeAway>)}</div></section>}
    {arrived.length > 0 && <section aria-labelledby="arrived-title"><h2 id="arrived-title">Just arrived</h2><div className="today-grid">{arrived.map((m) => card(m, <p className="hint">From {m.source.channel === 'dm' ? 'Instagram DM' : 'the share sheet'}{!m.note && ' · No note added'}</p>))}</div></section>}
    {needs.length > 0 && <section aria-labelledby="words-title"><h2 id="words-title">Needs your words</h2><div className="today-grid">{needs.map((m) => card(m, <AddWords memory={m} />))}</div></section>}
    {!due.length && !picks.length && !left && !arrived.length && !needs.length && <p className="index-card weekly">Nothing needs your attention today; save a thought whenever one comes along.</p>}
    </>}
  </div>;
}
