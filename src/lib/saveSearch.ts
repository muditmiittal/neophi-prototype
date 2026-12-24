import { concepts, sameConcept } from '../ai/text';
import { chipLabel } from './reason';
import type { Category, Memory, Platform } from '../store/types';
import { parseQuery, search, type MatchLane, type MatchReason, type SearchHit } from './search';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;
// The quick path must split words exactly as the segmenter does, or a query and a note would disagree.
// eslint-disable-next-line no-control-regex
const NEEDS_SEGMENTER = /[^\x00-\x7f]|[a-z0-9]['":,;][a-z0-9]/;

function tokens(value: string): string[] {
  if (!value) return [];
  const text = value.normalize('NFKC').toLowerCase();
  if (!NEEDS_SEGMENTER.test(text)) {
    return text.match(/[a-z0-9]+/g) ?? [];
  }
  return segmenter
    ? Array.from(segmenter.segment(text.replace(/[._-]/g, ' '))).filter((part) => part.isWordLike).map((part) => part.segment)
    : text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

const fields: { lane: MatchLane; bit: number; text: (m: Memory, catName: string) => string; weight: number; reason: string }[] = [
  { lane: 'Your words', bit: 1 << 0, text: (m) => [m.note, ...m.extraNotes.map((item) => item.text)].join(' '), weight: 4, reason: 'Matches your note' },
  { lane: 'Title', bit: 1 << 1, text: (m) => m.title, weight: 3, reason: 'Matches the title' },
  { lane: 'Tags', bit: 1 << 2, text: (m) => m.tags?.join(' ') ?? '', weight: 3, reason: 'Matches your tags' },
  { lane: 'Link', bit: 1 << 3, text: (m) => m.source.url ?? '', weight: 2, reason: 'Matches the saved link' },
  { lane: 'You chose', bit: 1 << 4, text: (m) => (m.chosenIntent ? chipLabel(m.chosenIntent) : ''), weight: 2, reason: 'Matches your chosen reason' },
  { lane: 'Source shows', bit: 1 << 5, text: (m) => (m.private ? '' : (m.source.caption ?? '')), weight: 1.5, reason: 'Matches the caption' },
  { lane: 'Category', bit: 1 << 6, text: (_m, catName) => catName, weight: 1, reason: 'Matches the category' },
];

const memoryTokenCache = new WeakMap<Memory, string[][]>();
const conceptCache = new WeakMap<Memory, string[]>();

/** Meanings in a save that was never analysed, so "laal" still finds a note that says "red". */
function meanings(memory: Memory): string[] {
  let found = conceptCache.get(memory);
  if (!found) {
    const shown = memory.private ? [] : [memory.source.caption ?? '', memory.title];
    found = [...new Set(concepts([memory.note ?? '', ...memory.extraNotes.map((item) => item.text), memory.chosenIntent ? chipLabel(memory.chosenIntent) : '', ...shown].join(' ')))];
    conceptCache.set(memory, found);
  }
  return found;
}
const queryCache = new WeakMap<Memory[], { catKey: string; query: ReturnType<typeof buildIndex> }>();

export function indexSaves(memories: Memory[], categories: Category[] = []): ReturnType<typeof buildIndex> {
  const catKey = categories.map((c) => `${c.id}:${c.name}`).join('|');
  const existing = queryCache.get(memories);
  if (existing && existing.catKey === catKey) return existing.query;
  const query = buildIndex(memories, categories);
  queryCache.set(memories, { catKey, query });
  return query;
}

function buildIndex(memories: Memory[], categories: Category[]) {
  const catNames = new Map(categories.map((c) => [c.id, c.name]));
  const dictionary = new Map<string, Map<Memory, number>>();
  const platforms = new Map<Platform, Memory[]>();
  const analyzed: Memory[] = [];
  // Read while indexing, not on the first key press.
  const byMeaning = new Map<string, Memory[]>();
  const categoryMeanings = new Map(categories.map((c) => [c.id, concepts(c.name)]));

  for (const memory of memories) {
    const group = platforms.get(memory.source.platform);
    if (group) group.push(memory);
    else platforms.set(memory.source.platform, [memory]);

    if (memory.sample || memory.analysis) analyzed.push(memory);
    else if (memory.chosenIntent || memory.categoryId) {
      for (const concept of new Set([...meanings(memory), ...(categoryMeanings.get(memory.categoryId ?? '') ?? [])])) {
        const group = byMeaning.get(concept);
        if (group) group.push(memory);
        else byMeaning.set(concept, [memory]);
      }
    }

    let indexed = memoryTokenCache.get(memory);
    if (!indexed) {
      indexed = fields.slice(0, 6).map((field) => [...new Set(tokens(field.text(memory, '')))]);
      memoryTokenCache.set(memory, indexed);
    }
    for (let i = 0; i < 6; i++) {
      const bit = fields[i].bit;
      const terms = indexed[i];
      for (let t = 0; t < terms.length; t++) {
        const token = terms[t];
        let postings = dictionary.get(token);
        if (!postings) {
          postings = new Map();
          dictionary.set(token, postings);
        }
        postings.set(memory, (postings.get(memory) ?? 0) | bit);
      }
    }
    if (memory.categoryId && !memory.private) {
      const catName = catNames.get(memory.categoryId);
      if (catName) {
        const catBit = fields[6].bit;
        for (const token of new Set(tokens(catName))) {
          let postings = dictionary.get(token);
          if (!postings) {
            postings = new Map();
            dictionary.set(token, postings);
          }
          postings.set(memory, (postings.get(memory) ?? 0) | catBit);
        }
      }
    }
  }

  const orderedTerms = [...dictionary.keys()].sort();
  const lowerBound = (term: string) => {
    let low = 0;
    let high = orderedTerms.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (orderedTerms[mid] < term) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const find = (query: string, platform?: Platform): SearchHit[] => {
    const terms = [...new Set(tokens(query))];
    if (!terms.length) return platform ? (platforms.get(platform) ?? []).map((memory) => ({ memory, reasons: [], score: 0 })) : [];
    const matches = new Map<Memory, { termCount: number; mask: number }>();

    for (let ti = 0; ti < terms.length; ti++) {
      const term = terms[ti];
      const byTerm = new Map<Memory, number>();
      for (let i = lowerBound(term); orderedTerms[i]?.startsWith(term); i++) {
        const postings = dictionary.get(orderedTerms[i])!;
        for (const [memory, mask] of postings) {
          if (platform && memory.source.platform !== platform) continue;
          // Early exit: for subsequent terms, only consider memories matching all previous terms.
          if (ti > 0 && !matches.has(memory)) continue;
          byTerm.set(memory, (byTerm.get(memory) ?? 0) | mask);
        }
      }
      if (byTerm.size === 0) return [];
      for (const [memory, mask] of byTerm) {
        const hit = matches.get(memory);
        if (hit) {
          hit.termCount++;
          hit.mask |= mask;
        } else {
          matches.set(memory, { termCount: 1, mask });
        }
      }
    }

    const results: SearchHit[] = [];
    for (const [memory, hit] of matches) {
      if (hit.termCount !== terms.length) continue;
      const reasons: MatchReason[] = [];
      let score = terms.length;
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        if (!(hit.mask & f.bit)) continue;
        reasons.push({ lane: f.lane, text: f.reason });
        score += f.weight;
      }
      results.push({ memory, reasons, score });
    }
    return results.sort(compare);
  };

  /** Saves the user sorted or gave a reason to, never analysed, that share every meaning in the query, or any of them. */
  const alike = (terms: string[], share: 'every' | 'some') => {
    const shared = new Map<Memory, number>();
    for (const term of terms) {
      const found = new Set<Memory>();
      for (const [concept, group] of byMeaning) if (sameConcept(term, concept)) for (const memory of group) found.add(memory);
      for (const memory of found) shared.set(memory, (shared.get(memory) ?? 0) + 1);
    }
    return [...shared].filter(([, count]) => share === 'some' || count === terms.length).map(([memory]) => memory);
  };

  return Object.assign(find, { analyzed, alike });
}

const compare = (a: SearchHit, b: SearchHit) => b.score - a.score || b.memory.createdAt.localeCompare(a.memory.createdAt);

/** Keep the prototype's concept, evidence and date matches alongside fast bitmask-indexed matches. */
export function searchLibrary(
  query: string,
  memories: Memory[],
  categories: Category[],
  find: ReturnType<typeof indexSaves>,
  platform?: Platform,
  semantic?: Map<string, number>,
): SearchHit[] {
  const now = new Date();
  const { time, terms } = parseQuery(query, now);
  const indexed = find(query, platform);
  if (!query.trim()) return indexed;

  const combined = new Map(indexed.map((hit) => [hit.memory.id, hit]));
  const onPlatform = (m: Memory) => !platform || m.source.platform === platform;
  const score = (pool: Memory[]) => (pool.length ? search(query, pool, categories, now, semantic) : []);
  // Only scan saves that actually need concept/evidence/time/semantic scoring.
  const hits = time || semantic?.size
    ? score(memories.filter(onPlatform))
    : score([...find.analyzed, ...find.alike(terms, 'every').filter((m) => !combined.has(m.id))].filter(onPlatform));
  // Nothing has all of it: a half-remembered query may still have one word right.
  if (!hits.length && !indexed.length) hits.push(...score(find.alike(terms, 'some').filter(onPlatform)));

  for (const hit of hits) {
    const existing = combined.get(hit.memory.id);
    if (!existing) combined.set(hit.memory.id, hit);
    else {
      const lanes = new Set(existing.reasons.map(({ lane }) => lane));
      combined.set(hit.memory.id, {
        ...existing,
        score: existing.score + hit.score,
        reasons: [...existing.reasons, ...hit.reasons.filter(({ lane }) => !lanes.has(lane))],
      });
    }
  }
  return [...combined.values()].sort(compare);
}
