import '../styles/sources.css';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { CHANNEL_SOURCES, PLATFORM_SOURCES, copiesNeeded, shuffled, sourceCounts, sourceId, weekCounts, usedPlatforms, type SourceDef, type SourceGlyph, type SourceKey } from '../lib/sources';
import type { Memory } from '../store/types';

// Same grid and stroke as components/Icon.tsx. Plain shapes, not brand logos.
const GLYPHS: Record<SourceGlyph, string> = {
  instagram: 'M7.5 3.5h9a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-9a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4zM12 15.6a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2zM16.9 7.1h.01',
  youtube: 'M6.5 5.5h11a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3zM10.3 9.3v5.4l4.6-2.7z',
  web: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3.5 12h17M12 3.2c2.4 2.5 3.6 5.4 3.6 8.8s-1.2 6.3-3.6 8.8c-2.4-2.5-3.6-5.4-3.6-8.8s1.2-6.3 3.6-8.8z',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  dm: 'M4.5 5h15v10.5H10l-5.5 4z',
  share: 'M12 14.5V3.5M8 7.5l4-4 4 4M7 10.5H5.5v10h13v-10H17',
  import: 'M6 3.5h8l4 4v13H6zM14 3.5v4h4M12 10.5v6.5M9 14l3 3 3-3',
};

export function SourceGlyphIcon({ glyph }: { glyph: SourceGlyph }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={GLYPHS[glyph]} />
    </svg>
  );
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** Stacked tiles of the busiest platforms, then counts read straight from the library. */
export function SourcePill({ memories }: { memories: Memory[] }) {
  const used = usedPlatforms(memories);
  if (!memories.length) return null;
  const sample = memories.some((m) => m.sample);
  return (
    <p className="src-pill">
      <span className="src-stack" aria-hidden="true">
        {used.slice(0, 3).map(({ def }) => (
          <span key={sourceId(def.key)} className={`src-tile src-tile-${def.glyph}`}>
            <SourceGlyphIcon glyph={def.glyph} />
          </span>
        ))}
      </span>
      <span>
        <b className="tnum">{used.length}</b> {used.length === 1 ? 'source' : 'sources'} <span aria-hidden="true">·</span> <b className="tnum">{memories.length}</b> saved
        {sample && <span className="src-pill-note"> (includes samples)</span>}
      </span>
    </p>
  );
}

interface RowProps {
  label: string;
  defs: SourceDef[];
  counts: Map<string, number>;
  week: Map<string, number>;
  reverse?: boolean;
  still: boolean;
  isActive: (k: SourceKey) => boolean;
  onPick: (k: SourceKey) => void;
}

/** Speed in CSS px per second. Slow enough to read a chip as it passes. */
const SPEED = 26;

function RiverRow({ label, defs, counts, week, reverse, still, isActive, onPick }: RowProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const firstSet = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState({ copies: 2, width: 0 });

  useEffect(() => {
    const vp = viewport.current;
    const set = firstSet.current;
    if (!vp || !set || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const width = set.getBoundingClientRect().width;
      const copies = copiesNeeded(vp.clientWidth, width);
      setFit((f) => (f.copies === copies && Math.abs(f.width - width) < 0.5 ? f : { copies, width }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(vp);
    ro.observe(set);
    measure();
    return () => ro.disconnect();
  }, []);

  const copies = still ? 1 : fit.copies;
  const style = fit.width > 0 ? ({ '--shift': `${-fit.width}px`, '--dur': `${(fit.width / SPEED).toFixed(2)}s` } as React.CSSProperties) : undefined;

  const set = (copy: number) => (
    <ul key={copy} ref={copy === 0 ? firstSet : undefined} className="river-set" aria-label={copy === 0 ? label : undefined} aria-hidden={copy === 0 ? undefined : true}>
      {defs.map((def) => {
        const n = counts.get(sourceId(def.key)) ?? 0;
        const w = week.get(sourceId(def.key)) ?? 0;
        return (
          <li key={sourceId(def.key)}>
            <button
              type="button"
              className="river-chip"
              aria-pressed={isActive(def.key)}
              tabIndex={copy === 0 ? undefined : -1}
              onClick={() => onPick(def.key)}
              aria-label={copy === 0 ? `${def.label}, ${n} ${n === 1 ? 'save' : 'saves'}${w > 0 ? `, ${w} this week` : ''}` : undefined}
            >
              <span className={`src-tile src-tile-${def.glyph}`}>
                <SourceGlyphIcon glyph={def.glyph} />
              </span>
              <span>{def.label}</span>
              <span className="river-count tnum">{n}</span>
              {w > 0 && (
                <span className="river-week tnum" title={`${w} this week`}>
                  +{w}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div ref={viewport} className={`river-row${reverse ? ' is-reverse' : ''}`}>
      <div className={`river-track${fit.width > 0 && !still ? ' is-moving' : ''}`} style={style}>
        {Array.from({ length: copies }, (_, i) => set(i))}
      </div>
    </div>
  );
}

/**
 * Two rows of the places Neophi saves from, drifting in opposite directions.
 * Pauses on hover, on keyboard focus, off screen, with the button, and never moves
 * under prefers-reduced-motion. Every chip filters the library to that source.
 */
export function SourceRiver({ memories, isActive, onPick }: { memories: Memory[]; isActive: (k: SourceKey) => boolean; onPick: (k: SourceKey) => void }) {
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [order, setOrder] = useState({ platforms: PLATFORM_SOURCES, channels: CHANNEL_SOURCES });
  const counts = useMemo(() => sourceCounts(memories), [memories]);
  // Read once per library change: a week boundary passing while the page is open only updates on the next save.
  const week = useMemo(() => weekCounts(memories, Date.now()), [memories]);
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const still = reduced;
  return (
    <section ref={box} className="river" aria-labelledby="river-title" data-paused={paused || undefined} data-offscreen={offscreen || undefined} data-still={still || undefined}>
      <div className="river-head">
        <h2 id="river-title" className="river-title">
          Saved from
        </h2>
        <SourcePill memories={memories} />
        <span className="river-ctrl">
          {!still && (
            <button type="button" className="river-btn" aria-pressed={paused} aria-label={paused ? 'Play the moving sources' : 'Pause the moving sources'} onClick={() => setPaused((p) => !p)}>
              {paused ? (
                <Icon name="play" />
              ) : (
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M9 5.5v13M15 5.5v13" />
                </svg>
              )}
            </button>
          )}
          <button type="button" className="river-btn" aria-label="Shuffle the sources" onClick={() => setOrder((o) => ({ platforms: shuffled(o.platforms), channels: shuffled(o.channels) }))}>
            <Icon name="shuffle" />
          </button>
        </span>
      </div>
      <RiverRow label="Platforms" defs={order.platforms} counts={counts} week={week} still={still} isActive={isActive} onPick={onPick} />
      <RiverRow label="Ways in" defs={order.channels} counts={counts} week={week} still={still} isActive={isActive} onPick={onPick} reverse />
    </section>
  );
}
