// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createMemoryBackend,
  createLocalStorageBackend,
  getBackend,
  resetBackend,
} from '../../src/saves/storage';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { decodePayload, encodePayload } from '../../src/saves/format';
import {
  clearAllData,
  clearGameData,
  quickSave,
  hasQuickSave,
  watchSlotChanges,
} from '../../src/saves/save-manager';
import type {
  StorageBackend,
  SaveRecord,
  PlaythroughRecord,
} from '../../src/saves/types';

function makeSaveRecord(
  id: string,
  ifid: string,
  playthroughId: string,
): SaveRecord {
  return {
    meta: {
      id,
      ifid,
      playthroughId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      title: `Save ${id}`,
      passage: 'Start',
      custom: {},
    },
    payload: encodePayload({
      passage: 'Start',
      variables: { hp: 100 },
      history: [{ passage: 'Start', variables: {}, timestamp: Date.now() }],
      historyIndex: 0,
    }),
  };
}

function makePlaythroughRecord(id: string, ifid: string): PlaythroughRecord {
  return {
    id,
    ifid,
    createdAt: new Date().toISOString(),
    label: `Playthrough ${id}`,
  };
}

function runBackendSuite(
  name: string,
  createBackend: () => StorageBackend,
): void {
  describe(name, () => {
    const IFID = `ifid-${name}-${Date.now()}`;
    const PT_ID = `pt-${name}-${Date.now()}`;
    let backend: StorageBackend;

    beforeEach(() => {
      backend = createBackend();
    });

    describe('saves', () => {
      it('putSave + getSave round-trips', async () => {
        const record = makeSaveRecord('s1', IFID, PT_ID);
        await backend.putSave(record);
        const loaded = await backend.getSave('s1');
        expect(loaded).toBeDefined();
        expect(loaded!.meta.id).toBe('s1');
        expect(loaded!.meta.ifid).toBe(IFID);
        expect(loaded!.meta.playthroughId).toBe(PT_ID);
      });

      it('getSave returns undefined for missing', async () => {
        const result = await backend.getSave('nonexistent-id');
        expect(result).toBeUndefined();
      });

      it('deleteSave removes the record', async () => {
        const record = makeSaveRecord('s-del', IFID, PT_ID);
        await backend.putSave(record);
        await backend.deleteSave('s-del');
        const loaded = await backend.getSave('s-del');
        expect(loaded).toBeUndefined();
      });

      // Found by the save model property test (test/property/saves-model):
      // the memory backend handed out the stored objects themselves
      it('stores copies: changing a record put or read changes nothing stored', async () => {
        const ifid = `ifid-copies-${Date.now()}`;
        const record = makeSaveRecord('s-copy', ifid, PT_ID);
        await backend.putSave(record);
        record.meta.title = 'changed after put';

        const read = (await backend.getSave('s-copy'))!;
        read.meta.custom.slot = 'changed after get';
        read.payload.data = 'changed after get';
        (await backend.getSavesByIfid(ifid))[0]!.meta.title = 'changed';

        await backend.putPlaythrough(makePlaythroughRecord('pt-copy', ifid));
        (await backend.getPlaythroughsByIfid(ifid))[0]!.label = 'changed';

        const slots = ['a'];
        await backend.setMeta('copies', slots);
        slots.push('changed after set');
        (await backend.getMeta<string[]>('copies'))!.push('changed after get');

        expect((await backend.getSave('s-copy'))!.meta).toMatchObject({
          title: 'Save s-copy',
          custom: {},
        });
        expect(
          decodePayload((await backend.getSave('s-copy'))!.payload).variables
            .hp,
        ).toBe(100);
        expect((await backend.getPlaythroughsByIfid(ifid))[0]!.label).toBe(
          'Playthrough pt-copy',
        );
        expect(await backend.getMeta('copies')).toEqual(['a']);
      });

      it('getSavesByIfid filters correctly', async () => {
        const uniqueIfid = `ifid-filter-${Date.now()}`;
        const otherIfid = `ifid-other-${Date.now()}`;
        await backend.putSave(makeSaveRecord('sf1', uniqueIfid, PT_ID));
        await backend.putSave(makeSaveRecord('sf2', uniqueIfid, PT_ID));
        await backend.putSave(makeSaveRecord('sf3', otherIfid, PT_ID));

        const results = await backend.getSavesByIfid(uniqueIfid);
        expect(results.length).toBe(2);
        expect(results.every((r) => r.meta.ifid === uniqueIfid)).toBe(true);
      });

      it('deleteSavesByIfid removes all saves for an IFID', async () => {
        const uniqueIfid = `ifid-delall-${Date.now()}`;
        const otherIfid = `ifid-keep-${Date.now()}`;
        await backend.putSave(makeSaveRecord('da1', uniqueIfid, PT_ID));
        await backend.putSave(makeSaveRecord('da2', uniqueIfid, PT_ID));
        await backend.putSave(makeSaveRecord('da3', otherIfid, PT_ID));

        await backend.deleteSavesByIfid(uniqueIfid);

        const deleted = await backend.getSavesByIfid(uniqueIfid);
        expect(deleted).toHaveLength(0);

        const kept = await backend.getSavesByIfid(otherIfid);
        expect(kept).toHaveLength(1);
      });

      it('deleteSavesByPlaythrough returns deleted IDs', async () => {
        const ptId = `pt-del-${Date.now()}`;
        const otherPtId = `pt-other-${Date.now()}`;
        await backend.putSave(makeSaveRecord('dpt1', IFID, ptId));
        await backend.putSave(makeSaveRecord('dpt2', IFID, ptId));
        await backend.putSave(makeSaveRecord('dpt3', IFID, otherPtId));

        const deleted = await backend.deleteSavesByPlaythrough(ptId);
        expect(deleted.sort()).toEqual(['dpt1', 'dpt2'].sort());

        expect(await backend.getSave('dpt1')).toBeUndefined();
        expect(await backend.getSave('dpt2')).toBeUndefined();
        expect(await backend.getSave('dpt3')).toBeDefined();
      });

      it('putSave moves a save to the playthrough it now names', async () => {
        const oldPt = `pt-old-${Date.now()}`;
        const newPt = `pt-new-${Date.now()}`;
        await backend.putSave(makeSaveRecord('moved', IFID, oldPt));
        await backend.putSave(makeSaveRecord('moved', IFID, newPt));

        expect(await backend.deleteSavesByPlaythrough(oldPt)).toEqual([]);
        expect(await backend.getSave('moved')).toBeDefined();
        expect(await backend.deleteSavesByPlaythrough(newPt)).toEqual([
          'moved',
        ]);
        expect(await backend.getSave('moved')).toBeUndefined();
      });
    });

    describe('playthroughs', () => {
      it('putPlaythrough + getPlaythroughsByIfid round-trips', async () => {
        const uniqueIfid = `pt-ifid-${Date.now()}`;
        const record = makePlaythroughRecord('pt1', uniqueIfid);
        await backend.putPlaythrough(record);

        const results = await backend.getPlaythroughsByIfid(uniqueIfid);
        expect(results).toHaveLength(1);
        expect(results[0]!.id).toBe('pt1');
        expect(results[0]!.ifid).toBe(uniqueIfid);
        expect(results[0]!.label).toBe('Playthrough pt1');
      });

      it('deletePlaythroughsByIfid clears all for IFID', async () => {
        const uniqueIfid = `pt-delall-${Date.now()}`;
        const otherIfid = `pt-keep-${Date.now()}`;
        await backend.putPlaythrough(makePlaythroughRecord('ptd1', uniqueIfid));
        await backend.putPlaythrough(makePlaythroughRecord('ptd2', uniqueIfid));
        await backend.putPlaythrough(makePlaythroughRecord('ptd3', otherIfid));

        await backend.deletePlaythroughsByIfid(uniqueIfid);

        const deleted = await backend.getPlaythroughsByIfid(uniqueIfid);
        expect(deleted).toHaveLength(0);

        const kept = await backend.getPlaythroughsByIfid(otherIfid);
        expect(kept).toHaveLength(1);
      });

      it('deletePlaythroughById removes one record', async () => {
        const uniqueIfid = `pt-delone-${Date.now()}`;
        await backend.putPlaythrough(makePlaythroughRecord('pto1', uniqueIfid));
        await backend.putPlaythrough(makePlaythroughRecord('pto2', uniqueIfid));

        await backend.deletePlaythroughById('pto1');

        const results = await backend.getPlaythroughsByIfid(uniqueIfid);
        expect(results).toHaveLength(1);
        expect(results[0]!.id).toBe('pto2');
      });
    });

    describe('meta', () => {
      it('setMeta + getMeta round-trips', async () => {
        await backend.setMeta('testKey', 'testValue');
        const result = await backend.getMeta<string>('testKey');
        expect(result).toBe('testValue');
      });

      it('getMeta returns undefined for missing', async () => {
        const result = await backend.getMeta(`missing-key-${Date.now()}`);
        expect(result).toBeUndefined();
      });

      it('deleteMeta removes the key', async () => {
        const key = `del-key-${Date.now()}`;
        await backend.setMeta(key, 'value');
        await backend.deleteMeta(key);
        const result = await backend.getMeta(key);
        expect(result).toBeUndefined();
      });

      it('deleteMetaByPrefix removes matching keys', async () => {
        const prefix = `pfx-${Date.now()}-`;
        await backend.setMeta(`${prefix}a`, 1);
        await backend.setMeta(`${prefix}b`, 2);
        await backend.setMeta(`other-${Date.now()}`, 3);

        await backend.deleteMetaByPrefix(prefix);

        expect(await backend.getMeta(`${prefix}a`)).toBeUndefined();
        expect(await backend.getMeta(`${prefix}b`)).toBeUndefined();
      });

      it('deleteMetaByIfid removes keys containing the IFID', async () => {
        const uniqueIfid = `ifid-meta-${Date.now()}`;
        const key1 = `currentPlaythroughId.${uniqueIfid}`;
        const key2 = `slot.A.${uniqueIfid}`;
        const otherKey = `unrelated-${Date.now()}`;

        await backend.setMeta(key1, 'value1');
        await backend.setMeta(key2, 'value2');
        await backend.setMeta(otherKey, 'value3');

        await backend.deleteMetaByIfid(uniqueIfid);

        expect(await backend.getMeta(key1)).toBeUndefined();
        expect(await backend.getMeta(key2)).toBeUndefined();
        expect(await backend.getMeta(otherKey)).toBe('value3');
      });

      it('deleteMetaByIfid keeps other stories whose keys merely contain the IFID', async () => {
        const id = `S-${Date.now()}`;
        const keep = [
          `autosave.OTHER-${id}`,
          `autosave.${id}-OTHER`,
          `slot.${id}.OTHER`,
          `slotIndex.${id}x`,
        ];
        await backend.setMeta(`autosave.${id}`, 'a');
        await backend.setMeta(`slotIndex.${id}`, ['n']);
        for (const key of keep) await backend.setMeta(key, 'kept');

        await backend.deleteMetaByIfid(id);

        expect(await backend.getMeta(`autosave.${id}`)).toBeUndefined();
        expect(await backend.getMeta(`slotIndex.${id}`)).toBeUndefined();
        for (const key of keep) expect(await backend.getMeta(key)).toBe('kept');
      });

      it('getAllMetaKeys returns all stored keys', async () => {
        // Use a fresh backend to avoid pollution from other tests
        const freshBackend = createBackend();
        const k1 = `key1-${Date.now()}`;
        const k2 = `key2-${Date.now()}`;
        await freshBackend.setMeta(k1, 'a');
        await freshBackend.setMeta(k2, 'b');

        const keys = await freshBackend.getAllMetaKeys();
        expect(keys).toContain(k1);
        expect(keys).toContain(k2);
      });
    });

    describe('destroy', () => {
      it('destroy clears all data', async () => {
        const uniqueIfid = `destroy-ifid-${Date.now()}`;
        await backend.putSave(makeSaveRecord('ds1', uniqueIfid, PT_ID));
        await backend.putPlaythrough(makePlaythroughRecord('dpt1', uniqueIfid));
        await backend.setMeta('destroyKey', 'value');

        await backend.destroy();

        expect(await backend.getSave('ds1')).toBeUndefined();
        expect(await backend.getPlaythroughsByIfid(uniqueIfid)).toHaveLength(0);
        expect(await backend.getMeta('destroyKey')).toBeUndefined();
      });
    });
  });
}

