import { detectPlatform, isMeta, isWebLink, normaliseUrl } from '../lib/urls';
import type { AppState, Memory, Save } from './types';

export const LEGACY_KEY = 'neophi.v1';

export function linkTitle(url: string | undefined): string {
  return url ? new URL(url).hostname.replace(/^www\./, '') : 'Saved link';
}

export function migrateMemory(memory: Memory): Memory {
  const rawUrl = memory.source.url;
  const url = rawUrl && isWebLink(rawUrl) ? normaliseUrl(rawUrl) : undefined;
  const source = {
    ...memory.source,
    url,
    platform: url && !memory.sample ? detectPlatform(url) : memory.source.platform,
  };
  const migrated: Memory = {
    ...memory,
    source,
    tags: memory.tags ?? [],
    updatedAt: memory.updatedAt ?? memory.ledger.at(-1)?.at ?? memory.createdAt,
    status: memory.status === 'analysing' ? 'error' : memory.status,
  };
  if (memory.sample || !isMeta(source.platform)) return migrated;
  const screenshot = memory.mediaKind === 'video' ? undefined : memory.thumb;
  return {
    ...migrated,
    thumb: screenshot,
    title: linkTitle(url),
    source: { channel: source.channel, platform: source.platform, url, externalId: source.externalId },
    description: undefined,
    imageUrl: undefined,
    previewCheckedAt: undefined,
    sceneId: undefined,
    analysis: null,
    analysedAt: undefined,
    status: 'ready',
    sourceNow: screenshot ? 'user_provided' : memory.sourceNow === 'available' ? 'unsupported' : memory.sourceNow,
    // Older DM/analysis entries could describe content or its media retrieval.
    ledger: memory.ledger.filter(({ actor }) => actor === 'you'),
  };
}

export function migrateLegacy(raw: string, defaults: AppState): AppState {
  const parsed = JSON.parse(raw) as Omit<Partial<AppState>, 'version'> & { version: number };
  if (parsed?.version !== 1 || !Array.isArray(parsed.memories)) throw new Error('Unrecognized library');
  return {
    ...defaults,
    ...parsed,
    version: 2,
    settings: { ...defaults.settings, ...parsed.settings, features: { ...defaults.settings.features, ...parsed.settings?.features } },
    memories: parsed.memories.map(migrateMemory),
  };
}

export function asSave(memory: Memory): Save {
  return {
    id: memory.id,
    url: memory.source.url ?? null,
    platform: memory.source.platform,
    title: memory.title,
    description: memory.description ?? null,
    imageUrl: memory.imageUrl ?? null,
    note: memory.note,
    tags: memory.tags ?? [],
    collectionIds: memory.projectIds,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt ?? memory.createdAt,
    archived: memory.triage === 'archived',
    sourceStatus: memory.sourceNow,
  };
}
