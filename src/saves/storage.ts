import type { SaveRecord, PlaythroughRecord, StorageBackend } from './types';

// ---------------------------------------------------------------------------
// Backend operations, over the tables each backend provides
// ---------------------------------------------------------------------------

/**
 * One kind of record a backend stores, by key: saves, playthroughs or meta
 * values. Each backend implements these few operations; every operation of
 * a StorageBackend is built on them once, by createBackend().
 */
interface Table<T> {
  get(key: string): Promise<T | undefined>;
  put(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  /** The records whose indexed `field` (see makeTables) holds `value`. */
  find(field: string, value: string): Promise<T[]>;
  /** Every key, in the backend's order. */
  keys(): Promise<string[]>;
}

type TableName = 'saves' | 'playthroughs' | 'meta';

/** A table's indexed fields, and how to read them from a record. */
type Indexes<T> = Record<string, (record: T) => string>;

type MakeTable = <T>(name: TableName, indexes: Indexes<T>) => Table<T>;

interface Tables {
  saves: Table<SaveRecord>;
  playthroughs: Table<PlaythroughRecord>;
  meta: Table<unknown>;
}

/** A backend's tables, made by its `table` function. */
function makeTables(table: MakeTable): Tables {
  return {
    saves: table<SaveRecord>('saves', {
      ifid: (r) => r.meta.ifid,
      playthroughId: (r) => r.meta.playthroughId,
    }),
    playthroughs: table<PlaythroughRecord>('playthroughs', {
      ifid: (r) => r.ifid,
    }),
    meta: table('meta', {}),
  };
}

/**
 * The meta keys a story owns, in one place: save-manager builds them,
 * deleteMetaByIfid() matches them. A story's key is its prefix followed by
 * its IFID, except a named slot's pointer, `slot.<name>.<IFID>`.
 */
export const META_PREFIXES = {
  autosave: 'autosave.',
  slot: 'slot.',
  slotIndex: 'slotIndex.',
  importedPlaythroughs: 'importedPlaythroughs.',
  playthroughCount: 'playthroughCount.',
  currentPlaythrough: 'currentPlaythroughId.',
} as const;

/** Whether the meta `key` belongs to the story `ifid` (and no other). */
function isMetaKeyOf(key: string, ifid: string): boolean {
  const { slot, ...others } = META_PREFIXES;
  return (
    Object.values(others).some((prefix) => key === prefix + ifid) ||
    (key.startsWith(slot) && key.endsWith(`.${ifid}`))
  );
}

function createBackend(
  type: StorageBackend['type'],
  { saves, playthroughs, meta }: Tables,
  destroy: () => Promise<void>,
): StorageBackend {
  /** Delete the records `field` finds, resolving to their keys. */
  async function deleteFound<T>(
    table: Table<T>,
    keyOf: (record: T) => string,
    field: string,
    value: string,
  ): Promise<string[]> {
    const keys = (await table.find(field, value)).map(keyOf);
    for (const key of keys) await table.delete(key);
    return keys;
  }

  async function deleteMetaWhere(test: (key: string) => boolean) {
    for (const key of await meta.keys()) {
      if (test(key)) await meta.delete(key);
    }
  }

  const saveId = (r: SaveRecord) => r.meta.id;
  const playthroughId = (r: PlaythroughRecord) => r.id;

  return {
    type,
    putSave: (record) => saves.put(record.meta.id, record),
    getSave: saves.get,
    async updateSave(id, update) {
      const existing = await saves.get(id);
      if (!existing) return undefined;
      const record = update(existing);
      await saves.put(id, record);
      return record;
    },
    deleteSave: (id) => saves.delete(id),
    getSavesByIfid: (ifid) => saves.find('ifid', ifid),
    deleteSavesByIfid: async (ifid) => {
      await deleteFound(saves, saveId, 'ifid', ifid);
    },
    deleteSavesByPlaythrough: (id) =>
      deleteFound(saves, saveId, 'playthroughId', id),

    putPlaythrough: (record) => playthroughs.put(record.id, record),
    getPlaythrough: playthroughs.get,
    getPlaythroughsByIfid: (ifid) => playthroughs.find('ifid', ifid),
    deletePlaythroughsByIfid: async (ifid) => {
      await deleteFound(playthroughs, playthroughId, 'ifid', ifid);
    },
    deletePlaythroughById: (id) => playthroughs.delete(id),

    getMeta: <T>(key: string) => meta.get(key) as Promise<T | undefined>,
    setMeta: (key, value) => meta.put(key, value),
    deleteMeta: (key) => meta.delete(key),
    deleteMetaByPrefix: (prefix) =>
      deleteMetaWhere((key) => key.startsWith(prefix)),
    deleteMetaByIfid: (ifid) =>
      deleteMetaWhere((key) => isMetaKeyOf(key, ifid)),
    getAllMetaKeys: () => meta.keys(),

    destroy,
  };
}

// ---------------------------------------------------------------------------
// Memory backend
// ---------------------------------------------------------------------------

/**
 * In-memory storage. Like the other backends it stores copies: records and
 * values go in and come out cloned, so changing a record after storing it,
 * or one that was read, changes nothing stored.
 */
export function createMemoryBackend(): StorageBackend {
  const copy = <T>(value: T): T => structuredClone(value);
  const maps: Map<string, unknown>[] = [];

  function table<T>(_name: TableName, indexes: Indexes<T>): Table<T> {
    const rows = new Map<string, T>();
    maps.push(rows);
    return {
      get: async (key) => copy(rows.get(key)),
      put: async (key, value) => {
        rows.set(key, copy(value));
      },
      delete: async (key) => {
        rows.delete(key);
      },
      find: async (field, value) =>
        [...rows.values()]
          .filter((r) => indexes[field]!(r) === value)
          .map(copy),
      keys: async () => [...rows.keys()],
    };
  }

  return createBackend('memory', makeTables(table), async () => {
    for (const rows of maps) rows.clear();
  });
}

// ---------------------------------------------------------------------------
// localStorage backend
// ---------------------------------------------------------------------------

/** Key prefixes: of the records, and of each index's ID lists. */
const LS_PREFIXES: Record<TableName, string> = {
  saves: 'spindle.save.',
  playthroughs: 'spindle.pt.',
  meta: 'spindle.meta.',
};
const LS_INDEX_PREFIXES: Record<string, string> = {
  'saves.ifid': 'spindle.idx.saves.',
  'saves.playthroughId': 'spindle.idx.saves-pt.',
  'playthroughs.ifid': 'spindle.idx.pt.',
};

type LocalSlot = { save: SaveRecord; name?: string; listedAt: number };

const localMetaKey = (key: string) => LS_PREFIXES.meta + key;
const isSlotPointer = (key: string) =>
  key.startsWith(META_PREFIXES.slot) || key.startsWith(META_PREFIXES.autosave);

function localSlotRows(ifid?: string) {
  return lsKeys(LS_PREFIXES.meta).flatMap((key) => {
    if (!isSlotPointer(key.slice(LS_PREFIXES.meta.length))) return [];
    if (ifid !== undefined && !key.endsWith(ifid)) return [];
    const row = lsGet<LocalSlot | string>(key);
    return row &&
      typeof row === 'object' &&
      row.save &&
      (ifid === undefined || row.save.meta.ifid === ifid)
      ? [{ key, row }]
      : [];
  });
}

function lsGet<T>(key: string): T | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function lsSet(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

function lsDel(key: string): void {
  localStorage.removeItem(key);
}

/** Put an item back as it was (`raw` null: absent); best effort. */
function lsRestore(key: string, raw: string | null): void {
  try {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch {
    // The quota forbids even the old value: nothing more to do
  }
}

function lsIndex(key: string): string[] {
  return lsGet<string[]>(key) ?? [];
}

function lsIndexAdd(key: string, entry: string): void {
  const arr = lsIndex(key);
  if (!arr.includes(entry)) {
    arr.push(entry);
    lsSet(key, arr);
  }
}

/** Restore the record and its index entries if a localStorage edit fails. */
function lsEdit(keys: string[], edit: () => void): void {
  const before = keys.map((key) => localStorage.getItem(key));
  try {
    edit();
  } catch (error) {
    keys.forEach((key, index) => lsRestore(key, before[index] ?? null));
    throw error;
  }
}

/** Remove an ID from an index; an index left empty is removed. */
function lsIndexRemove(key: string, entry: string): void {
  const arr = lsIndex(key).filter((e) => e !== entry);
  if (arr.length > 0) lsSet(key, arr);
  else lsDel(key);
}

/** The keys of every stored item that start with `prefix`. */
const lsKeys = (prefix: string, storage = localStorage): string[] =>
  Object.keys(storage).filter((key) => key.startsWith(prefix));

function clearLocalStorage(storage: Storage): void {
  for (const prefix of [
    ...Object.values(LS_PREFIXES),
    ...Object.values(LS_INDEX_PREFIXES),
  ]) {
    for (const key of lsKeys(prefix, storage)) storage.removeItem(key);
  }
}

export function createLocalStorageBackend(): StorageBackend {
  function table<T>(name: TableName, fields: Indexes<T>): Table<T> {
    const prefix = LS_PREFIXES[name];
    const indexes = Object.entries(fields).map(([field, read]) => ({
      field,
      read,
      prefix: LS_INDEX_PREFIXES[`${name}.${field}`]!,
    }));
    /** The index lists `record` is in. */
    const listsOf = (record: T) =>
      indexes.map((index) => `${index.prefix}${index.read(record)}`);

    return {
      get: async (key) => lsGet<T>(`${prefix}${key}`),
      async put(key, value) {
        // A record rewritten under another index value (a save overwritten
        // after a restart, under the new playthrough) leaves the old list
        const previous = lsGet<T>(`${prefix}${key}`);
        const lists = listsOf(value);
        const obsolete =
          previous === undefined
            ? []
            : listsOf(previous).filter((list) => !lists.includes(list));
        // A write that fails (the quota) puts back what it changed: a record
        // no index lists is neither shown nor cleared with its story (#443)
        lsEdit([`${prefix}${key}`, ...obsolete, ...lists], () => {
          for (const list of obsolete) lsIndexRemove(list, key);
          lsSet(`${prefix}${key}`, value);
          for (const list of lists) lsIndexAdd(list, key);
        });
      },
      async delete(key) {
        const storageKey = `${prefix}${key}`;
        const record = lsGet<T>(storageKey);
        const lists = record === undefined ? [] : listsOf(record);
        lsEdit([storageKey, ...lists], () => {
          for (const list of lists) lsIndexRemove(list, key);
          lsDel(storageKey);
        });
      },
      async find(field, value) {
        const index = indexes.find((i) => i.field === field)!;
        const results: T[] = [];
        for (const id of lsIndex(`${index.prefix}${value}`)) {
          const record = lsGet<T>(`${prefix}${id}`);
          if (record !== undefined) results.push(record);
        }
        return results;
      },
      keys: async () => lsKeys(prefix).map((key) => key.slice(prefix.length)),
    };
  }

  const tables = makeTables(table);
  const { saves, meta } = tables;
  const findSlot = (id: string) =>
    localSlotRows().find(({ row }) => row.save.meta.id === id);
  tables.saves = {
    ...saves,
    get: async (id) => findSlot(id)?.row.save ?? saves.get(id),
    async put(id, save) {
      const slot = findSlot(id);
      if (slot) lsSet(slot.key, { ...slot.row, save });
      else await saves.put(id, save);
    },
    async delete(id) {
      const slot = findSlot(id);
      if (slot) lsDel(slot.key);
      else await saves.delete(id);
    },
    async find(field, value) {
      const records = await saves.find(field, value);
      const rows = localSlotRows(field === 'ifid' ? value : undefined);
      const byId = new Map(records.map((record) => [record.meta.id, record]));
      for (const {
        row: { save },
      } of rows) {
        if (field === 'ifid' || save.meta.playthroughId === value)
          byId.set(save.meta.id, save);
      }
      return [...byId.values()];
    },
  };
  tables.meta = {
    ...meta,
    async get(key) {
      const value = await meta.get(key);
      if (
        isSlotPointer(key) &&
        value &&
        typeof value === 'object' &&
        'save' in value
      )
        return (value as LocalSlot).save.meta.id;
      if (
        !key.startsWith(META_PREFIXES.slotIndex) ||
        (value !== undefined && !Array.isArray(value))
      )
        return value;

      // The old slot index is still useful for legacy rows and their order.
      // Discover embedded rows directly so concurrent additions to distinct
      // slots never overwrite one another's index entries.
      const ifid = key.slice(META_PREFIXES.slotIndex.length);
      const names = new Set(
        (value as string[] | undefined)?.filter(
          (name) =>
            localStorage.getItem(
              localMetaKey(`${META_PREFIXES.slot}${name}.${ifid}`),
            ) !== null,
        ),
      );
      const slots = localSlotRows(ifid).sort(
        (a, b) => a.row.listedAt - b.row.listedAt,
      );
      for (const { row } of slots)
        if (row.name !== undefined) names.add(row.name);
      return names.size || value ? [...names] : undefined;
    },
  };
  const backend = createBackend('localstorage', tables, async () =>
    clearLocalStorage(localStorage),
  );
  function readSlot(pointer: string) {
    const key = localMetaKey(pointer);
    const previous = lsGet<LocalSlot | string>(key);
    const legacy = typeof previous === 'string' ? previous : undefined;
    const row = typeof previous === 'object' ? previous : undefined;
    const existing =
      row?.save ??
      (legacy ? lsGet<SaveRecord>(LS_PREFIXES.saves + legacy) : undefined);
    return { key, previous, legacy, row, existing };
  }
  backend.getSlotSave = async (pointer) => readSlot(pointer).existing;
  backend.updateSave = async (id, update) => {
    const slot = findSlot(id);
    const existing =
      slot?.row.save ?? lsGet<SaveRecord>(LS_PREFIXES.saves + id);
    if (!existing) return undefined;
    const save = update(existing);
    if (slot) lsSet(slot.key, { ...slot.row, save });
    else await saves.put(id, save);
    return save;
  };
  backend.deletePlaythroughSaves = async (ifid, playthroughId) => {
    const owns = (record: SaveRecord | undefined) =>
      record?.meta.ifid === ifid && record.meta.playthroughId === playthroughId;
    const index = localMetaKey(META_PREFIXES.slotIndex + ifid);
    const writes: Promise<void>[] = [];
    // Recheck each key immediately before removing it. Embedded saves and
    // their slot pointers are one localStorage entry.
    for (const key of lsKeys(LS_PREFIXES.meta)) {
      const pointer = key.slice(LS_PREFIXES.meta.length);
      if (!isSlotPointer(pointer) || !isMetaKeyOf(pointer, ifid)) continue;
      const { existing } = readSlot(pointer);
      if (!owns(existing)) continue;
      lsDel(key);
      if (pointer.startsWith(META_PREFIXES.slot)) {
        const name = pointer.slice(META_PREFIXES.slot.length, -ifid.length - 1);
        lsIndexRemove(index, name);
      }
    }
    for (const id of lsIndex(
      LS_INDEX_PREFIXES['saves.playthroughId']! + playthroughId,
    )) {
      if (owns(lsGet<SaveRecord>(LS_PREFIXES.saves + id)))
        writes.push(saves.delete(id));
    }
    await Promise.all(writes);
  };
  backend.editSlot = async ({ pointer, named }, edit) => {
    const { key, previous, legacy, row, existing } = readSlot(pointer);
    const save = edit(existing);
    // localStorage has no transaction for multiple keys. A slot stores the
    // complete save in its own key, so a last writer cannot orphan a record.
    if (save) {
      const next: LocalSlot = {
        save,
        name: named?.name,
        listedAt: row?.listedAt ?? performance.timeOrigin + performance.now(),
      };
      lsSet(key, next);
    } else if (previous) lsDel(key);
    // Older versions stored the slot pointer and its save separately.
    if (legacy) await saves.delete(legacy);
    return save;
  };
  return backend;
}

// ---------------------------------------------------------------------------
// IDB backend
// ---------------------------------------------------------------------------

const IDB_DB_NAME = 'spindle';
const IDB_DB_VERSION = 1;

/** Each object store's key path, and the key path of each of its indexes. */
const IDB_STORES: Record<
  TableName,
  { keyPath: string; indexes: Record<string, string> }
> = {
  saves: {
    keyPath: 'meta.id',
    indexes: { ifid: 'meta.ifid', playthroughId: 'meta.playthroughId' },
  },
  playthroughs: { keyPath: 'id', indexes: { ifid: 'ifid' } },
  meta: { keyPath: 'key', indexes: {} },
};

function createIDBBackend(): StorageBackend & { close(): Promise<void> } {
  let dbPromise: Promise<IDBDatabase> | null = null;

  function openDB(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        for (const [name, { keyPath, indexes }] of Object.entries(IDB_STORES)) {
          if (db.objectStoreNames.contains(name)) continue;
          const store = db.createObjectStore(name, { keyPath });
          for (const [index, path] of Object.entries(indexes)) {
            store.createIndex(index, path, { unique: false });
          }
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        // Let another tab delete or upgrade the database: close at once and
        // reopen on the next use.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });

    return dbPromise;
  }

  function idbReq<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function committed(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          tx.error ?? new DOMException('Transaction aborted', 'AbortError'),
        );
    });
  }

  /**
   * An object store. Records hold their own key (keyPath); meta values are
   * stored as `{ key, value }` rows.
   */
  function table<T>(name: TableName): Table<T> {
    const rows = name === 'meta';
    /** Run one request in a transaction of its own. */
    const request = async <R>(
      mode: IDBTransactionMode,
      make: (store: IDBObjectStore) => IDBRequest<R>,
    ): Promise<R> => {
      const db = await openDB();
      const tx = db.transaction(name, mode);
      const result = idbReq(make(tx.objectStore(name)));
      // A request can succeed and its transaction still roll back, so a
      // write is done only when the transaction completes.
      if (mode === 'readonly') return result;
      const [value] = await Promise.all([result, committed(tx)]);
      return value;
    };

    return {
      async get(key) {
        const result = await request('readonly', (s) => s.get(key));
        return (rows ? result?.value : result) as T | undefined;
      },
      async put(key, value) {
        await request('readwrite', (s) => s.put(rows ? { key, value } : value));
      },
      async delete(key) {
        await request('readwrite', (s) => s.delete(key));
      },
      async find(field, value) {
        const result = await request('readonly', (s) =>
          s.index(field).getAll(value),
        );
        return (result ?? []) as T[];
      },
      keys: async () =>
        (await request('readonly', (s) => s.getAllKeys())) as string[],
    };
  }

  async function close() {
    const connection = dbPromise;
    if (!connection) return;
    const db = await connection.catch(() => undefined);
    db?.close();
    if (dbPromise === connection) dbPromise = null;
  }

  const backend = createBackend('indexeddb', makeTables(table), async () => {
    const db = await openDB();
    // An origin-wide clear needs no schema change or cooperation from other
    // connections. One transaction clears all stores or rolls them all back.
    const names = Object.keys(IDB_STORES);
    const tx = db.transaction(names, 'readwrite');
    for (const name of names) tx.objectStore(name).clear();
    await committed(tx);
    await close();
  });
  async function writeSaves<T>(
    edit: (saves: IDBObjectStore, meta: IDBObjectStore) => Promise<T>,
  ): Promise<T> {
    const db = await openDB();
    const tx = db.transaction(['saves', 'meta'], 'readwrite');
    const finished = committed(tx);
    try {
      const result = await edit(
        tx.objectStore('saves'),
        tx.objectStore('meta'),
      );
      await finished;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // A failed request may already have aborted the transaction.
      }
      await finished.catch(() => {});
      throw error;
    }
  }
  const editSlot: NonNullable<StorageBackend['editSlot']> = (
    { pointer, named },
    edit,
  ) =>
    writeSaves(async (saves, meta) => {
      const row = await idbReq(meta.get(pointer));
      const id: string | undefined = row?.value;
      const existing: SaveRecord | undefined =
        id === undefined ? undefined : await idbReq(saves.get(id));
      const record = edit(existing);
      if (record) {
        saves.put(record);
        if (id !== record.meta.id)
          meta.put({ key: pointer, value: record.meta.id });
      } else if (row) {
        meta.delete(pointer);
      }
      if (id !== undefined && id !== record?.meta.id) saves.delete(id);
      if (named && (record || row)) {
        const entry = await idbReq(meta.get(named.index));
        const slots: string[] = entry?.value ?? [];
        const listed = slots.includes(named.name);
        if (Boolean(record) !== listed) {
          meta.put({
            key: named.index,
            value: record
              ? [...slots, named.name]
              : slots.filter((slot) => slot !== named.name),
          });
        }
      }
      return record;
    });
  backend.updateSave = (id, update) =>
    writeSaves(async (saves) => {
      const existing: SaveRecord | undefined = await idbReq(saves.get(id));
      if (!existing) return undefined;
      const record = update(existing);
      saves.put(record);
      return record;
    });
  backend.deletePlaythroughSaves = (ifid, playthroughId) =>
    writeSaves(async (saves, meta) => {
      const records: SaveRecord[] = await idbReq(
        saves.index('playthroughId').getAll(playthroughId),
      );
      const ids = new Set<string>();
      for (const { meta: record } of records) {
        if (record.ifid !== ifid) continue;
        ids.add(record.id);
        saves.delete(record.id);
      }
      if (!ids.size) return;
      const index = META_PREFIXES.slotIndex + ifid;
      const [autosave, listed] = await Promise.all([
        idbReq(meta.get(META_PREFIXES.autosave + ifid)),
        idbReq(meta.get(index)),
      ]);
      if (ids.has(autosave?.value)) meta.delete(autosave.key);
      const names: string[] = listed?.value ?? [];
      const kept = await Promise.all(
        names.map(async (name) => {
          const key = `${META_PREFIXES.slot}${name}.${ifid}`;
          const row = await idbReq(meta.get(key));
          if (!ids.has(row?.value)) return name;
          meta.delete(key);
          return undefined;
        }),
      );
      const remaining = kept.filter((name) => name !== undefined);
      if (remaining.length !== names.length)
        meta.put({ key: index, value: remaining });
    });
  return { ...backend, close, editSlot };
}

