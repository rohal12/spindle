// @vitest-environment happy-dom
import { editStored, editStoredRaw } from '../support/encoded-payload';
import { SAVE_FORMAT_VERSION } from '../../src/saves/format';
import { IDBFactory, IDBIndex, IDBObjectStore } from 'fake-indexeddb';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { decodeSavePayload, exportSave } from '../../src/saves/save-manager';
import { useStoryStore, _resetRuntimePhase } from '../../src/store';
import { installStoryAPI, type StoryAPI } from '../../src/story-api';
import { getBackend, resetBackend } from '../../src/saves/storage';
import { populateKnownSaves, renameSave } from '../../src/saves/save-manager';
import type { StoryData, Passage } from '../../src/parser';
import type { SaveExport } from '../../src/saves/types';

function makePassage(pid: number, name: string, content: string): Passage {
  return { pid, name, tags: [], metadata: {}, content };
}

let ifidCounter = 0;

function makeStoryData(ifid: string): StoryData {
  const passages = [
    makePassage(1, 'Start', 'Hello'),
    makePassage(2, 'Room', 'A room'),
  ];
  return {
    name: 'Slot IO',
    startNode: 1,
    ifid,
    format: 'spindle',
    formatVersion: '0.1.0',
    passages: new Map(passages.map((p) => [p.name, p])),
    passagesById: new Map(passages.map((p) => [p.pid, p])),
    userCSS: '',
    userScript: '',
  };
}

/**
 * Run the suite once per storage backend. Spindle picks IndexedDB, then
 * localStorage, then memory; happy-dom has no IndexedDB, so hiding
 * localStorage as well forces the memory backend.
 */
const BACKENDS = [
  { name: 'indexeddb', hide: [] as string[] },
  { name: 'localstorage', hide: [] as string[] },
  { name: 'memory', hide: ['localStorage'] },
] as const;