runBackendSuite('memory backend', () => createMemoryBackend());

runBackendSuite('localStorage backend', () => {
  localStorage.clear();
  return createLocalStorageBackend();
});

describe('getBackend', () => {
  beforeEach(() => {
    // Force the memory fallback, where every detection makes a new store
    vi.stubGlobal('localStorage', undefined);
    resetBackend();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetBackend();
  });

  it('shares one backend between concurrent first calls', async () => {
    const [a, b] = await Promise.all([getBackend(), getBackend()]);
    expect(a).toBe(b);
  });

  it('keeps concurrent cold-start slot saves loadable', async () => {
    const payload = {
      passage: 'Start',
      variables: { n: 1 },
      historyIndex: 0,
      history: [{ passage: 'Start', variables: { n: 1 }, timestamp: 0 }],
    };
    await Promise.all([
      quickSave('cold-start', 'PT', payload, 'alpha'),
      quickSave('cold-start', 'PT', payload, 'beta'),
    ]);

    expect(await hasQuickSave('cold-start', 'alpha')).toBe(true);
    expect(await hasQuickSave('cold-start', 'beta')).toBe(true);
  });

  it('detects a fresh backend when reset during initialization', async () => {
    const pending = getBackend();
    resetBackend();
    const fresh = getBackend();
    expect(await fresh).not.toBe(await pending);
  });
});