// ---------------------------------------------------------------------------
// Backend detection and singleton
// ---------------------------------------------------------------------------

let _backend: StorageBackend | null = null;

async function availableIndexedDB() {
  // Even looking up a storage API can throw (a sandboxed frame without
  // allow-same-origin can deny IndexedDB access), hence the try.
  try {
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('__spindle_probe__', 1);
        req.onsuccess = () => {
          req.result.close();
          indexedDB.deleteDatabase('__spindle_probe__');
          resolve();
        };
        req.onerror = () => reject(req.error);
      });
      return createIDBBackend();
    }
  } catch {
    // Use fallback storage when IndexedDB is unavailable.
  }
  return undefined;
}

async function detectBackend(): Promise<StorageBackend> {
  const indexed = await availableIndexedDB();
  if (indexed) return indexed;
  try {
    if (typeof localStorage !== 'undefined') {
      const probeKey = '__spindle_probe__';
      localStorage.setItem(probeKey, '1');
      const val = localStorage.getItem(probeKey);
      localStorage.removeItem(probeKey);
      if (val === '1') return createLocalStorageBackend();
    }
  } catch {
    // fall through
  }

  return createMemoryBackend();
}

/**
 * Detection in flight. Concurrent first callers share it so they all get the
 * same backend (the memory fallback makes a new, empty store per detection).
 */