describe.each(BACKENDS)('Story.exportSave / importSave ($name)', (backend) => {
  let Story: StoryAPI;
  let ifid: string;

  async function saveTo(slot?: string, custom?: Record<string, unknown>) {
    Story.save(slot, custom);
    await vi.waitFor(() => expect(Story.hasSave(slot)).toBe(true));
  }

  beforeEach(async () => {
    if (backend.name === 'indexeddb')
      vi.stubGlobal('indexedDB', new IDBFactory());
    for (const key of backend.hide) vi.stubGlobal(key, undefined);
    resetBackend();
    expect((await getBackend()).type).toBe(backend.name);

    _resetRuntimePhase();
    ifid = `slot-io-${backend.name}-${++ifidCounter}`;
    useStoryStore.setState({ knownSaves: {}, playthroughId: '' });
    useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
    await vi.waitFor(() =>
      expect(useStoryStore.getState().playthroughId).not.toBe(''),
    );

    installStoryAPI();
    Story = window.Story;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetBackend();
  });

  it.runIf(backend.name === 'localstorage')(
    'updates an existing localStorage slot stored as a pointer and save (#1255)',
    async () => {
      await saveTo('source');
      const source = (await Story.exportSave('source'))!;
      const storage = await getBackend();
      const record = (await storage.getSave(source.save.meta.id))!;
      const id = record.meta.id + '-legacy';
      await storage.putSave({ ...record, meta: { ...record.meta, id } });
      await storage.setMeta(`slot.legacy.${ifid}`, id);
      await storage.setMeta(`slotIndex.${ifid}`, ['legacy']);
      await Story.deleteSave('source');
      expect((await Story.listSaves()).map((save) => save.slot)).toEqual([
        'legacy',
      ]);

      await Story.save('legacy');
      expect((await Story.exportSave('legacy'))?.save.meta.id).toBe(id);
      expect((await Story.storage.getInfo()).saveCount).toBe(1);
      await Story.deleteSave('legacy');
      expect(await storage.getSave(id)).toBeUndefined();
      expect(await Story.listSaves()).toEqual([]);
    },
  );

  it.runIf(backend.name === 'localstorage')(
    'reads embedded records once per pass when listing or refreshing slots (#1258)',
    async () => {
      const names = Array.from({ length: 12 }, (_, index) => 'slot-' + index);
      for (const name of names)
        await Story.save(name, { details: 'x'.repeat(8192) });
      const storage = localStorage;
      const getItem = vi.fn(storage.getItem.bind(storage));
      vi.stubGlobal(
        'localStorage',
        new Proxy(storage, {
          get(target, key) {
            return key === 'getItem' ? getItem : Reflect.get(target, key);
          },
        }),
      );
      const countSlotReads = () =>
        getItem.mock.calls.filter(([key]) =>
          key.startsWith('spindle.meta.slot.'),
        ).length;
      expect((await Story.listSaves()).map(({ slot }) => slot)).toEqual(names);
      expect(countSlotReads()).toBeGreaterThanOrEqual(names.length);
      expect(countSlotReads()).toBeLessThanOrEqual(2 * names.length);
      getItem.mockClear();
      expect(Object.keys(await populateKnownSaves(ifid))).toEqual(names);
      expect(countSlotReads()).toBeGreaterThanOrEqual(names.length);
      expect(countSlotReads()).toBeLessThanOrEqual(2 * names.length);
    },
  );

  it.runIf(backend.name === 'indexeddb').each(['rename', 'delete'] as const)(
    'keeps a replacement checkpoint when another transaction starts during %s (#1266, #1267)',
    async (action) => {
      await Story.save('shared');
      const before = (await Story.exportSave('shared'))!.save.meta;
      await Story.restart();
      Story.goto('Room');
      await Story.save('next');
      const storage = await getBackend();
      const next = (await Story.exportSave('next'))!.save.meta;
      const replacement = (await storage.getSave(next.id))!;
      let writing: Promise<unknown> | undefined;
      const writeOnRead = (request: IDBRequest, mode: IDBTransactionMode) => {
        request.addEventListener(
          'success',
          (event) => {
            if (writing) return;
            writing = storage.editSlot!(
              {
                pointer: `slot.shared.${ifid}`,
                named: { index: `slotIndex.${ifid}`, name: 'shared' },
              },
              (current) => ({
                ...replacement,
                meta: {
                  ...replacement.meta,
                  id: current?.meta.id ?? before.id + '-replacement',
                  ...(current?.meta.userTitle
                    ? { title: current.meta.title, userTitle: true }
                    : {}),
                },
              }),
            );
            // A readonly snapshot permits the other transaction to commit
            // before the caller can act on the result.
            if (mode === 'readonly') {
              const callback = request.onsuccess;
              request.onsuccess = null;
              void writing.then(() => callback?.call(request, event));
            }
          },
          { once: true },
        );
      };
      const { get } = IDBObjectStore.prototype;
      const { getAll } = IDBIndex.prototype;
      const read = vi
        .spyOn(IDBObjectStore.prototype, 'get')
        .mockImplementation(function (this: IDBObjectStore, key) {
          const request = get.call(this, key);
          if (
            action === 'rename' &&
            !writing &&
            this.name === 'saves' &&
            key === before.id
          )
            writeOnRead(request, this.transaction.mode);
          return request;
        });
      const list = vi
        .spyOn(IDBIndex.prototype, 'getAll')
        .mockImplementation(function (this: IDBIndex, ...args) {
          const request = getAll.apply(this, args);
          if (
            action === 'delete' &&
            !writing &&
            this.objectStore.name === 'saves'
          )
            writeOnRead(request, this.objectStore.transaction.mode);
          return request;
        });
      try {
        if (action === 'rename') await renameSave(before.id, 'My run');
        else await Story.storage.deletePlaythrough(before.playthroughId);
        expect(writing).toBeDefined();
        await writing;
      } finally {
        read.mockRestore();
        list.mockRestore();
      }
      const saved = (await Story.exportSave('shared'))!.save.meta;
      expect(saved.playthroughId).toBe(next.playthroughId);
      expect(saved.passage).toBe('Room');
      if (action === 'rename') expect(saved.title).toBe('My run');
    },
  );

  it.skipIf(backend.name === 'memory')(
    'resets preferences across stories before restart and keeps new startup writes (#928)',
    async () => {
      const setting = (story: string, name: string) =>
        `spindle.setting.${JSON.stringify(story)}.${name}`;
      localStorage.setItem('spindle.other.settings', '{"mode": false}');
      localStorage.setItem(setting('other', 'mode'), '{"value":false}');
      localStorage.setItem('unrelated-setting', 'keep');
      Story.settings.addToggle('reset-mode', { label: 'Mode', default: true });
      Story.settings.set('reset-mode', false);
      let atRestart: unknown;
      const off = Story.on('storyinit', () => {
        atRestart = Story.settings.get('reset-mode');
        Story.settings.set('from-startup', 'new');
      });

      try {
        await Story.storage.clearAllData();

        expect(atRestart).toBe(true);
        expect(Story.settings.get('reset-mode')).toBe(true);
        expect(localStorage.getItem(setting(ifid, 'reset-mode'))).toBeNull();
        expect(localStorage.getItem('spindle.other.settings')).toBeNull();
        expect(localStorage.getItem(setting('other', 'mode'))).toBeNull();
        expect(localStorage.getItem('unrelated-setting')).toBe('keep');
        expect(localStorage.getItem(setting(ifid, 'from-startup'))).toBe(
          '{"value":"new"}',
        );
      } finally {
        off();
        localStorage.removeItem('unrelated-setting');
      }
    },
  );

  it('exports a slot as a portable SaveExport', async () => {
    Story.set('hp', 42);
    await saveTo('slot-1', { day: 3 });

    const data = await Story.exportSave('slot-1');
    expect(data).not.toBeNull();
    expect(data!.formatVersion).toBe(SAVE_FORMAT_VERSION);
    expect(data!.ifid).toBe(ifid);
    expect(data!.save.meta.custom).toMatchObject({ day: 3, slot: 'slot-1' });
    expect(decodeSavePayload(data!.save.payload).variables).toEqual({ hp: 42 });

    // Plain JSON: survives a file round-trip unchanged
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
  });

  it.each([false, true])(
    'preserves a working slot when a removed passage appears in imported history (current: %s)',
    async (removedCurrent) => {
      Story.goto('Room');
      if (!removedCurrent) Story.goto('Start');
      await Story.save('old');
      const old = await Story.exportSave('old');

      const revised = makeStoryData(ifid);
      revised.passages.delete('Room');
      revised.passagesById.delete(2);
      useStoryStore.getState().init(revised);
      await Story.save('working', { day: 3 });
      const original = await Story.getSaveInfo('working');

      await expect(Story.importSave(old, 'working')).rejects.toThrow(
        /passage "Room"/,
      );
      expect(await Story.getSaveInfo('working')).toEqual(original);
      await Story.load('working');
      expect(Story.passage).toBe('Start');
    },
  );

  it('rejects nonportable metadata before replacing a working save', async () => {
    await Story.save('working', { day: 3 });
    const original = await Story.getSaveInfo('working');
    for (const value of [42n, new Map([['a', 1]]), new Set([2])]) {
      await expect(Story.save('working', { value })).rejects.toThrow(
        /JSON-compatible/,
      );
      expect(await Story.getSaveInfo('working')).toEqual(original);
    }
  });

  it.skipIf(backend.name !== 'indexeddb')(
    'exports legacy JSON representations and drops unserializable fields without rewriting the save (#925)',
    async () => {
      await Story.save('legacy', { day: 3 });
      const { save } = (await Story.exportSave('legacy'))!;
      const date = new Date('2020-02-01T00:00:00Z');
      const cycle: { self?: unknown } = {};
      cycle.self = cycle;
      Object.assign(save.meta.custom, {
        nested: { date },
        counter: 1n,
        cycle,
      });
      const backend = await getBackend();
      await backend.putSave(save);

      await Story.load('legacy');
      const backup = (await Story.exportSave('legacy'))!;
      expect(backup.save.meta.custom).toEqual({
        slot: 'legacy',
        isAutosave: false,
        day: 3,
        nested: { date: date.toISOString() },
      });
      expect((await exportSave(save.meta.id))?.save).toEqual(backup.save);
      expect(await backend.getSave(save.meta.id)).toEqual(save);
      await Story.importSave(backup, 'restored');
      expect((await Story.getSaveInfo('restored'))?.custom.nested).toEqual({
        date: date.toISOString(),
      });
    },
  );

  it.skipIf(backend.name !== 'indexeddb')(
    'upgrades older metadata on slot overwrite (#909)',
    async () => {
      await Story.save('legacy', { day: 3 });
      const { save } = (await Story.exportSave('legacy'))!;
      Object.assign(save.meta.custom, {
        counter: 1n,
        flags: new Map([['a', 1]]),
      });
      await (await getBackend()).putSave(save);

      await Story.load('legacy');
      await expect(Story.save('legacy', { counter: 2n })).rejects.toThrow(
        /JSON-compatible/,
      );
      Story.set('hp', 42);
      await Story.save('legacy');

      const updated = (await Story.exportSave('legacy'))!.save;
      expect(updated.meta.id).toBe(save.meta.id);
      expect(updated.meta.custom).toEqual({
        slot: 'legacy',
        isAutosave: false,
        day: 3,
      });
      expect(decodeSavePayload(updated.payload).variables.hp).toBe(42);
    },
  );

  it('exportSave resolves to null for an empty slot', async () => {
    expect(await Story.exportSave('nothing-here')).toBeNull();
    expect(await Story.exportSave()).toBeNull();
  });

  it('imports into an empty slot and the slot loads', async () => {
    Story.set('hp', 42);
    // Recorded on entering Room, which is what a load restores
    Story.goto('Room');
    await saveTo('slot-1', { day: 3 });
    const file = JSON.stringify(await Story.exportSave('slot-1'));

    const info = await Story.importSave(JSON.parse(file), 'slot-2');
    expect(info).toMatchObject({
      slot: 'slot-2',
      passage: 'Room',
      custom: { day: 3, slot: 'slot-2', isAutosave: false },
    });

    // Known-saves index and slot listing are up to date
    expect(Story.hasSave('slot-2')).toBe(true);
    const listed = await Story.listSaves();
    expect(listed.map((s) => s.slot).sort()).toEqual(['slot-1', 'slot-2']);
    expect(await Story.getSaveInfo('slot-2')).toEqual(info);

    // Loading the imported slot restores its state
    Story.set('hp', 1);
    Story.load('slot-2');
    await vi.waitFor(() => expect(Story.get('hp')).toBe(42));
  });

  it('replaces the save already in the target slot', async () => {
    Story.set('hp', 10);
    await saveTo('slot-1');
    Story.set('hp', 20);
    await saveTo('slot-2');
    const before = await (await getBackend()).getSavesByIfid(ifid);

    const data = await Story.exportSave('slot-1');
    await Story.importSave(data, 'slot-2');

    const after = await (await getBackend()).getSavesByIfid(ifid);
    expect(after).toHaveLength(before.length);
    expect(
      decodeSavePayload((await Story.exportSave('slot-2'))!.save.payload)
        .variables,
    ).toEqual({
      hp: 10,
    });
  });

  it('imports into the default slot', async () => {
    await saveTo();
    const data = await Story.exportSave();
    Story.deleteSave();
    await vi.waitFor(() => expect(Story.hasSave()).toBe(false));

    const info = await Story.importSave(data);
    expect(info.slot).toBe('');
    expect(info.custom).toMatchObject({ isAutosave: true });
    expect(info.custom).not.toHaveProperty('slot');
    expect(Story.hasSave()).toBe(true);
  });

  it('rejects saves from another story and leaves the slot alone', async () => {
    await saveTo('slot-1');
    const data = (await Story.exportSave('slot-1'))!;
    const foreign: SaveExport = {
      ...data,
      ifid: 'some-other-story',
      save: {
        ...data.save,
        meta: { ...data.save.meta, ifid: 'some-other-story' },
      },
    };

    await expect(Story.importSave(foreign, 'slot-9')).rejects.toThrow(
      /different story/,
    );
    expect(Story.hasSave('slot-9')).toBe(false);
    expect(await Story.getSaveInfo('slot-9')).toBeNull();
  });

  it('rejects data that is not a save export', async () => {
    await expect(
      Story.importSave({ hello: 'world' }, 'slot-1'),
    ).rejects.toThrow('Invalid save file format');
    await expect(Story.importSave(null, 'slot-1')).rejects.toThrow(
      'Invalid save file format',
    );
    expect(Story.hasSave('slot-1')).toBe(false);
  });

  it('rejects malformed history and keeps the save it would replace', async () => {
    // Loads restore the moment's entry snapshot, so set hp before entering
    Story.set('hp', 42);
    Story.goto('Room');
    await saveTo('slot-1');
    const before = await Story.getSaveInfo('slot-1');
    const data = (await Story.exportSave('slot-1'))!;
    const malformed = structuredClone(data);
    malformed.save.payload = editStored(
      malformed.save.payload,
      (p) => (p.history = [null]),
    );

    await expect(Story.importSave(malformed, 'slot-1')).rejects.toThrow(
      'Invalid save file format',
    );
    expect(await Story.getSaveInfo('slot-1')).toEqual(before);
    Story.set('hp', 1);
    await expect(Story.load('slot-1')).resolves.toBeUndefined();
    expect(Story.get('hp')).toBe(42);
    expect(Story.passage).toBe('Room');
  });

  it.each([
    ['the live variables', 'variables'],
    ['a history moment', 'history'],
  ])(
    'rejects a malformed encoded value in %s and keeps the save it would replace',
    async (_, where) => {
      Story.set('hp', 42);
      Story.goto('Room');
      await saveTo('slot-1');
      const before = await Story.getSaveInfo('slot-1');
      const data = (await Story.exportSave('slot-1'))!;
      const malformed = structuredClone(data);
      // A Map whose entries point past the end of the data. The moments
      // may share their variables with the live ones: replace, not edit
      malformed.save.payload = editStoredRaw(
        malformed.save.payload,
        (p) => {
          const holder = where === 'variables' ? p : p.history[0];
          holder.variables = { ...holder.variables, inventory: '__BAD__' };
        },
        '["Map",999,999]',
      );

      await expect(Story.importSave(malformed, 'slot-1')).rejects.toThrow(
        'Invalid save file format',
      );
      expect(await Story.getSaveInfo('slot-1')).toEqual(before);
      Story.set('hp', 1);
      await expect(Story.load('slot-1')).resolves.toBeUndefined();
      expect(Story.get('hp')).toBe(42);
      expect(Story.passage).toBe('Room');
    },
  );

  it('rejects an out-of-range history index', async () => {
    await saveTo('slot-1');
    const data = (await Story.exportSave('slot-1'))!;
    const malformed = structuredClone(data);
    malformed.save.payload = editStored(
      malformed.save.payload,
      (p) => (p.historyIndex = 5),
    );

    await expect(Story.importSave(malformed, 'slot-2')).rejects.toThrow(
      'Invalid save file format',
    );
    expect(Story.hasSave('slot-2')).toBe(false);
  });

  it.each([
    ['the default slot', undefined],
    ['a named slot', 'slot-1'],
  ])(
    'a save to %s after restart belongs to the new playthrough',
    async (_, slot) => {
      Story.set('hp', 10);
      await saveTo(slot);
      const oldPt = useStoryStore.getState().playthroughId;

      Story.restart();
      await vi.waitFor(() =>
        expect(useStoryStore.getState().playthroughId).not.toBe(oldPt),
      );
      const newPt = useStoryStore.getState().playthroughId;
      Story.set('hp', 20);
      Story.goto('Room');
      await Story.save(slot);

      const data = (await Story.exportSave(slot))!;
      expect(data.save.meta.playthroughId).toBe(newPt);

      // Deleting the old playthrough keeps the new game's save
      await Story.storage.deletePlaythrough(oldPt);
      expect(Story.hasSave(slot)).toBe(true);
      Story.set('hp', 1);
      await Story.load(slot);
      expect(Story.get('hp')).toBe(20);
      expect(Story.passage).toBe('Room');
    },
  );

  it.each([
    ['the default slot', undefined],
    ['a named slot', 'slot-1'],
  ])('overwriting %s refreshes its generated title', async (_, slot) => {
    Story.saves.setTitleGenerator(
      (p) => `${p.passage} with ${p.variables.hp} hp`,
    );
    try {
      await Story.save(slot);
      expect((await Story.getSaveInfo(slot))!.title).toBe('Start with 100 hp');

      Story.set('hp', 20);
      Story.goto('Room');
      await Story.save(slot);

      const info = (await Story.getSaveInfo(slot))!;
      expect(info.title).toBe('Room with 20 hp');
      expect(info.passage).toBe('Room');
      // Survives a fresh read from the backend
      const data = (await Story.exportSave(slot))!;
      expect(data.save.meta.title).toBe('Room with 20 hp');
    } finally {
      Story.saves.setTitleGenerator(null as any);
    }
  });

  it('overwriting a slot keeps a title the player renamed it to', async () => {
    await Story.save('slot-1');
    const { id } = (await Story.exportSave('slot-1'))!.save.meta;
    await renameSave(id, 'My run');

    Story.goto('Room');
    await Story.save('slot-1');

    const info = (await Story.getSaveInfo('slot-1'))!;
    expect(info.title).toBe('My run');
    expect(info.passage).toBe('Room');

    // A renamed save exported and imported elsewhere stays renamed
    const data = (await Story.exportSave('slot-1'))!;
    await Story.importSave(data, 'slot-2');
    Story.goto('Start');
    await Story.save('slot-2');
    expect((await Story.getSaveInfo('slot-2'))!.title).toBe('My run');
  });

  it('creates an "Imported" playthrough for an unknown playthrough', async () => {
    await saveTo('slot-1');
    const data = (await Story.exportSave('slot-1'))!;
    data.save.meta.playthroughId = 'playthrough-from-another-browser';

    await Story.importSave(data, 'slot-2');

    const playthroughs = await (await getBackend()).getPlaythroughsByIfid(ifid);
    expect(
      playthroughs.find((p) => p.id === 'playthrough-from-another-browser'),
    ).toMatchObject({ label: 'Imported' });
  });

  it("addresses the default save by the slot '' its SaveInfo reports", async () => {
    Story.set('hp', 42);
    // Recorded on entering Room, which is what a load restores
    Story.goto('Room');
    await saveTo();
    const info = (await Story.getSaveInfo())!;
    expect(info.slot).toBe('');

    // Lookup and listing
    expect(await Story.getSaveInfo(info.slot)).toEqual(info);
    expect(Story.hasSave(info.slot)).toBe(true);
    expect(await Story.listSaves()).toEqual([info]);

    // Export
    const data = (await Story.exportSave(info.slot))!;
    expect(data).not.toBeNull();
    expect(data.save.meta.id).toBe((await Story.exportSave())!.save.meta.id);

    // Load
    Story.set('hp', 1);
    Story.load(info.slot);
    await vi.waitFor(() => expect(Story.get('hp')).toBe(42));

    // Save into '' overwrites the default save instead of creating a slot
    Story.set('hp', 7);
    Story.save(info.slot);
    await vi.waitFor(async () =>
      expect(
        decodeSavePayload((await Story.exportSave())!.save.payload).variables,
      ).toMatchObject({
        hp: 7,
      }),
    );
    expect((await Story.listSaves()).map((s) => s.slot)).toEqual(['']);

    // Import into '' replaces the default save
    const imported = await Story.importSave(data, info.slot);
    expect(imported.slot).toBe('');
    expect(imported.custom).toMatchObject({ isAutosave: true });
    expect(imported.custom).not.toHaveProperty('slot');
    expect(
      decodeSavePayload((await Story.exportSave())!.save.payload).variables,
    ).toEqual({
      hp: 42,
    });
    expect((await Story.listSaves()).map((s) => s.slot)).toEqual(['']);

    // Delete
    Story.deleteSave(info.slot);
    await vi.waitFor(() => expect(Story.hasSave()).toBe(false));
    expect(await Story.getSaveInfo()).toBeNull();
    expect(await Story.listSaves()).toEqual([]);
  });

  it('round-trips every listed slot through lookup, export, import and delete', async () => {
    await saveTo();
    await saveTo('slot-1');
    const listed = await Story.listSaves();
    expect(listed.map((s) => s.slot).sort()).toEqual(['', 'slot-1']);

    for (const info of listed) {
      expect(await Story.getSaveInfo(info.slot)).toEqual(info);
      const data = (await Story.exportSave(info.slot))!;
      expect(data).not.toBeNull();
      expect((await Story.importSave(data, info.slot)).slot).toBe(info.slot);
    }
    expect((await Story.listSaves()).map((s) => s.slot).sort()).toEqual([
      '',
      'slot-1',
    ]);

    for (const info of listed) Story.deleteSave(info.slot);
    await vi.waitFor(async () => expect(await Story.listSaves()).toEqual([]));
  });

  it('agrees with storage for slot names found on Object.prototype', async () => {
    expect(Story.hasSave('constructor')).toBe(false);
    expect(await Story.getSaveInfo('constructor')).toBeNull();
    expect(Story.hasSave('toString')).toBe(false);
    expect(await Story.getSaveInfo('toString')).toBeNull();

    await Story.save('constructor');
    await Story.save('__proto__');
    expect(Story.hasSave('constructor')).toBe(true);
    expect(Story.hasSave('__proto__')).toBe(true);
    expect(Story.hasSave('toString')).toBe(false);

    // After a reload, known saves are rebuilt from the slot index
    const known = await populateKnownSaves(ifid);
    expect(Object.keys(known).sort()).toEqual(['__proto__', 'constructor']);
    expect(Object.prototype.hasOwnProperty.call(known, 'toString')).toBe(false);

    await Story.deleteSave('__proto__');
    expect(Story.hasSave('__proto__')).toBe(false);
    expect(Story.hasSave('constructor')).toBe(true);
  });

  it('indexes every slot when saving to new slots concurrently', async () => {
    Story.save('parallel-a');
    Story.save('parallel-b');
    Story.save('parallel-c');
    await vi.waitFor(() => {
      expect(Story.hasSave('parallel-a')).toBe(true);
      expect(Story.hasSave('parallel-b')).toBe(true);
      expect(Story.hasSave('parallel-c')).toBe(true);
    });

    expect((await Story.listSaves()).map((s) => s.slot).sort()).toEqual([
      'parallel-a',
      'parallel-b',
      'parallel-c',
    ]);
    // After a reload, known saves are rebuilt from the slot index
    expect(await populateKnownSaves(ifid)).toEqual({
      'parallel-a': true,
      'parallel-b': true,
      'parallel-c': true,
    });
  });

  it('indexes every slot when importing into new slots concurrently', async () => {
    await saveTo();
    const data = (await Story.exportSave())!;

    await Promise.all([
      Story.importSave(data, 'import-a'),
      Story.importSave(data, 'import-b'),
      Story.importSave(data, 'import-c'),
    ]);

    expect((await Story.listSaves()).map((s) => s.slot).sort()).toEqual([
      '',
      'import-a',
      'import-b',
      'import-c',
    ]);
    expect(await populateKnownSaves(ifid)).toEqual({
      '': true,
      'import-a': true,
      'import-b': true,
      'import-c': true,
    });
  });

  it('removes every slot from the index when deleting slots concurrently', async () => {
    await saveTo('slot-1');
    await saveTo('slot-2');
    await saveTo('slot-3');

    Story.deleteSave('slot-1');
    Story.deleteSave('slot-2');
    Story.save('slot-4');
    await vi.waitFor(() => {
      expect(Story.hasSave('slot-1')).toBe(false);
      expect(Story.hasSave('slot-2')).toBe(false);
      expect(Story.hasSave('slot-4')).toBe(true);
    });

    const index = await (await getBackend()).getMeta(`slotIndex.${ifid}`);
    expect(index).toEqual(['slot-3', 'slot-4']);
  });
});

