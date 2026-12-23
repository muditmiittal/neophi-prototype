import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getProvider } from '../ai/provider';
import { cosine } from '../ai/text';
import { Icon } from '../components/Icon';
import { memoryText } from '../lib/categorise';
import { fmtDate } from '../lib/reason';
import { platformSummary, parsePlatform } from '../lib/platforms';
import { indexSaves, searchLibrary } from '../lib/saveSearch';
import { type MatchLane } from '../lib/search';
import { isMeta } from '../lib/urls';
import { useStore } from '../store/store';
import { EmptyState, Thumb } from './ui';

const EXAMPLES = ['red shirt dance last month', 'laal shirt wala dance, pichle mahine', 'kasuri methi', 'subah wala rasta goa', 'बालकनी shelf', 'caption for cafe launch'];
const PAGE_SIZE = 40;

const LANE_CLASS: Record<MatchLane, string> = {
  'Your words': 'you',
  'You chose': 'you',
  'Source shows': 'source',
  'AI suggestion': 'ai',
  'Close in meaning': 'ai',
  When: 'when',
  Category: 'when',
  Title: 'source',
  Tags: 'you',
  Link: 'source',
};

// Embeddings from the Gemini server, cached for the session only.
const vectors = new Map<string, number[]>();

export function SearchPage() {
  const { memories, categories, settings } = useStore();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const platform = parsePlatform(params.get('platform') ?? undefined) ?? undefined;
  const platforms = useMemo(() => platformSummary(memories), [memories]);
  const index = useMemo(() => indexSaves(memories, categories), [memories, categories]);
  const updateQuery = (query: string, source: string | undefined = platform, replace = false) => {
    const next = new URLSearchParams();
    if (query.trim()) next.set('q', query.trim());
    if (source) next.set('platform', source);
    setParams(next, { replace });
  };
  const [text, setText] = useState(q);
  const deferredText = useDeferredValue(text);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [semantic, setSemantic] = useState<Map<string, number> | undefined>();
  const [semanticNote, setSemanticNote] = useState('');

  useEffect(() => setText(q), [q]);
  useEffect(() => setLimit(PAGE_SIZE), [deferredText, platform]);

  const activeQuery = deferredText;

  useEffect(() => {
    let cancelled = false;
    setSemantic(undefined);
    setSemanticNote('');
    if (settings.provider !== 'gemini' || !q.trim()) return;
    const provider = getProvider('gemini');
    (async () => {
      try {
        const qv = await provider.embed(q);
        const scores = new Map<string, number>();
        for (const m of memories.filter((x) => !x.private && !isMeta(x.source.platform))) {
          const key = `${m.id}:${m.analysedAt ?? ''}`;
          let v = vectors.get(key);
          if (!v) vectors.set(key, (v = await provider.embed(memoryText(m))));
          scores.set(m.id, cosine(qv, v));
        }
        if (!cancelled) {
          setSemantic(scores);
          setSemanticNote(`Meaning-based ranking from the Gemini server is on (${qv.length} dimensions).`);
        }
      } catch {
        if (!cancelled) setSemanticNote('The Gemini server did not answer, so this search used word matching only.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [q, settings.provider, memories]);

  // Meaning scores belong to the submitted query, not to words typed since.
  const meaning = activeQuery.trim() === q.trim() ? semantic : undefined;
  const results = useMemo(() => searchLibrary(activeQuery, memories, categories, index, platform, meaning), [activeQuery, memories, categories, index, platform, meaning]);
  const visible = results.slice(0, limit);

  return (
    <div className="search">
      <h1>Find it half remembered</h1>
      <form
        className="search-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          updateQuery(text);
        }}
      >
        <Icon name="search" />
        <input className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Anything you recall" aria-label="What do you remember?" autoFocus />
        <button className="btn btn-primary" type="submit">
          Search
        </button>
      </form>
      <label className="search-platform">
        <span>Platform</span>
        <select className="select" value={platform ?? ''} onChange={(event) => updateQuery(text, event.target.value)}>
          <option value="">All platforms</option>
          {platforms.map(({ platform: id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {!activeQuery.trim() && memories.some((m) => m.sample) && <p className="search-examples">
        <span className="hint">Try</span>
        {EXAMPLES.map((e) => (
          <button key={e} type="button" className="chip" onClick={() => updateQuery(e)}>
            {e}
          </button>
        ))}
      </p>}

      {memories.length === 0 ? (
        <EmptyState title="Nothing saved yet" icon="search">
          <p>Once you save a few things, you can find them here by whatever you remember, in English, Hindi or a mix.</p>
          <Link className="btn btn-primary" to="/app/capture">
            <Icon name="plus" /> Save something
          </Link>
        </EmptyState>
      ) : !activeQuery.trim() && !platform ? (
        <EmptyState title="Describe it the way you remember it" icon="search">
          <p>Search a title, note, tag or link, or choose a platform.</p>
        </EmptyState>
      ) : results.length === 0 ? (
        <EmptyState title="Nothing matched" icon="search">
          <p>Try a different word or platform.</p>
        </EmptyState>
      ) : (
        <>
          <p className="hint" role="status">
            {results.length} {results.length === 1 ? 'result' : 'results'}. {semanticNote}
          </p>
          {/* Results appear while typing, so keep the words in the address before leaving: Back returns to this list. */}
          <ol className="results" onClickCapture={() => { if (text.trim() !== q) updateQuery(text, platform, true); }}>
            {visible.map(({ memory: m, reasons }) => (
              <li key={m.id} className="result index-card">
                <Link to={`/app/m/${m.id}`} className="result-pic polaroid" aria-hidden="true" tabIndex={-1}>
                  <Thumb m={m} />
                </Link>
                <div>
                  <h2>
                    <Link to={`/app/m/${m.id}`}>{m.title}</Link>
                  </h2>
                  <p className="mcard-meta">
                    <span>{fmtDate(m.createdAt)}</span>
                    <span>{categories.find((c) => c.id === m.categoryId)?.name ?? (m.private ? 'Private' : 'Not sure yet')}</span>
                    {m.sample && <span className="stamp">Sample</span>}
                  </p>
                  {reasons.length > 0 && <div className="result-why">
                    <h3>Why this matched</h3>
                    <ul>
                      {reasons.map((r, i) => (
                        <li key={i} className={`match match-${LANE_CLASS[r.lane]}`}>
                          <b>{r.lane}</b>
                          <span>{r.text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>}
                </div>
              </li>
            ))}
          </ol>
          {results.length > visible.length && (
            <p className="search-more">
              <button type="button" className="btn btn-quiet" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                Show {Math.min(PAGE_SIZE, results.length - visible.length)} more ({results.length - visible.length} left)
              </button>
            </p>
          )}
        </>
      )}
    </div>
  );
}
