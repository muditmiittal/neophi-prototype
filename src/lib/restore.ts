// Bringing a JSON export back into the library. Everything happens on the device.
//
// The file is a claim, not a fact: it may be old, edited or not ours. Every field is checked before it is
// kept, and nothing already in the library is replaced or removed. When the same save is on both sides,
// the one in the library stays and words found only in the file are added beneath it, exactly as typed.

import { guardAnalysis } from '../ai/guard';
import type { MemoryAnalysis, SourceAccessState } from '../ai/types';
import { SAMPLE_SAVES } from '../data/sample/saves';
import { migrateMemory } from '../store/migrations';
import { INTENT_CHIPS, type AppState, type Category, type LedgerEntry, type Memory, type Platform, type Project, type Rule } from '../store/types';
import { isWebLink, urlIdentity } from './urls';

type Json = Record<string, unknown>;

export interface LibraryFile {
  memories: Memory[];
  categories: Category[];
  projects: Project[];
  rules: Rule[];
  /** Saves in the file that could not be read. */
  unreadable: number;
}

export type ReadResult = { ok: true; file: LibraryFile } | { ok: false; reason: 'not-json' | 'not-ours' | 'newer' };

const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const id = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
const ids = (v: unknown): string[] => [...new Set(list(v).flatMap((x) => id(x) ?? []))];
const date = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined);
const seconds = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const oneOf = <T extends string>(v: unknown, options: readonly T[]): T | undefined => options.find((option) => option === v);

const LANGUAGES = ['en', 'hi', 'hinglish'] as const;
const STATES: SourceAccessState[] = ['available', 'private', 'deleted', 'unsupported', 'user_provided'];
const PLATFORMS: Platform[] = [
  'instagram', 'youtube', 'x', 'reddit', 'linkedin', 'tiktok', 'pinterest', 'facebook', 'whatsapp', 'medium', 'substack', 'web', 'upload',
];
const samples = new Map(SAMPLE_SAVES.map((s) => [s.id, s]));

function readLedger(v: unknown): LedgerEntry[] {
  return list(v).flatMap((item): LedgerEntry[] => {
    const e = obj(item);
    const at = date(e?.at);
    const entryId = id(e?.id);
    const actor = oneOf(e?.actor, ['you', 'ai', 'neophi']);
    const what = text(e?.what);
    if (!e || !at || !entryId || !actor || what === undefined) return [];
    return [{ id: entryId, at, actor, what, undo: oneOf(e.undo, ['category', 'suggestions']), undone: e.undone === true ? true : undefined }];
  });
}

function readAnalysis(v: unknown, m: Memory): MemoryAnalysis | null {
  const a = obj(v);
  if (!a || m.private) return null;
  // The analysis may be older than the note. It never supplies the user's words: they come from the note or not at all.
  const note = a.explicit_user_intent === m.note ? m.note : null;
  return guardAnalysis(
    a as never,
    { note, mediaKind: m.mediaKind, sourceState: oneOf(a.source_access_state, STATES) ?? 'unsupported' },
    oneOf(a.provider, ['mock', 'gemini', 'none']) ?? 'none',
  );
}

