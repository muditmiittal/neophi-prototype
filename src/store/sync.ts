import type { Save } from './types';

export interface SyncChanges {
  upserts: Save[];
  deletedIds: string[];
}

export interface SyncRequest extends SyncChanges {
  cursor: string | null;
}

export type SyncResult =
  | ({ status: 'synced'; cursor: string } & SyncChanges)
  | { status: 'unavailable' };

export interface CloudSyncAdapter {
  /** Only a synced result can advance the cursor or acknowledge local changes. */
  sync(request: SyncRequest, signal?: AbortSignal): Promise<SyncResult>;
}

export const stubCloudAdapter: CloudSyncAdapter = {
  async sync() {
    return { status: 'unavailable' };
  },
};
