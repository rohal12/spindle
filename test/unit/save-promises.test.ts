// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { decodeSavePayload } from '../../src/saves/save-manager';
import { useStoryStore, _resetRuntimePhase } from '../../src/store';
import { installStoryAPI, type StoryAPI } from '../../src/story-api';
import { resetEmitter } from '../../src/event-emitter';
import { getBackend, resetBackend } from '../../src/saves/storage';
import * as saveManager from '../../src/saves/save-manager';
import type { StoryData, Passage } from '../../src/parser';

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
    name: 'Save promises',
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

describe('awaitable Story.save / deleteSave / load', () => {
  let Story: StoryAPI;

  beforeEach(async () => {
    resetBackend();
    await getBackend();
    resetEmitter();
    _resetRuntimePhase();
    useStoryStore.setState({ knownSaves: {}, playthroughId: '' });
    useStoryStore
      .getState()
      .init(makeStoryData(`save-promises-${++ifidCounter}`), { hp: 100 });
    await vi.waitFor(() =>
      expect(useStoryStore.getState().playthroughId).not.toBe(''),
    );
    installStoryAPI();
    Story = window.Story;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetBackend();
  });

  it('save() resolves after the save is persisted and listed', async () => {
    const after = vi.fn();
    Story.on('aftersave', after);

    await Story.save('slot-1', { day: 2 });

    expect(after).toHaveBeenCalledWith('slot-1');
    expect(Story.hasSave('slot-1')).toBe(true);
    const saves = await Story.listSaves();
    expect(saves.map((s) => s.slot)).toEqual(['slot-1']);
  });

  it('snapshots nested metadata after synchronous beforesave hooks (#1061)', async () => {
    Story.on('beforesave', (slot, custom) => {
      if (custom) custom.hook = slot;
    });
    const metadata = { chapter: { name: 'Home' } };
    const first = Story.save('first', metadata);
    metadata.chapter.name = 'Away';
    const second = Story.save('second', metadata);
    metadata.chapter.name = 'Later';
    await Promise.all([first, second]);
    expect((await Story.getSaveInfo('first'))?.custom).toMatchObject({
      chapter: { name: 'Home' },
      hook: 'first',
    });
    expect((await Story.getSaveInfo('second'))?.custom).toMatchObject({
      chapter: { name: 'Away' },
      hook: 'second',
    });
    await expect(
      Story.save('invalid', { chapter: () => 'Home' }),
    ).rejects.toThrow('Save metadata must contain only JSON-compatible values');
    expect(await Story.getSaveInfo('invalid')).toBeNull();
  });

  it('deleteSave() resolves after the save is removed', async () => {
    await Story.save('slot-1');
    await Story.save('slot-2');

    await Story.deleteSave('slot-1');

    expect(Story.hasSave('slot-1')).toBe(false);
    const saves = await Story.listSaves();
    expect(saves.map((s) => s.slot)).toEqual(['slot-2']);
  });

  it('gives each save queued behind a load its own metadata for beforesave (#1105)', async () => {
    Story.on('beforesave', (slot, custom) => {
      const chapter = custom?.chapter as { name: string };
      chapter.name += ` (${slot})`;
    });
    const metadata = { chapter: { name: 'Home' } };
    const load = Story.load('empty');
    const first = Story.save('first', metadata);
    metadata.chapter.name = 'Away';
    const second = Story.save('second', metadata);
    metadata.chapter.name = 'Later';
    await Promise.all([load, first, second]);
    expect(metadata.chapter.name).toBe('Later');
    expect((await Story.getSaveInfo('first'))?.custom).toMatchObject({
      chapter: { name: 'Home (first)' },
    });
    expect((await Story.getSaveInfo('second'))?.custom).toMatchObject({
      chapter: { name: 'Away (second)' },
    });
  });

  it('includes queued save hooks in the original passage after an empty load (#1110)', async () => {
    const before = vi.fn(() => Story.set('hp', 55));
    Story.on('beforesave', before);
    const load = Story.load('empty');
    const save = Story.save('checkpoint');
    Story.goto('Room');
    await Promise.all([load, save]);

    expect(before).toHaveBeenCalledExactlyOnceWith('checkpoint', undefined);
    expect(Story.passage).toBe('Room');
    await Story.load('checkpoint');
    expect(Story.passage).toBe('Start');
    expect(Story.get('hp')).toBe(55);
  });

  it('captures save hook writes after rejecting a load that changed a variable (#1110)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await Story.save('other');
    Story.set('hp', 80);
    Story.goto('Room');
    const off = Story.on('beforeload', () => {
      Story.set('hp', 20);
      throw new Error('load rejected');
    });
    Story.on('beforesave', () => Story.set('hp', 20));
    const load = Story.load('other');
    const save = Story.save('checkpoint');
    await expect(load).rejects.toThrow('load rejected');
    await save;
    off();

    await Story.load('checkpoint');
    expect(Story.passage).toBe('Room');
    expect(Story.get('hp')).toBe(20);
  });

  it('rejects queued metadata that cannot round-trip through JSON', async () => {
    class Chapter {
      name = 'Home';
    }
    await Story.save('slot', { chapter: { name: 'Earlier' } });
    const load = Story.load('empty');
    await expect(
      Story.save('slot', { chapter: new Chapter() }),
    ).rejects.toThrow('Save metadata must contain only JSON-compatible values');
    await load;
    expect((await Story.getSaveInfo('slot'))?.custom).toMatchObject({
      chapter: { name: 'Earlier' },
    });
  });

  it('load() resolves after the loaded state is applied', async () => {
    // Loads restore the moment's entry snapshot, so set hp before entering
    Story.set('hp', 42);
    Story.goto('Room');
    await Story.save('slot-1');
    Story.set('hp', 1);
    Story.goto('Start');

    await Story.load('slot-1');

    expect(Story.get('hp')).toBe(42);
    expect(Story.passage).toBe('Room');
  });

  it('keeps startup saves in the run restarted by beforeload (#924)', async () => {
    let backup: Promise<void> | undefined;
    let startup: Promise<void> | undefined;
    let restartingFromLoad = false;
    Story.on('storyinit', () => {
      if (restartingFromLoad) startup = Story.save('startup');
    });
    Story.goto('Room');
    await Story.save('first');
    Story.restart();
    await Story.save('second');
    const outgoing = (await Story.exportSave('second'))!.save.meta
      .playthroughId;

    Story.on('beforeload', () => {
      backup = Story.save('backup');
      restartingFromLoad = true;
      Story.restart();
    });
    await Story.load('first');
    await Promise.all([backup, startup]);
    await Story.save('third');

    expect(Story.passage).toBe('Start');
    expect((await Story.exportSave('backup'))?.save.meta.playthroughId).toBe(
      outgoing,
    );
    const restarted = (await Story.exportSave('third'))!.save.meta
      .playthroughId;
    expect(restarted).not.toBe(outgoing);
    expect((await Story.exportSave('startup'))?.save.meta.playthroughId).toBe(
      restarted,
    );
    await Story.storage.deletePlaythrough(outgoing);
    expect(await Story.getSaveInfo('startup')).not.toBeNull();
  });

  // Found by the save model property test (test/property/saves-model)
  it('deleting the current playthrough moves the game to a new one', async () => {
    const ifid = useStoryStore.getState().storyData!.ifid;
    const old = useStoryStore.getState().playthroughId;
    await Story.save('slot-1');

    await Story.storage.deletePlaythrough(old);
    const current = useStoryStore.getState().playthroughId;
    expect(current).not.toBe(old);
    expect(current).not.toBe('');
    expect(Story.hasSave('slot-1')).toBe(false);

    // Later saves belong to the new playthrough, not to a deleted one
    await Story.save('slot-2');
    const groups = await saveManager.getSavesGrouped(ifid);
    expect(
      groups.map((g) => [
        g.playthrough.id,
        g.playthrough.label,
        g.saves.length,
      ]),
    ).toEqual([[current, 'Playthrough 2', 1]]);
  });

  it('load() of an empty slot resolves without changing state', async () => {
    Story.set('hp', 7);
    await expect(Story.load('nothing-here')).resolves.toBeUndefined();
    expect(Story.get('hp')).toBe(7);
  });

  it('save() rejects when persisting fails, and still records saveError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(saveManager, 'quickSave').mockRejectedValueOnce(
      new Error('disk full'),
    );

    await expect(Story.save('slot-1')).rejects.toThrow('disk full');
    expect(useStoryStore.getState().saveError).toBe('disk full');
    expect(Story.hasSave('slot-1')).toBe(false);
  });

  it('save() rejects when a beforesave hook throws, and records saveError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const after = vi.fn();
    Story.on('beforesave', () => {
      throw new Error('hook failed');
    });
    Story.on('aftersave', after);

    let pending: Promise<void> | undefined;
    expect(() => {
      pending = Story.save('slot-1');
    }).not.toThrow();

    await expect(pending).rejects.toThrow('hook failed');
    expect(useStoryStore.getState().saveError).toBe('hook failed');
    expect(after).not.toHaveBeenCalled();
    expect(Story.hasSave('slot-1')).toBe(false);
    expect(await Story.listSaves()).toEqual([]);
  });

  it('save() rejects when capturing the payload throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getSavePayload } = useStoryStore.getState();
    useStoryStore.setState({
      getSavePayload: () => {
        throw new Error('cannot serialize');
      },
    });
    try {
      let pending: Promise<void> | undefined;
      expect(() => {
        pending = Story.save('slot-1');
      }).not.toThrow();

      await expect(pending).rejects.toThrow('cannot serialize');
      expect(useStoryStore.getState().saveError).toBe('cannot serialize');
    } finally {
      useStoryStore.setState({ getSavePayload });
    }
  });

  it('beforesave still runs before the payload is captured', async () => {
    Story.on('beforesave', () => Story.set('hp', 55));
    await Story.save('slot-1');

    const data = await Story.exportSave('slot-1');
    expect(decodeSavePayload(data!.save.payload).variables.hp).toBe(55);
  });

  it('an ignored failing save does not cause an unhandled rejection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(saveManager, 'quickSave').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      Story.save('slot-1'); // not awaited
      await vi.waitFor(() =>
        expect(useStoryStore.getState().saveError).toBe('disk full'),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// Shrunk counterexamples of the save race property test
// (test/property/saves-race): storage operations issued together, without
// awaiting, take effect in the order they were called.
describe('storage operations run in call order', () => {
  let Story: StoryAPI;
  let ifid: string;

  function boot(): void {
    resetEmitter();
    _resetRuntimePhase();
    useStoryStore.getState().init(makeStoryData(ifid), { hp: 100 });
  }

  beforeEach(async () => {
    resetBackend();
    await getBackend();
    useStoryStore.setState({ knownSaves: {}, playthroughId: '' });
    ifid = `save-order-${++ifidCounter}`;
    boot();
    await vi.waitFor(() =>
      expect(useStoryStore.getState().playthroughId).not.toBe(''),
    );
    installStoryAPI();
    Story = window.Story;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetBackend();
  });

  it('a delete issued right after a save deletes it', async () => {
    const saved = Story.save('b');
    const deleted = Story.deleteSave('b');
    await Promise.all([saved, deleted]);

    expect(Story.hasSave('b')).toBe(false);
    expect(await Story.listSaves()).toEqual([]);
  });

  it('a load issued right after a save loads it', async () => {
    Story.set('hp', 7);
    Story.goto('Room');
    const saved = Story.save();
    Story.goto('Start');
    const loaded = Story.load();
    await Promise.all([saved, loaded]);

    expect(Story.passage).toBe('Room');
    expect(Story.get('hp')).toBe(7);
  });

  it('a rename issued during an overwrite keeps both', async () => {
    await Story.save('a');
    const id = (await Story.exportSave('a'))!.save.meta.id;
    // Hold the overwrite's read of the record until the rename has run
    const backend = await getBackend();
    const getSave = backend.getSave.bind(backend);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.spyOn(backend, 'getSave').mockImplementationOnce(async (saveId) => {
      const record = await getSave(saveId);
      await held;
      return record;
    });

    Story.goto('Room');
    const saved = Story.save('a');
    const renamed = saveManager.renameSave(id, 'Mine');
    setTimeout(release, 10);
    await Promise.all([saved, renamed]);

    const data = await Story.exportSave('a');
    expect(data!.save.meta.title).toBe('Mine');
    expect(decodeSavePayload(data!.save.payload).passage).toBe('Room');
  });

  it('clearGameData restarts at once: a save issued after it belongs to the new game', async () => {
    const old = useStoryStore.getState().playthroughId;
    const cleared = Story.storage.clearGameData();
    const current = useStoryStore.getState().playthroughId;
    expect(current).not.toBe(old);
    const saved = Story.save('a');
    await Promise.all([cleared, saved]);

    expect(Story.hasSave('a')).toBe(true);
    const groups = await saveManager.getSavesGrouped(ifid);
    expect(
      groups.map((g) => [
        g.playthrough.id,
        g.playthrough.label,
        g.saves.length,
      ]),
    ).toEqual([[current, 'Playthrough 1', 1]]);
  });

  it('clearGameData deletes a save issued right before it', async () => {
    const saved = Story.save('a');
    const cleared = Story.storage.clearGameData();
    await Promise.all([saved, cleared]);

    expect(Story.hasSave('a')).toBe(false);
    expect(await Story.listSaves()).toEqual([]);
  });

  it.each(['clearGameData', 'clearAllData'] as const)(
    '%s clears the outgoing restart hook save before a new-game save',
    async (clear) => {
      Story.goto('Room');
      let checkpoint: Promise<void> | undefined;
      Story.on('beforerestart', () => {
        checkpoint = Story.save('resume');
      });
      const cleared = Story.storage[clear]();
      expect(Story.passage).toBe('Start');
      const saved = Story.save('new');
      await Promise.all([cleared, checkpoint, saved]);

      expect(Story.hasSave('resume')).toBe(false);
      expect(await Story.listSaves()).toMatchObject([
        { slot: 'new', passage: 'Start' },
      ]);
    },
  );

  it('deleting the playthrough a booting game looks up replaces it', async () => {
    await Story.save('a');
    const old = useStoryStore.getState().playthroughId;

    // A page refresh: the store has no playthrough until init looks it up
    boot();
    expect(useStoryStore.getState().playthroughId).toBe('');
    const deleted = Story.storage.deletePlaythrough(old);
    const saved = Story.save('b');
    await Promise.all([deleted, saved]);

    const current = useStoryStore.getState().playthroughId;
    expect(current).not.toBe(old);
    const groups = await saveManager.getSavesGrouped(ifid);
    expect(
      groups.map((g) => [
        g.playthrough.id,
        g.playthrough.label,
        g.saves.map((s) => s.meta.custom.slot),
      ]),
    ).toEqual([[current, 'Playthrough 2', ['b']]]);
  });
});