describe('indexeddb backend transactions (#271)', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    resetBackend();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetBackend();
  });

  it('closes its connection when another tab deletes the database (#284)', async () => {
    const backend = await getBackend();
    await backend.setMeta('k', 'v');
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase('spindle');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('delete was blocked'));
    });
    // Reopens on the next use, to an empty database
    expect(await backend.getMeta('k')).toBeUndefined();
    await backend.setMeta('k', 'w');
    expect(await backend.getMeta('k')).toBe('w');
  });

  it('commits a clear while another connection keeps the database open (#943)', async () => {
    const backend = await getBackend();
    await backend.setMeta('k', 'v');
    const other = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('spindle');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const versionChange = vi.fn();
    other.onversionchange = versionChange;
    try {
      await backend.destroy();
      const value = await new Promise((resolve, reject) => {
        const req = other.transaction('meta').objectStore('meta').get('k');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      expect(value).toBeUndefined();
      expect(versionChange).not.toHaveBeenCalled();
      await backend.setMeta('k', 'new');
      expect(await backend.getMeta('k')).toBe('new');
    } finally {
      other.close();
    }
  });

  it.each([
    ['indexeddb', false],
    ['localstorage', false],
    ['indexeddb', true],
    ['localstorage', true],
  ] as const)(
    'clears both durable save stores with %s active (single story: %s; #956, #958)',
    async (active, singleStory) => {
      const indexed = await getBackend();
      const fallback = createLocalStorageBackend();
      localStorage.setItem('unrelated-data', 'keep');
      const ifid = 'multiple-backends';
      const other = 'other-story';
      for (const backend of [indexed, fallback]) {
        await backend.putPlaythrough(makePlaythroughRecord('pt', ifid));
        await backend.putSave(makeSaveRecord(backend.type, ifid, 'pt'));
        await backend.setMeta(`slot.example.${ifid}`, backend.type);
        await backend.putPlaythrough(makePlaythroughRecord('other-pt', other));
        await backend.putSave(makeSaveRecord('other-save', other, 'other-pt'));
        await backend.setMeta(`slot.example.${other}`, 'other-save');
      }
      if (active === 'localstorage') {
        const factory = indexedDB;
        vi.stubGlobal('indexedDB', undefined);
        resetBackend();
        expect((await getBackend()).type).toBe(active);
        vi.stubGlobal('indexedDB', factory);
      }

      try {
        if (singleStory) await clearGameData(ifid);
        else await clearAllData();
        for (const backend of [indexed, fallback]) {
          expect(await backend.getSave(backend.type)).toBeUndefined();
          expect(await backend.getSavesByIfid(ifid)).toEqual([]);
          expect(await backend.getPlaythroughsByIfid(ifid)).toEqual([]);
          expect(await backend.getAllMetaKeys()).toEqual(
            singleStory ? [`slot.example.${other}`] : [],
          );
          expect(await backend.getSavesByIfid(other)).toHaveLength(
            singleStory ? 1 : 0,
          );
          expect(await backend.getPlaythroughsByIfid(other)).toHaveLength(
            singleStory ? 1 : 0,
          );
        }
        expect(localStorage.getItem('unrelated-data')).toBe('keep');
      } finally {
        localStorage.removeItem('unrelated-data');
      }
    },
  );

  it('clears the fallback even when the IndexedDB clear fails (#956)', async () => {
    const indexed = await getBackend();
    const fallback = createLocalStorageBackend();
    await fallback.setMeta('fallback', 'old data');
    const failure = new Error('IndexedDB clear failed');
    const destroy = vi.spyOn(indexed, 'destroy').mockRejectedValueOnce(failure);
    const onChange = vi.fn();
    const unwatch = watchSlotChanges('fallback', onChange, true);
    try {
      await expect(clearAllData()).rejects.toBe(failure);
      expect(await fallback.getMeta('fallback')).toBeUndefined();
      expect(onChange).toHaveBeenCalledOnce();
    } finally {
      unwatch();
      destroy.mockRestore();
      await fallback.destroy();
    }
  });

  it('rejects a write whose transaction aborts after the request succeeded', async () => {
    const backend = await getBackend();
    expect(backend.type).toBe('indexeddb');
    await backend.setMeta('review-key', 'old');

    const original = IDBObjectStore.prototype.put;
    let inject = true;
    IDBObjectStore.prototype.put = function (...args) {
      const req = original.apply(this, args);
      if (inject && this.name === 'meta') {
        inject = false;
        const tx = this.transaction;
        req.addEventListener('success', () => tx.abort());
      }
      return req;
    };
    try {
      await expect(backend.setMeta('review-key', 'new')).rejects.toBeDefined();
      expect(await backend.getMeta('review-key')).toBe('old');
      await expect(backend.setMeta('fresh', 'x')).resolves.toBeUndefined();
    } finally {
      IDBObjectStore.prototype.put = original;
    }
  });
});
