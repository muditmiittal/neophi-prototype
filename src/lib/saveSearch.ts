import type { Category, Memory, Platform } from '../store/types';
import { parseQuery, search, type MatchLane, type MatchReason, type SearchHit } from './search';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;
function tokens(value: string): string[] {
  const text = value.normalize('NFKC').toLowerCase();
  return segmenter
    ? Array.from(segmenter.segment(text.replace(/[._-]/g, ' '))).filter((part) => part.isWordLike).map((part) => part.segment)
    : text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

const fields: { lane: MatchLane; text: (m: Memory) => string; weight: number; reason: string }[] = [
  { lane: 'Your words', text: (m) => [m.note, ...m.extraNotes.map((item) => item.text)].join(' '), weight: 4, reason: 'Matches your note' },
  { lane: 'Title', text: (m) => m.title, weight: 3, reason: 'Matches the title' },
  { lane: 'Tags', text: (m) => m.tags?.join(' ') ?? '', weight: 3, reason: 'Matches your tags' },
  { lane: 'Link', text: (m) => m.source.url ?? '', weight: 2, reason: 'Matches the saved link' },
];

const tokenCache = new WeakMap<Memory, string[][]>();
const queryCache = new WeakMap<Memory[], ReturnType<typeof buildIndex>>();

export function indexSaves(memories: Memory[]): ReturnType<typeof buildIndex> {
  const existing = queryCache.get(memories);
  if (existing) return existing;
  const query = buildIndex(memories);
  queryCache.set(memories, query);
  return query;
}

function buildIndex(memories: Memory[]) {
  const dictionary = new Map<string, Map<Memory, Set<number>>>();
  const platforms = new Map<Platform, Memory[]>();
  for (const memory of memories) {
    const group = platforms.get(memory.source.platform) ?? [];
    group.push(memory);
    platforms.set(memory.source.platform, group);
    let indexed = tokenCache.get(memory);
    if (!indexed) {
      indexed = fields.map((field) => [...new Set(tokens(field.text(memory)))]);
      tokenCache.set(memory, indexed);
    }
    indexed.forEach((terms, i) => {
      for (const token of terms) {
        let postings = dictionary.get(token);
        if (!postings) dictionary.set(token, postings = new Map());
        let locations = postings.get(memory);
        if (!locations) postings.set(memory, locations = new Set());
        locations.add(i);
      }
    });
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

  return (query: string, platform?: Platform): SearchHit[] => {
    const terms = [...new Set(tokens(query))];
    if (!terms.length) return platform ? (platforms.get(platform) ?? []).map((memory) => ({ memory, reasons: [], score: 0 })) : [];
    const matches = new Map<Memory, { termCount: number; locations: Set<number> }>();
    for (const term of terms) {
      const byTerm = new Map<Memory, Set<number>>();
      for (let i = lowerBound(term); orderedTerms[i]?.startsWith(term); i++) {
        for (const [memory, locations] of dictionary.get(orderedTerms[i])!) {
          if (platform && memory.source.platform !== platform) continue;
          const union = byTerm.get(memory) ?? new Set<number>();
          for (const field of locations) union.add(field);
          byTerm.set(memory, union);
        }
      }
      for (const [memory, locations] of byTerm) {
        const hit = matches.get(memory) ?? { termCount: 0, locations: new Set<number>() };
        hit.termCount++;
        for (const field of locations) hit.locations.add(field);
        matches.set(memory, hit);
      }
    }

    const results: SearchHit[] = [];
    for (const [memory, hit] of matches) {
      if (hit.termCount !== terms.length) continue;
      const reasons: MatchReason[] = [];
      let score = terms.length;
      fields.forEach(({ lane, reason, weight }, i) => {
        if (!hit.locations.has(i)) return;
        reasons.push({ lane, text: reason });
        score += weight;
      });
      results.push({ memory, reasons, score });
    }
    return results.sort(compare);
  };
}

const compare = (a: SearchHit, b: SearchHit) => b.score - a.score || b.memory.createdAt.localeCompare(a.memory.createdAt);

/** Keep the prototype's concept, evidence and date matches alongside indexed matches. */
export function searchLibrary(query: string, memories: Memory[], categories: Category[], find: ReturnType<typeof indexSaves>, platform?: Platform, semantic?: Map<string, number>): SearchHit[] {
  const now = new Date();
  const { time } = parseQuery(query, now);
  const indexed = find(query, platform);
  if (!query.trim()) return indexed;
  const legacy = memories.filter((m) => (!platform || m.source.platform === platform) &&
    (time || m.sample || m.analysis || m.chosenIntent || m.categoryId || semantic?.has(m.id)));
  const combined = new Map(indexed.map((hit) => [hit.memory.id, hit]));
  for (const hit of search(query, legacy, categories, now, semantic)) {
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