/** One save from the file, rebuilt field by field, or null when it cannot be trusted to be a save. */
export function readMemory(v: unknown, now: Date): Memory | null {
  const m = obj(v);
  const source = obj(m?.source);
  const memoryId = id(m?.id);
  const createdAt = date(m?.createdAt);
  const title = text(m?.title);
  if (!m || !source || !memoryId || !createdAt || title === undefined) return null;
  if (m.note !== null && typeof m.note !== 'string') return null;

  const sample = m.sample === true ? samples.get(memoryId) : undefined;
  const isPrivate = m.private === true;
  const url = text(source.url);
  const thumbExpiresAt = date(m.thumbExpiresAt) ?? null;
  const thumb = text(m.thumb);
  // A key frame that reached its retention date stays gone.
  const keepThumb = thumb && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(thumb) && !(thumbExpiresAt && Date.parse(thumbExpiresAt) <= now.getTime());
  const imageUrl = text(m.imageUrl);

  const memory: Memory = {
    id: memoryId,
    createdAt,
    updatedAt: date(m.updatedAt),
    title,
    description: isPrivate ? undefined : text(m.description),
    imageUrl: !isPrivate && imageUrl && /^https:/i.test(imageUrl) && isWebLink(imageUrl) ? imageUrl : undefined,
    previewCheckedAt: isPrivate ? undefined : date(m.previewCheckedAt),
    tags: list(m.tags).filter((t): t is string => typeof t === 'string'),
    shareIds: Array.isArray(m.shareIds) ? ids(m.shareIds) : undefined,
    sample: Boolean(sample),
    source: {
      sharedText: text(source.sharedText),
      channel: oneOf(source.channel, ['link', 'upload', 'import', 'share', 'dm']) ?? 'import',
      externalId: text(source.externalId),
      live: source.live === true ? true : undefined,
      platform: oneOf(source.platform, PLATFORMS) ?? (url ? 'web' : 'upload'),
      url: url && isWebLink(url) ? url : undefined,
      caption: text(source.caption),
      author: text(source.author),
    },
    mediaKind: oneOf(m.mediaKind, ['video', 'image', 'none']) ?? 'none',
    sceneId: sample && m.sceneId !== undefined ? (m.sceneId === sample.scene ? sample.scene : 'none') : undefined,
    thumb: keepThumb ? thumb : undefined,
    thumbExpiresAt: m.thumbExpiresAt === undefined ? undefined : keepThumb ? thumbExpiresAt : null,
    durationSec: seconds(m.durationSec),
    note: m.note,
    extraNotes: list(m.extraNotes).flatMap((item) => {
      const n = obj(item);
      return typeof n?.text === 'string' ? [{ text: n.text, at: date(n.at) ?? createdAt }] : [];
    }),
    dmNoteIds: Array.isArray(m.dmNoteIds) ? ids(m.dmNoteIds) : undefined,
    noteLanguage: oneOf(m.noteLanguage, LANGUAGES) ?? 'en',
    chosenIntent: oneOf(m.chosenIntent, INTENT_CHIPS.map((chip) => chip.id)) ?? null,
    private: isPrivate,
    status: oneOf(m.status, ['analysing', 'ready', 'error']) ?? 'ready',
    sourceNow: oneOf(m.sourceNow, STATES) ?? 'unsupported',
    analysis: null,
    analysedAt: date(m.analysedAt),
    suggestionsRemoved: typeof m.suggestionsRemoved === 'boolean' ? m.suggestionsRemoved : undefined,
    categoryId: id(m.categoryId) ?? null,
    categoryPinned: m.categoryPinned === true,
    projectIds: ids(m.projectIds),
    momentPins: list(m.momentPins).flatMap((item) => {
      const p = obj(item);
      const pinId = id(p?.id);
      const from = seconds(p?.from);
      const to = seconds(p?.to);
      return pinId && from !== undefined && to !== undefined ? [{ id: pinId, from, to, label: text(p?.label) ?? '' }] : [];
    }),
    reminderAt: date(m.reminderAt) ?? null,
    reminderNotifiedAt: date(m.reminderNotifiedAt),
    lastOpenedAt: date(m.lastOpenedAt),
    resurfaceSnoozedUntil: date(m.resurfaceSnoozedUntil),
    resurfaceDoneAt: date(m.resurfaceDoneAt),
    triage: oneOf(m.triage, ['inbox', 'kept', 'archived']),
    ledger: readLedger(m.ledger),
  };
  memory.analysis = readAnalysis(m.analysis, memory);
  // The same step an older library goes through: links are normalised and the Meta policy is applied.
  return migrateMemory(memory);
}

/** Reads the JSON export. Pure: text in, checked records out. */
export function readLibraryFile(raw: string, now: Date = new Date()): ReadResult {
  let parsed: Json | null;
  try {
    parsed = obj(JSON.parse(raw.replace(/^\uFEFF/, '')));
  } catch {
    return { ok: false, reason: 'not-json' };
  }
  if (!parsed || !Array.isArray(parsed.memories) || typeof parsed.version !== 'number') return { ok: false, reason: 'not-ours' };
  if (parsed.version > 2) return { ok: false, reason: 'newer' };

  const memories = new Map<string, Memory>();
  let unreadable = 0;
  for (const item of parsed.memories) {
    const memory = readMemory(item, now);
    if (memory && !memories.has(memory.id)) memories.set(memory.id, memory);
    else unreadable++;
  }
  const categories = list(parsed.categories).flatMap((item): Category[] => {
    const c = obj(item);
    const categoryId = id(c?.id);
    const name = text(c?.name)?.trim();
    if (!c || !categoryId || !name) return [];
    return [{ id: categoryId, name, why: text(c.why) ?? '', origin: oneOf(c.origin, ['auto', 'you']) ?? 'you', accepted: c.accepted === true, pinned: c.pinned === true }];
  });
  const projects = list(parsed.projects).flatMap((item): Project[] => {
    const p = obj(item);
    const projectId = id(p?.id);
    const name = text(p?.name)?.trim();
    if (!p || !projectId || !name) return [];
    return [{ id: projectId, name, goal: text(p.goal) ?? '', outcome: oneOf(p.outcome, ['itinerary', 'content_brief']) ?? 'content_brief', sample: p.sample === true }];
  });
  const rules = list(parsed.rules).flatMap((item): Rule[] => {
    const r = obj(item);
    const ruleId = id(r?.id);
    const targetId = id(r?.targetId);
    const targetKind = oneOf(r?.targetKind, ['project', 'category']);
    const createdAt = date(r?.createdAt);
    const words = text(r?.text);
    const keyword = text(r?.keyword);
    if (!ruleId || !targetId || !targetKind || !createdAt || words === undefined || !keyword) return [];
    return [{ id: ruleId, text: words, keyword, targetKind, targetId, createdAt }];
  });
  return { ok: true, file: { memories: [...memories.values()], categories, projects, rules, unreadable } };
}

