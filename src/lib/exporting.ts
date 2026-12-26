import { APP_NAME } from '../meta';
// Portable save fields and the complete library, including prototype extensions.

import { chipLabel } from './reason';
import { nativeShares, onNative } from './nativeShares';
import { asSave } from '../store/migrations';
import type { AppState, Memory } from '../store/types';

export async function download(name: string, text: string, type: string): Promise<void> {
  if (onNative) {
    await nativeShares.exportFile({ name, text, type });
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Spreadsheet software can evaluate formula-like cells even when the CSV field is quoted.
// Original values are also present verbatim inside each row's record_json.
const csvCell = (value: string) => {
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function toJson(state: AppState): string {
  const portable = { ...state };
  delete portable.deletedMemoryIds;
  return JSON.stringify({ ...portable, saves: state.memories.map(asSave) }, null, 2);
}

export function toCsv(state: AppState): string {
  const head = [
    'id', 'url', 'platform', 'title', 'description', 'image_url', 'note', 'tags', 'collection_ids',
    'created_at', 'updated_at', 'archived', 'source_status', 'record_json',
  ];
  const rows = state.memories.map((memory) => {
    const save = asSave(memory);
    return [
      save.id, save.url ?? '', save.platform, save.title, save.description ?? '', save.imageUrl ?? '', save.note ?? '',
      JSON.stringify(save.tags), JSON.stringify(save.collectionIds), save.createdAt, save.updatedAt,
      String(save.archived), save.sourceStatus, JSON.stringify(memory),
    ].map(csvCell).join(',');
  });
  return [head.join(','), ...rows].join('\r\n');
}

export function memoryToMarkdown(m: Memory, state: AppState): string {
  const a = m.private ? null : m.analysis;
  const lines = [`## ${m.title}`, '', `- Saved: ${m.createdAt.slice(0, 10)}`];
  if (m.source.url) lines.push(`- Link: ${m.source.url}`);
  lines.push(`- Source state: ${m.sourceNow}`);
  const cat = state.categories.find((c) => c.id === m.categoryId)?.name;
  if (cat) lines.push(`- Category: ${cat}`);
  lines.push('', '### Your words', '', m.note ? `> ${m.note}` : '_No note._');
  m.extraNotes.forEach((n) => lines.push('', `> ${n.text}`));
  if (m.chosenIntent) lines.push('', `You chose: ${chipLabel(m.chosenIntent)}`);
  lines.push('', '### Source shows', '');
  if (m.private) lines.push('_Private memory. AI is off; nothing was read._');
  else if (!a || !(a.source_access_state === 'available' || a.source_access_state === 'user_provided')) lines.push('_The source was not read._');
  else {
    if (a.source_summary) lines.push(a.source_summary, '');
    a.observed_objects.forEach((o) => lines.push(`- ${o.label} (${o.uncertain ? 'not sure, no evidence' : (a.evidence.find((e) => e.id === o.evidence)?.ref ?? '')})`));
  }
  lines.push('', '### AI suggestions (can be wrong)', '');
  const s = m.private || m.suggestionsRemoved ? [] : (a?.inferred_possible_intents ?? []);
  if (s.length) s.forEach((i) => lines.push(`- ${i.intent}: ${Math.round(i.confidence * 100)}% ${i.uncertain ? '(not sure)' : ''}`));
  else lines.push('_None._');
  return lines.join('\n');
}

export function toMarkdown(state: AppState): string {
  return [`# ${APP_NAME} export`, '', `${state.memories.length} memories, exported ${new Date().toISOString().slice(0, 10)}.`, '', ...state.memories.map((m) => memoryToMarkdown(m, state) + '\n')].join('\n');
}
