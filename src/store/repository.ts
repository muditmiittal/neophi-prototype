import { LEGACY_KEY, migrateLegacy } from './migrations';
import type { AppState, Memory } from './types';

interface LibraryMetadata extends Omit<AppState, 'memories'> {
  ids: string[];
  revision: number;
}

export interface LibrarySnapshot {
  state: AppState;
  revision: number;
}

export interface SaveRepository {
  load(defaults: AppState): Promise<LibrarySnapshot>;
  /** Atomically replace changed saves and library metadata at the expected revision. */
  commit(previous: LibrarySnapshot, next: AppState): Promise<LibrarySnapshot>;
}

const request = <T>(operation: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  operation.onsuccess = () => resolve(operation.result);
  operation.onerror = () => reject(operation.error);
});

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Library transaction aborted'));
  });
}

export class LibraryConflict extends Error {
  constructor() {
    super('The library changed in another window.');
  }
}

export class IndexedDbSaveRepository implements SaveRepository {
  private database?: Promise<IDBDatabase>;

  constructor(
    private readonly factory: IDBFactory,
    private readonly legacy?: Pick<Storage, 'getItem' | 'removeItem'>,
    private readonly name = 'neophi-library',
  ) {}

  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const opening = this.factory.open(this.name, 2);
      opening.onupgradeneeded = () => {
        if (!opening.result.objectStoreNames.contains('saves')) opening.result.createObjectStore('saves', { keyPath: 'id' });
        if (!opening.result.objectStoreNames.contains('library')) opening.result.createObjectStore('library');
      };
      opening.onblocked = () => reject(new Error('Close the other library window and try again.'));
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    }).catch((error) => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  private async read(defaults: AppState): Promise<LibrarySnapshot> {
    const db = await this.open();
    const transaction = db.transaction(['library', 'saves'], 'readonly');
    const done = completed(transaction);
    const [metadata, saves] = await Promise.all([
      request<LibraryMetadata | undefined>(transaction.objectStore('library').get('snapshot')),
      request<Memory[]>(transaction.objectStore('saves').getAll()),
      done,
    ]);
    if (!metadata) return { state: defaults, revision: 0 };
    const { ids, revision, ...rest } = metadata;
    const byId = new Map(saves.map((save) => [save.id, save]));
    const ordered: Memory[] = [];
    const seen = new Set<string>();
    for (const id of Array.isArray(ids) ? ids : []) {
      const save = byId.get(id);
      if (save && !seen.has(id)) {
        ordered.push(save);
        seen.add(id);
      }
    }
    // Recover any save present in the object store whose id was dropped from metadata.ids.
    for (const save of saves) {
      if (save && typeof save.id === 'string' && !seen.has(save.id)) {
        ordered.push(save);
        seen.add(save.id);
      }
    }
    return { state: { ...rest, memories: ordered }, revision };
  }

  async load(defaults: AppState): Promise<LibrarySnapshot> {
    const current = await this.read(defaults);
    let legacy: string | null | undefined;
    try { legacy = this.legacy?.getItem(LEGACY_KEY); } catch { return current; }
    if (!legacy) return current;
    let result = current;
    if (!current.revision) {
      try {
        result = await this.commit(current, migrateLegacy(legacy, defaults));
      } catch (error) {
        if (!(error instanceof LibraryConflict)) throw error;
        result = await this.read(defaults);
      }
    } else {
      // Only remove the old localStorage copy once confirmed readable JSON (preserve corrupt copies for recovery).
      try {
        JSON.parse(legacy);
      } catch {
        return current;
      }
    }
    // Remove the old copy only after IndexedDB committed or another window migrated it.
    try { this.legacy?.removeItem(LEGACY_KEY); } catch { /* IndexedDB already owns the committed library. */ }
    return result;
  }

  async commit(previous: LibrarySnapshot, next: AppState): Promise<LibrarySnapshot> {
    const db = await this.open();
    const transaction = db.transaction(['library', 'saves'], 'readwrite', { durability: 'strict' });
    const done = completed(transaction);
    const library = transaction.objectStore('library');
    const saves = transaction.objectStore('saves');
    const found = await request<LibraryMetadata | undefined>(library.get('snapshot')).catch(async (error) => {
      await done.catch(() => undefined);
      throw error;
    });
    if ((found?.revision ?? 0) !== previous.revision) {
      await done;
      throw new LibraryConflict();
    }
    const { memories, ...metadata } = next;
    const before = new Map(previous.state.memories.map((save) => [save.id, save]));
    try {
      for (const save of memories) {
        if (save !== before.get(save.id)) saves.put(save);
        before.delete(save.id);
      }
      for (const id of before.keys()) saves.delete(id);
      library.put({ ...metadata, revision: previous.revision + 1, ids: memories.map(({ id }) => id) } satisfies LibraryMetadata, 'snapshot');
    } catch (error) {
      transaction.abort();
      await done.catch(() => undefined);
      throw error;
    }
    await done;
    return { state: next, revision: previous.revision + 1 };
  }
}
