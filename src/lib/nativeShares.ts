import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { sharedLink, type SharedPayload } from './shareTarget';

export interface QueuedShare extends SharedPayload {
  id: string;
  createdAt?: string;
}

export interface ShareQueue {
  pending(): Promise<{ items: QueuedShare[] }>;
  acknowledge(input: { ids: string[] }): Promise<void>;
}

interface NativeShareInbox extends ShareQueue {
  addListener(event: 'sharePending', callback: () => void): Promise<PluginListenerHandle>;
  exportFile(input: { name: string; text: string; type: string }): Promise<void>;
  readClipboard(): Promise<{ text?: string }>;
}

export const nativeShares = registerPlugin<NativeShareInbox>('ShareInbox');
export const onNative = Capacitor.isNativePlatform();

export async function readClipboard(): Promise<string> {
  if (onNative) return (await nativeShares.readClipboard()).text ?? '';
  return navigator.clipboard.readText();
}

export async function drainShares(
  queue: ShareQueue,
  save: (url: string, payload: QueuedShare) => void,
  durable: () => Promise<boolean>,
): Promise<{ count: number; persisted: boolean }> {
  const { items } = await queue.pending();
  if (!items.length) return { count: 0, persisted: true };
  let count = 0;
  for (const item of items) {
    const url = sharedLink(item);
    if (!url) continue;
    save(url, item);
    count++;
  }
  const persisted = count === 0 || await durable();
  if (persisted) await queue.acknowledge({ ids: items.map(({ id }) => id) });
  return { count, persisted };
}
