// Shared pieces of the app: toast, memory card, draft view, two-step confirm.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '../components/Icon';
import { STATE_COPY } from '../components/Lanes';
import { Scene } from '../components/Scene';
import { download } from '../lib/exporting';
import { draftToMarkdown, type Draft } from '../lib/outcomes';
import { morphTo } from '../lib/morph';
import { noWordsLine } from '../lib/preview';
import { fmtDate, reasonOf } from '../lib/reason';
import { PLATFORMS } from '../lib/platforms';
import { hasPicture, plainCardFacts } from '../lib/preview';
import { analyseMemory, getSaveStatus } from '../store/store';
import { DURABILITY_LABEL } from '../store/durability';
import { hasReelCover, ReelMedia } from './ReelMedia';
import type { Category, Memory, Platform, Project } from '../store/types';

export const ToastContext = createContext<(text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export const PLATFORM_LABEL = Object.fromEntries(Object.values(PLATFORMS).map(({ id, label }) => [id, label])) as Record<Platform, string>;

export function useOnline() {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export const PLATFORM_ICON: Partial<Record<Platform, IconName>> = { instagram: 'camera', youtube: 'screen', web: 'globe', upload: 'upload' };

/** A small round source mark. Decorative unless given a label. */
export function PlatformBadge({ platform, label }: { platform: Platform; label?: string }) {
  return (
    <span className="pf-badge" data-platform={platform}>
      <Icon name={(PLATFORM_ICON[platform] ?? 'link')} label={label} />
    </span>
  );
}

/**
 * The plain card (SCREEN_SPEC 7.5): for a save with no stored picture. A platform colour band, a large
 * platform mark, the site, the user's own words in large type (exactly as stored; CSS may clip long ones
 * on small cards, the string is never changed) and the saved date. `hero` is the detail-page size.
 */
export function PlainCard({ m, hero = false }: { m: Memory; hero?: boolean }) {
  const f = plainCardFacts(m);
  const deva = f.words ? /[ऀ-ॿ]/.test(f.words) : false;
  return (
    <span className={`thumb plain${hero ? ' plain-hero' : ''}`} data-platform={f.platform}>
      <span className="plain-band">
        <Icon name={(PLATFORM_ICON[f.platform] ?? 'link')} />
        <span>{f.platformLabel}</span>
        {f.private && <span className="plain-lock"><Icon name="lock" label="Private" /></span>}
      </span>
      <span className="plain-mark" aria-hidden="true">
        <Icon name={f.private ? 'lock' : (PLATFORM_ICON[f.platform] ?? 'link')} />
      </span>
      {f.words ? (
        <span className={`plain-words${deva ? ' deva' : ''}`}>
          <span className="sr-only">{f.wordsFrom === 'later_note' ? 'Your later note: ' : 'Your note: '}</span>
          {f.words}
        </span>
      ) : (
        <span className="plain-words plain-none">{noWordsLine(m)}</span>
      )}
      <span className="plain-foot">
        {f.domain && <span className="plain-domain">{f.domain}</span>}
        <span>Saved {fmtDate(f.savedAt)}</span>
      </span>
    </span>
  );
}

export function ReasonLine({ m, projects }: { m: Memory; projects: Project[] }) {
  const reason = reasonOf({ ...m, projectNames: m.projectIds.map((p) => projects.find((x) => x.id === p)?.name ?? '').filter(Boolean) });
  const deva = /[ऀ-ॿ]/.test(reason.text);
  if (reason.rung === 'said')
    return (
      <p className={`reason reason-said${deva ? ' deva' : ''}`} title="You said it">
        <Icon name="pen" label="You said:" /> {reason.text}
      </p>
    );
  if (reason.rung === 'chose')
    return (
      <p className="reason reason-chose" title="You chose it">
        <Icon name="check" label="You chose:" /> {reason.text}
      </p>
    );
  if (reason.rung === 'inferred')
    return (
      <p className="reason reason-ai" title="AI inferred it">
        <Icon name="spark" label="AI suggestion:" /> {reason.text}
      </p>
    );
  return (
    <p className="reason reason-unknown" title="Unknown">
      <Icon name="question" /> {m.private ? 'Private. AI is off.' : 'No reason recorded'}
    </p>
  );
}

export function LinkPreviewImage({ m, hero = false }: { m: Memory; hero?: boolean }) {
  const [failed, setFailed] = useState(false);
  const online = useOnline();
  if (failed || !online || !m.imageUrl) return <PlainCard m={m} hero={hero} />;
  return <img className="thumb" src={m.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export function Thumb({ m }: { m: Memory }) {
  if (m.thumb) return <img className="thumb" src={m.thumb} alt="" loading="lazy" />;
  if (hasPicture(m)) return <Scene id={m.sceneId!} />;
  if (m.imageUrl && !m.private) return <LinkPreviewImage key={m.imageUrl} m={m} />;
  return <PlainCard m={m} />;
}

export function MemoryCard({ m, categories, projects, view }: { m: Memory; categories: Category[]; projects: Project[]; view: 'grid' | 'list' }) {
  const reel = view === 'grid' && hasReelCover(m);
  const cat = categories.find((c) => c.id === m.categoryId);
  // The plain card already shows the user's words in large type, so the line below it would only repeat them.
  const wordsOnCard = view === 'grid' && !m.thumb && !hasPicture(m) && (reel || m.private || !m.imageUrl) && Boolean(m.note?.trim());
  const navigate = useNavigate();
  return (
    <article
      className={`mcard mcard-${view}${reel ? ' mcard-reel' : ''}${m.status !== 'ready' ? ' is-busy' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/neophi-memory', m.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {reel ? <ReelMedia memory={m} /> : <Link to={`/app/m/${m.id}`} className="mcard-pic polaroid" aria-label={`Open ${m.title}`} onClick={(e) => morphTo(e, navigate, `/app/m/${m.id}`)}>
        <Thumb m={m} />
        {m.mediaKind === 'video' && (m.thumb || (m.sceneId && m.sceneId !== 'none')) && (
          <span className="mcard-play" aria-hidden="true">
            <Icon name="play" />
          </span>
        )}
      </Link>}
      <div className="mcard-body">
        <h3>
          <Link to={`/app/m/${m.id}`}>{m.title}</Link>
        </h3>
        {m.status === 'analysing' ? (
          <p className="reason reason-unknown" role="status">
            <span className="analysing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Analysing
          </p>
        ) : m.status === 'error' ? (
          <p className="reason reason-unknown">
            Analysis did not finish. Your save is kept.{' '}
            <button type="button" className="link-btn" onClick={() => void analyseMemory(m.id)}>
              Try again
            </button>
          </p>
        ) : wordsOnCard ? null : (
          <ReasonLine m={m} projects={projects} />
        )}
        <p className="mcard-meta">
          <span className="mcard-cat">{m.private ? 'Private' : (cat?.name ?? 'Not sure yet')}</span>
          <span>{fmtDate(m.createdAt)}</span>
          <span>{PLATFORM_LABEL[m.source.platform]}</span>
          {(() => {
            // A saved card stays as it was; its own page and Settings say "Saved on this device".
            const durability = getSaveStatus(m.id);
            if (durability.state === 'saved') return null;
            const cls = durability.state === 'needs_help' ? 'stamp stamp-warn' : 'stamp';
            return <span className={cls} title={durability.reason}>{DURABILITY_LABEL[durability.state]}</span>;
          })()}
          {m.sample && <span className="stamp">Sample</span>}
          {m.triage === 'archived' && <span className="stamp">Archived</span>}
          {!m.private && m.sourceNow !== 'available' && m.sourceNow !== 'user_provided' && m.sourceNow !== 'unsupported' && <span className="stamp stamp-warn">{STATE_COPY[m.sourceNow].stamp}</span>}
        </p>
      </div>
    </article>
  );
}

export function DraftView({ draft, mock, onClose }: { draft: Draft; mock?: boolean; onClose?: () => void }) {
  const toast = useToast();
  const md = draftToMarkdown(draft);
  return (
    <section className="draft index-card" aria-label={draft.title}>
      <header>
        <h3>{draft.title}</h3>
        <span className="stamp stamp-teal">{mock ? 'Draft from sample data' : 'Draft'}</span>
      </header>
      <p className="hint">Assembled from text already stored on your memories. Each line says where it comes from. Nothing was looked up or made up.</p>
      {draft.sections.map((s) => (
        <div key={s.heading} className="draft-sec">
          <h4>{s.heading}</h4>
          <ul>
            {s.lines.map((l, i) => (
              <li key={i}>
                <span>{l.text}</span>
                <small>
                  {l.from}
                  {l.memoryId && (
                    <>
                      {' '}
                      <Link to={`/app/m/${l.memoryId}`}>open</Link>
                    </>
                  )}
                </small>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {draft.gaps.length > 0 && (
        <div className="draft-sec draft-gaps">
          <h4>Not known</h4>
          <ul>
            {draft.gaps.map((g) => (
              <li key={g}>
                <span>{g}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="draft-actions">
        <button
          type="button"
          className="btn btn-small btn-quiet"
          onClick={() => {
            navigator.clipboard?.writeText(md).then(
              () => toast('Copied as Markdown.'),
              () => toast('Copy was blocked by the browser. Use Download instead.'),
            );
          }}
        >
          Copy as Markdown
        </button>
        <button type="button" className="btn btn-small btn-quiet" onClick={() => download(`${draft.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`, md, 'text/markdown')}>
          <Icon name="download" /> Download
        </button>
        {onClose && (
          <button type="button" className="btn btn-small btn-quiet" onClick={onClose}>
            Close
          </button>
        )}
      </p>
    </section>
  );
}

export function ConfirmButton({ label, confirm, onConfirm, icon }: { label: string; confirm: string; onConfirm: () => void; icon?: ReactNode }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="btn btn-small btn-danger" onClick={() => setAsking(true)}>
        {icon}
        {label}
      </button>
    );
  return (
    <span className="confirm" role="alertdialog" aria-label={confirm}>
      <span>{confirm}</span>
      <button type="button" className="btn btn-small btn-danger" onClick={onConfirm} autoFocus>
        Yes, delete
      </button>
      <button type="button" className="btn btn-small btn-quiet" onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}

export function EmptyState({ title, children, icon = 'folder' }: { title: string; children: ReactNode; icon?: 'folder' | 'search' | 'offline' | 'question' }) {
  return (
    <div className="empty">
      <Icon name={icon} />
      <h2>{title}</h2>
      {children}
    </div>
  );
}