let _backendPromise: Promise<StorageBackend> | null = null;

export function getBackend(): Promise<StorageBackend> {
  if (_backend) return Promise.resolve(_backend);
  if (!_backendPromise) {
    const pending = detectBackend().then((backend) => {
      // A reset while detecting discards this result
      if (_backendPromise === pending) _backend = backend;
      return backend;
    });
    _backendPromise = pending;
  }
  return _backendPromise;
}

/** Apply a reset to the active backend and any inactive durable stores. */
async function clearSaveBackends(
  clear: (backend: StorageBackend) => Promise<void>,
) {
  const backend = await getBackend();
  const clearIndexedDB = async () => {
    const indexed = await availableIndexedDB();
    if (!indexed) return;
    try {
      await clear(indexed);
    } finally {
      await indexed.close();
    }
  };
  const clearFallback = async () => {
    let fallback: Storage | undefined;
    try {
      fallback = globalThis.localStorage;
    } catch {
      // Sandboxed documents can deny access even to the property.
    }
    if (fallback) await clear(createLocalStorageBackend());
  };
  const clears = [clear(backend)];
  if (backend.type !== 'indexeddb') clears.push(clearIndexedDB());
  if (backend.type !== 'localstorage') clears.push(clearFallback());
  // Keep both clears in the queue until they settle, even if one fails.
  for (const result of await Promise.allSettled(clears)) {
    if (result.status === 'rejected') throw result.reason;
  }
}

export function clearSaveBackendsByIfid(ifid: string): Promise<void> {
  return clearSaveBackends(async (backend) => {
    await backend.deleteSavesByIfid(ifid);
    await backend.deletePlaythroughsByIfid(ifid);
    await backend.deleteMetaByIfid(ifid);
  });
}

export async function destroySaveBackends(): Promise<void> {
  await clearSaveBackends((backend) => backend.destroy());
  resetBackend();
}

export function resetBackend(): void {
  _backend = null;
  _backendPromise = null;
}

/**
 * Synchronous accessor for the current backend type.
 * Returns 'memory' if the backend hasn't been detected yet.
 */
export function getBackendType(): 'indexeddb' | 'localstorage' | 'memory' {
  return _backend?.type ?? 'memory';
}