describe.each(BACKENDS)(
  'saves issued while a playthrough is being set up ($name)',
  (backend) => {
    let Story: StoryAPI;
    let ifid: string;

    async function playthroughs() {
      const records = await (await getBackend()).getPlaythroughsByIfid(ifid);
      return records
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((p) => [p.id, p.label]);
    }

    async function currentPlaythroughMeta() {
      return (await getBackend()).getMeta<string>(
        `currentPlaythroughId.${ifid}`,
      );
    }

    async function initAndWait() {
      useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
      await vi.waitFor(() =>
        expect(useStoryStore.getState().playthroughId).not.toBe(''),
      );
      return useStoryStore.getState().playthroughId;
    }

    beforeEach(async () => {
      if (backend.name === 'indexeddb')
        vi.stubGlobal('indexedDB', new IDBFactory());
      for (const key of backend.hide) vi.stubGlobal(key, undefined);
      resetBackend();
      expect((await getBackend()).type).toBe(backend.name);

      _resetRuntimePhase();
      ifid = `pt-setup-${backend.name}-${++ifidCounter}`;
      useStoryStore.setState({ knownSaves: {}, playthroughId: '' });
      installStoryAPI();
      Story = window.Story;
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      resetBackend();
    });

    it.each([
      ['the default slot', undefined],
      ['a named slot', 'slot-1'],
    ])(
      'a save to %s right after restart belongs to the new playthrough',
      async (_, slot) => {
        const oldPt = await initAndWait();
        await Story.save(slot);

        Story.restart();
        const newPt = useStoryStore.getState().playthroughId;
        expect(newPt).not.toBe(oldPt);
        expect(newPt).not.toBe('');
        await Story.save(slot);

        const data = (await Story.exportSave(slot))!;
        expect(data.save.meta.playthroughId).toBe(newPt);
        // The playthrough record is stored by the time the save is
        expect((await playthroughs()).map(([id]) => id)).toContain(newPt);
        expect(await currentPlaythroughMeta()).toBe(newPt);

        // Deleting the old playthrough keeps the new game's save
        await Story.storage.deletePlaythrough(oldPt);
        expect(Story.hasSave(slot)).toBe(true);
      },
    );

    it('restart, save, restart: the save stays in the playthrough it was issued in', async () => {
      const first = await initAndWait();

      Story.restart();
      const second = useStoryStore.getState().playthroughId;
      const saved = Story.save('slot-1');
      Story.restart();
      const third = useStoryStore.getState().playthroughId;
      await saved;

      expect(new Set([first, second, third]).size).toBe(3);
      const data = (await Story.exportSave('slot-1'))!;
      expect(data.save.meta.playthroughId).toBe(second);

      // Playthroughs are created in order, with distinct labels
      await vi.waitFor(async () =>
        expect(await currentPlaythroughMeta()).toBe(third),
      );
      expect(await playthroughs()).toEqual([
        [first, 'Playthrough 1'],
        [second, 'Playthrough 2'],
        [third, 'Playthrough 3'],
      ]);
      expect(useStoryStore.getState().playthroughId).toBe(third);
    });

    it('a save issued before the initial playthrough is known is tagged with it', async () => {
      useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
      expect(useStoryStore.getState().playthroughId).toBe('');

      await Story.save('slot-1');

      const pt = useStoryStore.getState().playthroughId;
      expect(pt).not.toBe('');
      const data = (await Story.exportSave('slot-1'))!;
      expect(data.save.meta.playthroughId).toBe(pt);
      expect(Story.hasSave('slot-1')).toBe(true);
    });

    it('a restart before the initial playthrough is known replaces it', async () => {
      useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
      Story.restart();
      const restartPt = useStoryStore.getState().playthroughId;
      expect(restartPt).not.toBe('');

      await Story.save('slot-1');

      expect(useStoryStore.getState().playthroughId).toBe(restartPt);
      expect(await currentPlaythroughMeta()).toBe(restartPt);
      expect((await Story.exportSave('slot-1'))!.save.meta.playthroughId).toBe(
        restartPt,
      );
      expect(await playthroughs()).toEqual([
        [expect.any(String), 'Playthrough 1'],
        [restartPt, 'Playthrough 2'],
      ]);
    });

    it('a load issued while the playthrough is pending keeps the stored one', async () => {
      const pt = await initAndWait();
      Story.set('hp', 5);
      // Recorded on entering Room, which is what a load restores
      Story.goto('Room');
      await Story.save('slot-1');

      // Reload: init again and load at once
      useStoryStore.setState({ knownSaves: {}, playthroughId: '' });
      useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
      await Story.load('slot-1');
      expect(Story.passage).toBe('Room');
      expect(Story.get('hp')).toBe(5);

      await Story.save('slot-2');
      expect(useStoryStore.getState().playthroughId).toBe(pt);
      expect((await Story.exportSave('slot-2'))!.save.meta.playthroughId).toBe(
        pt,
      );
      expect(Story.hasSave('slot-1')).toBe(true);
      expect(Story.hasSave('slot-2')).toBe(true);
    });
  },
);