export interface MergeResult {
  state: AppState;
  added: number;
  already: number;
  /** Saves already here that gained words found only in the file. */
  wordsAdded: number;
}

/** Adds what is missing and returns where each id in the file ended up. A group with the same name is the same group. */
function mergeGroups<T extends { id: string; name: string }>(here: T[], incoming: T[]): { all: T[]; to: Map<string, string> } {
  const all = [...here];
  const to = new Map<string, string>();
  for (const group of incoming) {
    const same = all.find((x) => x.id === group.id) ?? all.find((x) => x.name.trim().toLowerCase() === group.name.toLowerCase());
    if (!same) all.push(group);
    to.set(group.id, same?.id ?? group.id);
  }
  return { all, to };
}

/** Combines a checked file with the library. Pure, and only ever adds. */
export function mergeLibrary(state: AppState, file: LibraryFile, stamp: { at: string; newId: () => string }): MergeResult {
  const categories = mergeGroups(state.categories, file.categories);
  const projects = mergeGroups(state.projects, file.projects);
  const memories = [...state.memories];
  const byId = new Map(memories.map((m, i) => [m.id, i]));
  const byLink = new Map<string, number>();
  memories.forEach((m, i) => {
    if (m.source.url && !byLink.has(urlIdentity(m.source.url))) byLink.set(urlIdentity(m.source.url), i);
  });
  const here = memories.length;
  const touched = new Set<number>();
  let already = 0;

  for (const saved of file.memories) {
    const link = saved.source.url && urlIdentity(saved.source.url);
    const at = byId.get(saved.id) ?? (link ? byLink.get(link) : undefined);
    // Only the library's own saves absorb a match. Two saves inside the file were two saves when it was made.
    if (at === undefined || at >= here) {
      byId.set(saved.id, memories.length);
      memories.push({
        ...saved,
        categoryId: (saved.categoryId && categories.to.get(saved.categoryId)) ?? null,
        projectIds: [...new Set(saved.projectIds.flatMap((p) => projects.to.get(p) ?? []))],
      });
      continue;
    }
    already++;
    const current = memories[at];
    const known = new Set([current.note, ...current.extraNotes.map((n) => n.text)]);
    const words = [...(saved.note ? [{ text: saved.note, at: saved.createdAt }] : []), ...saved.extraNotes].filter((n) => {
      if (!n.text.trim() || known.has(n.text)) return false;
      known.add(n.text);
      return true;
    });
    if (!words.length) continue;
    touched.add(at);
    // Words written on a private save stay private, so they are never sent to AI from the save that receives them.
    const hide = saved.private && !current.private;
    memories[at] = {
      ...current,
      ...(hide ? { private: true, analysis: null, description: undefined, imageUrl: undefined, previewCheckedAt: undefined, status: 'ready' as const, categoryId: null, momentPins: [] } : {}),
      note: current.note ?? words[0].text,
      extraNotes: current.note === null ? [...current.extraNotes, ...words.slice(1)] : [...current.extraNotes, ...words],
      updatedAt: stamp.at,
      ledger: [
        ...current.ledger,
        { id: stamp.newId(), at: stamp.at, actor: 'you', what: `You restored an export. Words found only in that file were added here, exactly as typed; nothing was replaced.${hide ? ' They were private there, so this save is now private.' : ''}` },
      ],
    };
  }

  const ruleIds = new Set(state.rules.map((r) => r.id));
  const rules = file.rules.flatMap((rule): Rule[] => {
    const targetId = (rule.targetKind === 'project' ? projects : categories).to.get(rule.targetId);
    return targetId && !ruleIds.has(rule.id) ? [{ ...rule, targetId }] : [];
  });
  return {
    state: { ...state, onboarded: true, memories, categories: categories.all, projects: projects.all, rules: [...state.rules, ...rules] },
    added: memories.length - here,
    already,
    wordsAdded: touched.size,
  };
}

const saves = (n: number) => `${n} ${n === 1 ? 'save' : 'saves'}`;

export function restoreMessage(result: ReadResult, merged?: MergeResult): string {
  if (!result.ok) {
    if (result.reason === 'newer') return 'That export was made by a newer version of the app. Update this app, then try again. Nothing was changed.';
    return 'That file is not a library export. Choose the .json file made by "JSON (complete)". Nothing was changed.';
  }
  if (!merged) return '';
  const parts = [merged.added ? `${saves(merged.added)} brought back.` : 'There were no new saves in that file.'];
  if (merged.already) parts.push(`${saves(merged.already)} already here ${merged.already === 1 ? 'was' : 'were'} left in place.`);
  if (merged.wordsAdded) parts.push(`${saves(merged.wordsAdded)} gained notes that were only in the file.`);
  if (result.file.unreadable) parts.push(`${saves(result.file.unreadable)} in the file could not be read and ${result.file.unreadable === 1 ? 'was' : 'were'} skipped.`);
  return parts.join(' ');
}
