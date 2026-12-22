import { APP_NAME } from '../meta';
// Platform view (SCREEN_SPEC 7.1): everything saved from one source, laid out the way that source looks,
// with that source's own sub-filters. Logic lives in src/lib/platforms.ts.

import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { filtersOn, NO_FILTERS, parsePlatform, platformSaves, PLATFORMS, savesCount, subFilters, type PlatformQuery, type StatusFilter } from '../lib/platforms';
import { useStore } from '../store/store';
import type { Platform } from '../store/types';
import { EmptyState, MemoryCard, PlatformBadge } from './ui';

type Look = 'grid' | 'list';
const LOOK_KEY = 'neophi.platformLook';

function readLooks(): Partial<Record<Platform, Look>> {
  try {
    return JSON.parse(localStorage.getItem(LOOK_KEY) ?? '{}') as Partial<Record<Platform, Look>>;
  } catch {
    return {};
  }
}

export function PlatformView() {
  const { platform: param } = useParams();
  const platform = parsePlatform(param);
  const { memories, categories, projects } = useStore();
  const [q, setQ] = useState<PlatformQuery>(NO_FILTERS);
  const [looks, setLooks] = useState(readLooks);

  useEffect(() => {
    setQ(NO_FILTERS);
    if (platform) document.title = `${APP_NAME}: ${PLATFORMS[platform].label}`;
  }, [platform]);

  const all = useMemo(() => (platform ? platformSaves(memories, platform) : []), [memories, platform]);
  const shown = useMemo(() => (platform ? platformSaves(memories, platform, q) : []), [memories, platform, q]);
  const kinds = useMemo(() => (platform ? subFilters(platform, memories) : []), [memories, platform]);

  if (!platform)
    return (
      <EmptyState title={`Not a source ${APP_NAME} knows`} icon="question">
        <p>Saves are grouped by Instagram, YouTube, web pages and your uploads.</p>
        <Link className="btn" to="/app/library">
          Back to the library
        </Link>
      </EmptyState>
    );

  const info = PLATFORMS[platform];
  const defaultLook: Look = info.layout === 'portrait' ? 'grid' : 'list';
  const look = looks[platform] ?? defaultLook;
  const setLook = (l: Look) => {
    const next = { ...looks, [platform]: l };
    setLooks(next);
    try {
      localStorage.setItem(LOOK_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the choice lasts for this visit only.
    }
  };
  const set = (patch: Partial<PlatformQuery>) => setQ((cur) => ({ ...cur, ...patch }));
  const kindLabel = kinds.find((k) => k.id === q.kind)?.label;

  return (
    <div className="pview" data-platform={platform}>
      <p className="detail-back">
        <Link to="/app/library">
          <Icon name="back" /> Library
        </Link>
      </p>
      <header className="pview-head">
        <span className="pview-mark" aria-hidden="true">
          <PlatformBadge platform={platform} />
        </span>
        <div className="pview-title">
          <h1>{info.label}</h1>
          <p className="hint tnum">{savesCount(all.length)}</p>
        </div>
        {info.home && info.openLabel && (
          <a className="btn btn-small" href={info.home} target="_blank" rel="noreferrer noopener">
            {info.openLabel} <Icon name="arrow" />
          </a>
        )}
      </header>
      {info.limits && (
        <p className="pview-limits hint">
          <Icon name="question" /> {info.limits}
        </p>
      )}

      {all.length === 0 ? (
        <EmptyState title={platform === 'web' ? 'No web pages yet' : platform === 'upload' ? 'No uploads yet' : `No ${info.label} saves yet`}>
          <p>{platform === 'upload' ? 'Upload a screenshot or a screen recording, and say why if you like.' : 'Share or paste a link, and it shows up here with the rest from this source.'}</p>
          <p className="empty-actions">
            <Link className="btn btn-primary" to="/app/capture">
              <Icon name="plus" /> Save one
            </Link>
            <Link className="btn" to="/app/library">
              Back to the library
            </Link>
          </p>
        </EmptyState>
      ) : (
        <>
          <div className="lib-tools pview-tools">
            {kinds.length > 1 && (
              <span className="seg pview-kinds" role="group" aria-label={`Kind of ${info.label} save`}>
                <button type="button" aria-pressed={q.kind === 'all'} onClick={() => set({ kind: 'all' })}>
                  All <span className="tnum">{all.length}</span>
                </button>
                {kinds.map((k) => (
                  <button key={k.id} type="button" aria-pressed={q.kind === k.id} onClick={() => set({ kind: k.id })}>
                    {k.label} <span className="tnum">{k.count}</span>
                  </button>
                ))}
              </span>
            )}
            <label className="field-inline">
              <span>Status</span>
              <select className="select" value={q.status} onChange={(e) => set({ status: e.target.value as StatusFilter })}>
                <option value="any">Any status</option>
                <option value="inbox">In the Inbox</option>
                <option value="kept">Kept</option>
                <option value="archived">Archived</option>
              </select>
            </label>
            <button type="button" className="chip" aria-pressed={q.noteOnly} onClick={() => set({ noteOnly: !q.noteOnly })}>
              <Icon name="pen" /> Has my words
            </button>
            <span className="lib-tools-end">
              <label className="field-inline">
                <span>Order</span>
                <select className="select" value={q.order} onChange={(e) => set({ order: e.target.value as PlatformQuery['order'] })}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </select>
              </label>
              <span className="seg" role="group" aria-label="Layout">
                <button type="button" aria-pressed={look === 'grid'} onClick={() => setLook('grid')} aria-label="Grid layout">
                  <Icon name="grid" />
                </button>
                <button type="button" aria-pressed={look === 'list'} onClick={() => setLook('list')} aria-label="List layout">
                  <Icon name="list" />
                </button>
              </span>
            </span>
          </div>

          {shown.length === 0 ? (
            <EmptyState title={`No ${kindLabel ? kindLabel.toLowerCase() : 'saves'} with these filters`} icon="search">
              <p>Try fewer filters, or see everything from {info.label}.</p>
              <button type="button" className="btn" onClick={() => setQ({ ...NO_FILTERS, order: q.order })}>
                Clear filters
              </button>
            </EmptyState>
          ) : (
            <>
              <p className="lib-count hint" role="status">
                {savesCount(shown.length)}
                {filtersOn(q) && (
                  <>
                    {' '}
                    with these filters.{' '}
                    <button type="button" className="link-btn" onClick={() => setQ({ ...NO_FILTERS, order: q.order })}>
                      Clear
                    </button>
                  </>
                )}
              </p>
              <div className={`mgrid mgrid-${look} pview-${look === 'grid' ? 'portrait' : info.layout === 'wide' ? 'wide' : 'list'}`}>
                {shown.map((m) => (
                  <MemoryCard key={m.id} m={m} categories={categories} projects={projects} view={look} />
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
