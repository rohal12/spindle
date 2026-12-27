import { editStored } from '../support/encoded-payload';
import {
  IncompatibleSaveError,
  SAVE_FORMAT_VERSION,
} from '../../src/saves/format';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  initSaveSystem,
  startNewPlaythrough,
  adoptPlaythrough,
  getCurrentPlaythroughId,
  createSave,
  overwriteSave,
  loadSave,
  deleteSaveById,
  renameSave,
  getSavesGrouped,
  quickSave,
  hasQuickSave,
  loadQuickSave,
  populateKnownSaves,
  getSlotSaveInfo,
  listSlotSaves,
  deleteSlotSave,
  exportSave,
  importSave,
  exportSlotSave,
  importSlotSave,
  setTitleGenerator,
  setSaveTitlePassage,
  getStorageInfo,
  clearGameData,
  deletePlaythroughData,
  decodeSavePayload,
} from '../../src/saves/save-manager';
import type { SavePayload, SaveExport } from '../../src/saves/types';
import { getBackend } from '../../src/saves/storage';

// In Node there's no IndexedDB, so idb.ts uses in-memory fallback.
// We need to reset the fallback between tests by re-importing.
// Since the fallback store is module-scoped, we'll just work with it.

const IFID = 'test-ifid-save';

/**
 * A payload whose one history moment is at `passage` with `variables` (a
 * load checks that the current moment is the payload's passage).
 */
function makePayload(overrides: Partial<SavePayload> = {}): SavePayload {
  const passage = overrides.passage ?? 'Start';
  const variables = overrides.variables ?? { hp: 100 };
  return {
    passage,
    variables,
    history: [{ passage, variables, timestamp: Date.now() }],
    historyIndex: 0,
    visitCounts: { [passage]: 1 },
    renderCounts: { [passage]: 1 },
    ...overrides,
  };
}

describe('save-manager', () => {
  let playthroughId: string;

  beforeEach(async () => {
    await initSaveSystem();
    playthroughId = await startNewPlaythrough(IFID);
  });

  describe('initSaveSystem', () => {
    it('can be called multiple times safely', async () => {
      await initSaveSystem();
      await initSaveSystem();
    });
  });

  describe('playthroughs', () => {
    it('creates a new playthrough and returns its id', () => {
      expect(typeof playthroughId).toBe('string');
      expect(playthroughId.length).toBeGreaterThan(0);
    });

    it('getCurrentPlaythroughId returns the latest id', async () => {
      const id = await getCurrentPlaythroughId(IFID);
      expect(id).toBe(playthroughId);
    });

    it('assigns incrementing labels', async () => {
      const id2 = await startNewPlaythrough(IFID);
      expect(id2).not.toBe(playthroughId);
    });

    // Found by the save model property test (test/property/saves-model)
    it('never reuses the number of a deleted playthrough', async () => {
      const ifid = 'pt-numbers-' + Date.now();
      const labels = async () =>
        (await getSavesGrouped(ifid)).map((g) => g.playthrough.label).sort();

      const pt1 = await startNewPlaythrough(ifid);
      await startNewPlaythrough(ifid);
      await deletePlaythroughData(ifid, pt1);
      await startNewPlaythrough(ifid);

      expect(await labels()).toEqual(['Playthrough 2', 'Playthrough 3']);
    });

    it('gives imported playthroughs no number', async () => {
      const ifid = 'pt-imported-' + Date.now();
      await startNewPlaythrough(ifid);
      // A playthrough not started here (a save of it is stored in it)
      await adoptPlaythrough(ifid, 'foreign-pt');
      const foreign = await createSave(ifid, 'foreign-pt', makePayload());
      const data = await exportSave(foreign.meta.id);
      await deletePlaythroughData(ifid, 'foreign-pt');
      await importSave(data!, ifid);
      await startNewPlaythrough(ifid);

      expect(
        (await getSavesGrouped(ifid)).map((g) => g.playthrough.label).sort(),
      ).toEqual(['Imported', 'Playthrough 1', 'Playthrough 2']);
    });
  });

  describe('createSave / loadSave', () => {
    it('creates a save and loads it back', async () => {
      const payload = makePayload();
      const record = await createSave(IFID, playthroughId, payload);

      expect(record.meta.ifid).toBe(IFID);
      expect(record.meta.playthroughId).toBe(playthroughId);
      expect(record.meta.passage).toBe('Start');
      expect(typeof record.meta.id).toBe('string');
      expect(typeof record.meta.title).toBe('string');

      const loaded = await loadSave(record.meta.id);
      expect(loaded).toBeDefined();
      expect(loaded!.passage).toBe('Start');
      expect(loaded!.variables.hp).toBe(100);
      expect(loaded!.historyIndex).toBe(0);
    });

    it('creates save with custom metadata', async () => {
      const payload = makePayload();
      const record = await createSave(IFID, playthroughId, payload, {
        chapter: 3,
      });
      expect(record.meta.custom.chapter).toBe(3);
    });

    it('loadSave returns undefined for nonexistent id', async () => {
      const loaded = await loadSave('nonexistent-id');
      expect(loaded).toBeUndefined();
    });
  });

  describe('overwriteSave', () => {
    it('overwrites an existing save', async () => {
      const payload1 = makePayload({ passage: 'Start' });
      const record = await createSave(IFID, playthroughId, payload1);

      const payload2 = makePayload({ passage: 'Room', variables: { hp: 50 } });
      const updated = await overwriteSave(record.meta.id, payload2);

      expect(updated).toBeDefined();
      expect(updated!.meta.passage).toBe('Room');
      expect(updated!.meta.id).toBe(record.meta.id);

      const loaded = await loadSave(record.meta.id);
      expect(loaded!.passage).toBe('Room');
      expect(loaded!.variables.hp).toBe(50);
    });

    it('returns undefined for nonexistent save', async () => {
      const result = await overwriteSave('nonexistent', makePayload());
      expect(result).toBeUndefined();
    });

    it('moves the save to the given playthrough', async () => {
      const ifid = 'overwrite-pt-' + Date.now();
      const oldPt = await startNewPlaythrough(ifid);
      const record = await createSave(ifid, oldPt, makePayload());
      const newPt = await startNewPlaythrough(ifid);

      const updated = await overwriteSave(
        record.meta.id,
        makePayload({ passage: 'Room' }),
        undefined,
        newPt,
      );

      expect(updated!.meta.playthroughId).toBe(newPt);
      const stored = await (await getBackend()).getSave(record.meta.id);
      expect(stored!.meta.playthroughId).toBe(newPt);
    });

    it('keeps the playthrough when none is given', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      await startNewPlaythrough(IFID);

      const updated = await overwriteSave(record.meta.id, makePayload());

      expect(updated!.meta.playthroughId).toBe(playthroughId);
    });
  });

  describe('deleteSaveById', () => {
    it('deletes an existing save', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      await deleteSaveById(record.meta.id);
      const loaded = await loadSave(record.meta.id);
      expect(loaded).toBeUndefined();
    });

    it('clears only the slot that holds the deleted save', async () => {
      const freshIfid = 'delete-by-id-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      const auto = await quickSave(freshIfid, ptId, makePayload());
      const held = await quickSave(freshIfid, ptId, makePayload(), 'held');
      await quickSave(freshIfid, ptId, makePayload(), 'other');
      const loose = await createSave(freshIfid, ptId, makePayload());

      await deleteSaveById(loose.meta.id);
      expect(await populateKnownSaves(freshIfid)).toEqual({
        '': true,
        held: true,
        other: true,
      });

      await deleteSaveById(held.meta.id);
      expect(await hasQuickSave(freshIfid, 'held')).toBe(false);
      expect((await listSlotSaves(freshIfid)).map((s) => s.slot)).toEqual([
        '',
        'other',
      ]);

      await deleteSaveById(auto.meta.id);
      expect(await getSlotSaveInfo(freshIfid)).toBeNull();
      expect(await populateKnownSaves(freshIfid)).toEqual({ other: true });

      // The slot pointers and the index entry are gone, not just dangling
      const backend = await getBackend();
      expect(await backend.getMeta(`autosave.${freshIfid}`)).toBeUndefined();
      expect(await backend.getMeta(`slot.held.${freshIfid}`)).toBeUndefined();
      expect(await backend.getMeta(`slotIndex.${freshIfid}`)).toEqual([
        'other',
      ]);
    });
  });

  describe('renameSave', () => {
    it('renames an existing save', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      await renameSave(record.meta.id, 'My Custom Name');

      const loaded = await loadSave(record.meta.id);
      expect(loaded).toBeDefined();

      // Verify via getSavesGrouped that the rename took effect
      const groups = await getSavesGrouped(IFID);
      const allSaves = groups.flatMap((g) => g.saves);
      const renamed = allSaves.find((s) => s.meta.id === record.meta.id);
      expect(renamed?.meta.title).toBe('My Custom Name');
    });

    it('does nothing for nonexistent save', async () => {
      await renameSave('nonexistent', 'Whatever');
      // Should not throw
    });
  });

  describe('getSavesGrouped', () => {
    it('returns empty groups for no saves', async () => {
      const freshIfid = 'fresh-ifid-' + Date.now();
      await startNewPlaythrough(freshIfid);
      const groups = await getSavesGrouped(freshIfid);
      // There should be at least one group (the playthrough) even with no saves
      expect(groups.length).toBeGreaterThanOrEqual(1);
      expect(groups[0]!.saves).toHaveLength(0);
    });

    it('groups saves by playthrough', async () => {
      await createSave(IFID, playthroughId, makePayload());
      await createSave(IFID, playthroughId, makePayload({ passage: 'Room' }));

      const groups = await getSavesGrouped(IFID);
      const myGroup = groups.find((g) => g.playthrough.id === playthroughId);
      expect(myGroup).toBeDefined();
      expect(myGroup!.saves.length).toBeGreaterThanOrEqual(2);
    });

    it('sorts saves newest-first within group', async () => {
      await createSave(IFID, playthroughId, makePayload({ passage: 'First' }));
      // Small delay to ensure different timestamps
      await new Promise((r) => setTimeout(r, 10));
      await createSave(IFID, playthroughId, makePayload({ passage: 'Second' }));

      const groups = await getSavesGrouped(IFID);
      const myGroup = groups.find((g) => g.playthrough.id === playthroughId);
      expect(myGroup).toBeDefined();
      const saves = myGroup!.saves;
      if (saves.length >= 2) {
        const t0 = new Date(saves[0]!.meta.updatedAt).getTime();
        const t1 = new Date(saves[1]!.meta.updatedAt).getTime();
        expect(t0).toBeGreaterThanOrEqual(t1);
      }
    });
  });

  describe('quickSave / hasQuickSave / loadQuickSave', () => {
    it('hasQuickSave returns false initially', async () => {
      const freshIfid = 'quick-' + Date.now();
      expect(await hasQuickSave(freshIfid)).toBe(false);
    });

    it('quickSave creates a save', async () => {
      const freshIfid = 'quicksave-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      const payload = makePayload();
      const record = await quickSave(freshIfid, ptId, payload);
      expect(record.meta.ifid).toBe(freshIfid);
    });

    it('hasQuickSave returns true after quickSave', async () => {
      const freshIfid = 'quickhas-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload());
      expect(await hasQuickSave(freshIfid)).toBe(true);
    });

    it('loadQuickSave returns the payload', async () => {
      const freshIfid = 'quickload-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload({ passage: 'Room' }));
      const loaded = await loadQuickSave(freshIfid);
      expect(loaded).toBeDefined();
      expect(loaded!.passage).toBe('Room');
    });

    it('loadQuickSave returns undefined when no save', async () => {
      const loaded = await loadQuickSave('no-save-ifid-' + Date.now());
      expect(loaded).toBeUndefined();
    });

    it('quickSave overwrites existing quicksave', async () => {
      const freshIfid = 'quickoverwrite-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload({ passage: 'Start' }));
      await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'Room', variables: { hp: 50 } }),
      );
      const loaded = await loadQuickSave(freshIfid);
      expect(loaded!.passage).toBe('Room');
      expect(loaded!.variables.hp).toBe(50);
    });
  });

  describe('exportSave / importSave', () => {
    it('exports a save as SaveExport', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      expect(exported).toBeDefined();
      expect(exported!.formatVersion).toBe(SAVE_FORMAT_VERSION);
      expect(exported!.ifid).toBe(IFID);
      expect(exported!.save.meta.id).toBe(record.meta.id);
    });

    it('export contains exportedAt timestamp', async () => {
      const before = new Date().toISOString();
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      const after = new Date().toISOString();
      expect(exported!.exportedAt).toBeDefined();
      expect(exported!.exportedAt >= before).toBe(true);
      expect(exported!.exportedAt <= after).toBe(true);
    });

    it('export contains full save record with meta and payload', async () => {
      const payload = makePayload({
        passage: 'Room',
        variables: { hp: 42, name: 'Hero' },
      });
      const record = await createSave(IFID, playthroughId, payload);
      const exported = await exportSave(record.meta.id);
      expect(exported!.save.meta.passage).toBe('Room');
      expect(exported!.save.payload.formatVersion).toBe(SAVE_FORMAT_VERSION);
      const stored = decodeSavePayload(exported!.save.payload);
      expect(stored.passage).toBe('Room');
      expect(stored.historyIndex).toBe(0);
      expect(stored.history).toHaveLength(1);
      expect(stored.variables).toEqual({ hp: 42, name: 'Hero' });
    });

    it('exportSave returns undefined for nonexistent id', async () => {
      const result = await exportSave('nonexistent');
      expect(result).toBeUndefined();
    });

    it('export is valid JSON (round-trips through stringify/parse)', async () => {
      const payload = makePayload({
        passage: 'Room',
        variables: { hp: 100, items: ['sword', 'shield'], nested: { a: 1 } },
      });
      const record = await createSave(IFID, playthroughId, payload);
      const exported = await exportSave(record.meta.id);

      const json = JSON.stringify(exported, null, 2);
      const parsed = JSON.parse(json);
      expect(parsed.formatVersion).toBe(SAVE_FORMAT_VERSION);
      expect(parsed.ifid).toBe(IFID);
      expect(parsed.save.meta.id).toBe(record.meta.id);
      expect(decodeSavePayload(parsed.save.payload)).toEqual(payload);
    });

    it('imports a save and assigns a new unique ID', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);

      const imported = await importSave(exported!, IFID);
      expect(imported.meta.id).not.toBe(record.meta.id);
      expect(typeof imported.meta.id).toBe('string');
      expect(imported.meta.id.length).toBeGreaterThan(0);
      expect(imported.meta.ifid).toBe(IFID);
    });

    it('files an imported save under the story it is imported into', async () => {
      // The validator accepts any meta.ifid; the save was indexed under it
      // and so missing from the story's saves (found by property tests)
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      exported!.save.meta.ifid = 'another-story';
      const imported = await importSave(exported!, IFID);
      expect(imported.meta.ifid).toBe(IFID);
      const saves = await (await getBackend()).getSavesByIfid(IFID);
      expect(saves.map((s) => s.meta.id)).toContain(imported.meta.id);
    });

    it('imported save updates updatedAt timestamp', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      const originalUpdatedAt = exported!.save.meta.updatedAt;

      await new Promise((r) => setTimeout(r, 10));
      const imported = await importSave(exported!, IFID);
      expect(imported.meta.updatedAt).not.toBe(originalUpdatedAt);
    });

    it('imported save preserves original payload data', async () => {
      const payload = makePayload({
        passage: 'Room',
        variables: { gold: 999, name: 'Hero' },
        history: [
          { passage: 'Room', variables: { gold: 999 }, timestamp: Date.now() },
        ],
      });
      const record = await createSave(IFID, playthroughId, payload);
      const exported = await exportSave(record.meta.id);

      const imported = await importSave(exported!, IFID);
      const loaded = await loadSave(imported.meta.id);
      expect(loaded).toBeDefined();
      expect(loaded!.passage).toBe('Room');
      expect(loaded!.variables.gold).toBe(999);
      expect(loaded!.variables.name).toBe('Hero');
    });

    it('imported save preserves history', async () => {
      const payload = makePayload({
        passage: 'End',
        history: [
          { passage: 'Start', variables: { hp: 100 }, timestamp: 1000 },
          { passage: 'Room', variables: { hp: 80 }, timestamp: 2000 },
          { passage: 'End', variables: { hp: 60 }, timestamp: 3000 },
        ],
        historyIndex: 2,
      });
      const record = await createSave(IFID, playthroughId, payload);
      const exported = await exportSave(record.meta.id);
      const imported = await importSave(exported!, IFID);
      const loaded = await loadSave(imported.meta.id);
      expect(loaded!.history).toHaveLength(3);
      expect(loaded!.historyIndex).toBe(2);
      expect(loaded!.history[0]!.passage).toBe('Start');
      expect(loaded!.history[2]!.passage).toBe('End');
    });

    it('imported save preserves visitCounts and renderCounts', async () => {
      const payload = makePayload({
        visitCounts: { Start: 3, Room: 2, End: 1 },
        renderCounts: { Start: 5, Room: 3, End: 1 },
      });
      const record = await createSave(IFID, playthroughId, payload);
      const exported = await exportSave(record.meta.id);

      // JSON round-trip to simulate file export/import
      const json = JSON.stringify(exported);
      const parsed = JSON.parse(json);
      const imported = await importSave(parsed, IFID);
      const loaded = await loadSave(imported.meta.id);
      expect(loaded!.visitCounts).toEqual({ Start: 3, Room: 2, End: 1 });
      expect(loaded!.renderCounts).toEqual({ Start: 5, Room: 3, End: 1 });
    });

    it('full export-JSON-import round-trip preserves all data', async () => {
      const payload = makePayload({
        passage: 'Boss Room',
        variables: { hp: 42, items: ['potion', 'key'], flags: { seen: true } },
        history: [
          { passage: 'Start', variables: { hp: 100 }, timestamp: 1 },
          { passage: 'Boss Room', variables: { hp: 42 }, timestamp: 2 },
        ],
        historyIndex: 1,
        visitCounts: { Start: 1, 'Boss Room': 1 },
        renderCounts: { Start: 2, 'Boss Room': 1 },
      });
      const record = await createSave(IFID, playthroughId, payload, {
        chapter: 5,
        difficulty: 'hard',
      });
      const exported = await exportSave(record.meta.id);

      // Simulate writing to file and reading back
      const fileContent = JSON.stringify(exported);
      const fromFile = JSON.parse(fileContent);

      const imported = await importSave(fromFile, IFID);
      expect(imported.meta.ifid).toBe(IFID);
      expect(imported.meta.id).not.toBe(record.meta.id);

      const loaded = await loadSave(imported.meta.id);
      expect(loaded!.passage).toBe('Boss Room');
      expect(loaded!.variables.hp).toBe(42);
      expect(loaded!.variables.items).toEqual(['potion', 'key']);
      expect(loaded!.variables.flags).toEqual({ seen: true });
      expect(loaded!.history).toHaveLength(2);
      expect(loaded!.historyIndex).toBe(1);
    });

    it('import throws on another format version', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = (await exportSave(record.meta.id))!;
      await expect(
        importSave({ ...exported, formatVersion: 99 }, IFID),
      ).rejects.toThrow(IncompatibleSaveError);
      const old = { ...exported, formatVersion: undefined, version: 1 };
      await expect(importSave(old, IFID)).rejects.toThrow(
        IncompatibleSaveError,
      );
      await expect(
        importSave({ ifid: IFID, save: { meta: {}, payload: {} } }, IFID),
      ).rejects.toThrow('Invalid save file format');
    });

    it('import throws on wrong IFID', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      await expect(importSave(exported!, 'wrong-ifid')).rejects.toThrow(
        'different story',
      );
    });

    it('import throws descriptive error with expected vs got IFID', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);
      try {
        await importSave(exported!, 'my-other-story');
        expect.unreachable('should have thrown');
      } catch (err) {
        expect((err as Error).message).toContain('my-other-story');
        expect((err as Error).message).toContain(IFID);
      }
    });

    it('import creates playthrough if missing', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);

      const freshIfid = 'import-pt-' + Date.now();
      const modified = {
        ...exported!,
        ifid: freshIfid,
        save: {
          ...exported!.save,
          meta: { ...exported!.save.meta, ifid: freshIfid },
        },
      };
      const imported = await importSave(modified as any, freshIfid);
      expect(imported.meta.ifid).toBe(freshIfid);

      // Verify the playthrough was created
      const groups = await getSavesGrouped(freshIfid);
      expect(groups.length).toBeGreaterThanOrEqual(1);
      const importedGroup = groups.find((g) =>
        g.saves.some((s) => s.meta.id === imported.meta.id),
      );
      expect(importedGroup).toBeDefined();
      expect(importedGroup!.playthrough.label).toBe('Imported');
    });

    it('import reuses existing playthrough if it matches', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);

      // Import back into the same IFID — the playthrough already exists
      const imported = await importSave(exported!, IFID);
      const groups = await getSavesGrouped(IFID);
      const ptGroup = groups.find((g) =>
        g.saves.some((s) => s.meta.id === imported.meta.id),
      );
      expect(ptGroup).toBeDefined();
      // Should reuse the existing playthrough, not create "Imported"
      expect(ptGroup!.playthrough.label).not.toBe('Imported');
    });

    it('multiple imports create distinct saves', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      const exported = await exportSave(record.meta.id);

      const imported1 = await importSave(exported!, IFID);
      const imported2 = await importSave(exported!, IFID);
      expect(imported1.meta.id).not.toBe(imported2.meta.id);

      // Both should be loadable
      const loaded1 = await loadSave(imported1.meta.id);
      const loaded2 = await loadSave(imported2.meta.id);
      expect(loaded1).toBeDefined();
      expect(loaded2).toBeDefined();
    });
  });

  describe('exportSlotSave / importSlotSave', () => {
    it('exportSlotSave returns undefined for an empty slot', async () => {
      expect(await exportSlotSave(IFID, 'empty-slot')).toBeUndefined();
    });

    it('exportSlotSave exports the save held in the slot', async () => {
      const record = await quickSave(IFID, playthroughId, makePayload(), 'a');
      const exported = await exportSlotSave(IFID, 'a');
      expect(exported!.save.meta.id).toBe(record.meta.id);
    });

    it('importSlotSave keeps custom metadata but rewrites the slot keys', async () => {
      await quickSave(IFID, playthroughId, makePayload(), 'from', { day: 4 });
      const exported = await exportSlotSave(IFID, 'from');

      const info = await importSlotSave(exported!, IFID, 'to');
      expect(info.slot).toBe('to');
      expect(info.custom).toEqual({ day: 4, isAutosave: false, slot: 'to' });
      expect(await listSlotSaves(IFID)).toEqual(
        expect.arrayContaining([expect.objectContaining({ slot: 'to' })]),
      );
    });

    it('importSlotSave deletes the save it replaces', async () => {
      const old = await quickSave(IFID, playthroughId, makePayload(), 'dst');
      await quickSave(IFID, playthroughId, makePayload(), 'src');
      const exported = await exportSlotSave(IFID, 'src');

      await importSlotSave(exported!, IFID, 'dst');
      expect(await loadSave(old.meta.id)).toBeUndefined();
      expect(await hasQuickSave(IFID, 'dst')).toBe(true);
    });

    it('importSlotSave validates the IFID before touching the slot', async () => {
      await quickSave(IFID, playthroughId, makePayload(), 'keep');
      const before = await getSlotSaveInfo(IFID, 'keep');
      const exported = await exportSlotSave(IFID, 'keep');
      const foreign = { ...exported!, ifid: 'some-other-story' };

      await expect(importSlotSave(foreign, IFID, 'keep')).rejects.toThrow(
        /different story/,
      );
      expect(await getSlotSaveInfo(IFID, 'keep')).toEqual(before);
    });

    it('importSlotSave validates the history before touching the slot', async () => {
      await quickSave(IFID, playthroughId, makePayload(), 'keep-history');
      const before = await getSlotSaveInfo(IFID, 'keep-history');
      const exported = (await exportSlotSave(IFID, 'keep-history'))!;
      const malformed = structuredClone(exported);
      malformed.save.payload = editStored(
        malformed.save.payload,
        (p) => (p.history = [null]),
      );

      await expect(
        importSlotSave(malformed, IFID, 'keep-history'),
      ).rejects.toThrow('Invalid save file format');
      expect(await getSlotSaveInfo(IFID, 'keep-history')).toEqual(before);
      expect(await loadQuickSave(IFID, 'keep-history')).toBeDefined();
    });
  });

  describe('named slot saves', () => {
    it('quickSave with slot saves to a named slot', async () => {
      const freshIfid = 'slot-test-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      const record = await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'Room' }),
        'my-slot',
      );
      expect(record.meta.ifid).toBe(freshIfid);

      const loaded = await loadQuickSave(freshIfid, 'my-slot');
      expect(loaded).toBeDefined();
      expect(loaded!.passage).toBe('Room');
    });

    it('hasQuickSave with slot checks the named slot', async () => {
      const freshIfid = 'slot-has-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      expect(await hasQuickSave(freshIfid, 'my-slot')).toBe(false);
      await quickSave(freshIfid, ptId, makePayload(), 'my-slot');
      expect(await hasQuickSave(freshIfid, 'my-slot')).toBe(true);
      expect(await hasQuickSave(freshIfid, 'other-slot')).toBe(false);
      expect(await hasQuickSave(freshIfid)).toBe(false);
    });

    it('named slot and default slot are independent', async () => {
      const freshIfid = 'slot-independent-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await quickSave(freshIfid, ptId, makePayload({ passage: 'Start' }));
      await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'Room' }),
        'slot-1',
      );

      const defaultSave = await loadQuickSave(freshIfid);
      const slotSave = await loadQuickSave(freshIfid, 'slot-1');

      expect(defaultSave!.passage).toBe('Start');
      expect(slotSave!.passage).toBe('Room');
    });

    it('multiple named slots are independent', async () => {
      const freshIfid = 'slot-multi-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await quickSave(freshIfid, ptId, makePayload({ passage: 'A' }), 'slot-1');
      await quickSave(freshIfid, ptId, makePayload({ passage: 'B' }), 'slot-2');

      expect((await loadQuickSave(freshIfid, 'slot-1'))!.passage).toBe('A');
      expect((await loadQuickSave(freshIfid, 'slot-2'))!.passage).toBe('B');
    });

    it('quickSave with slot overwrites same slot', async () => {
      const freshIfid = 'slot-overwrite-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'Old' }),
        'my-slot',
      );
      await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'New' }),
        'my-slot',
      );

      const loaded = await loadQuickSave(freshIfid, 'my-slot');
      expect(loaded!.passage).toBe('New');
    });
  });

  describe('slot overwrites follow the current playthrough', () => {
    it.each([
      ['the default slot', undefined],
      ['a named slot', 'my-slot'],
    ])(
      'overwriting %s stores the save under the new playthrough',
      async (_, slot) => {
        const ifid = `slot-pt-${slot ?? 'default'}-${Date.now()}`;
        const oldPt = await startNewPlaythrough(ifid);
        const first = await quickSave(
          ifid,
          oldPt,
          makePayload({ passage: 'Old' }),
          slot,
        );

        // A restart starts a new playthrough; the next save to the slot
        // belongs to it
        const newPt = await startNewPlaythrough(ifid);
        const second = await quickSave(
          ifid,
          newPt,
          makePayload({ passage: 'New' }),
          slot,
        );
        expect(second.meta.id).toBe(first.meta.id);
        expect(second.meta.playthroughId).toBe(newPt);

        const groups = await getSavesGrouped(ifid);
        const byPt = (id: string) =>
          groups
            .find((g) => g.playthrough.id === id)!
            .saves.map((s) => s.meta.id);
        expect(byPt(newPt)).toEqual([first.meta.id]);
        expect(byPt(oldPt)).toEqual([]);

        // Deleting the old playthrough leaves the new game's save alone
        await deletePlaythroughData(ifid, oldPt);
        expect(await hasQuickSave(ifid, slot)).toBe(true);
        expect((await loadQuickSave(ifid, slot))!.passage).toBe('New');
        expect(await populateKnownSaves(ifid)).toEqual({ [slot ?? '']: true });
      },
    );
  });

  describe('failed slot writes (#887)', () => {
    it.each(['slot.new.', 'slotIndex.'])(
      'rolls back a new named save when writing %s fails',
      async (keyPrefix) => {
        const ifid = 'slot-failure-' + keyPrefix;
        const ptId = await startNewPlaythrough(ifid);
        const backend = await getBackend();
        const setMeta = backend.setMeta;
        const fault = vi
          .spyOn(backend, 'setMeta')
          .mockImplementation((key, value) =>
            key === keyPrefix + ifid
              ? Promise.reject(new Error('write failed'))
              : setMeta(key, value),
          );

        try {
          await expect(
            quickSave(ifid, ptId, makePayload(), 'new'),
          ).rejects.toThrow('write failed');
          expect(await backend.getMeta(`slot.new.${ifid}`)).toBeUndefined();
          expect(await backend.getMeta(`slotIndex.${ifid}`)).toBeUndefined();
          expect(await getSlotSaveInfo(ifid, 'new')).toBeNull();
          expect(await listSlotSaves(ifid)).toEqual([]);
          expect(await backend.getSavesByIfid(ifid)).toEqual([]);
        } finally {
          fault.mockRestore();
        }
        await quickSave(ifid, ptId, makePayload(), 'new');
        expect(await listSlotSaves(ifid)).toHaveLength(1);
      },
    );

    it('restores the previous save and slot when replacing it fails', async () => {
      const ifid = 'replace-slot-failure';
      const ptId = await startNewPlaythrough(ifid);
      const previous = await quickSave(ifid, ptId, makePayload(), 'target');
      await quickSave(ifid, ptId, makePayload({ passage: 'Other' }), 'source');
      const exported = await exportSlotSave(ifid, 'source');
      const backend = await getBackend();
      const deleteSave = backend.deleteSave;
      const fault = vi
        .spyOn(backend, 'deleteSave')
        .mockImplementation((id) =>
          id === previous.meta.id
            ? Promise.reject(new Error('delete failed'))
            : deleteSave(id),
        );
      try {
        await expect(importSlotSave(exported, ifid, 'target')).rejects.toThrow(
          'delete failed',
        );
        expect((await loadQuickSave(ifid, 'target'))?.passage).toBe('Start');
        expect(await listSlotSaves(ifid)).toHaveLength(2);
        expect(await backend.getSavesByIfid(ifid)).toHaveLength(2);
      } finally {
        fault.mockRestore();
      }
    });
  });

  describe('concurrent writes to one slot', () => {
    async function storedSaves(ifid: string) {
      return (await getSavesGrouped(ifid)).flatMap((g) => g.saves);
    }

    it('concurrent saves to an empty slot keep a single record', async () => {
      const freshIfid = 'slot-race-save-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await Promise.all([
        quickSave(freshIfid, ptId, makePayload({ passage: 'A' }), 'same'),
        quickSave(freshIfid, ptId, makePayload({ passage: 'B' }), 'same'),
      ]);

      expect(await listSlotSaves(freshIfid)).toHaveLength(1);
      expect(await storedSaves(freshIfid)).toHaveLength(1);
      // Writes apply in call order: the last one wins
      expect((await loadQuickSave(freshIfid, 'same'))!.passage).toBe('B');
    });

    it('concurrent saves to the empty default slot keep a single record', async () => {
      const freshIfid = 'slot-race-default-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await Promise.all([
        quickSave(freshIfid, ptId, makePayload()),
        quickSave(freshIfid, ptId, makePayload()),
      ]);

      expect(await storedSaves(freshIfid)).toHaveLength(1);
    });

    it('concurrent imports into one slot keep a single record', async () => {
      const freshIfid = 'slot-race-import-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'src');
      const exported = (await exportSlotSave(freshIfid, 'src'))!;

      await Promise.all([
        importSlotSave(exported, freshIfid, 'dst'),
        importSlotSave(exported, freshIfid, 'dst'),
      ]);

      expect(await storedSaves(freshIfid)).toHaveLength(2);
    });

    it('a delete issued after a save removes the record the save created', async () => {
      const freshIfid = 'slot-race-delete-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);

      await Promise.all([
        quickSave(freshIfid, ptId, makePayload(), 'gone'),
        deleteSlotSave(freshIfid, 'gone'),
      ]);

      expect(await hasQuickSave(freshIfid, 'gone')).toBe(false);
      expect(await storedSaves(freshIfid)).toHaveLength(0);
      expect(await listSlotSaves(freshIfid)).toEqual([]);
    });

    it('a failed write does not block later writes to the slot', async () => {
      const freshIfid = 'slot-race-fail-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      const bad = {
        version: 1,
        ifid: 'other-story',
        exportedAt: '',
        save: {},
      } as unknown as SaveExport;

      const results = await Promise.allSettled([
        importSlotSave(bad, freshIfid, 'slot'),
        quickSave(freshIfid, ptId, makePayload({ passage: 'After' }), 'slot'),
      ]);

      expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
      expect((await loadQuickSave(freshIfid, 'slot'))!.passage).toBe('After');
    });
  });

  describe('populateKnownSaves', () => {
    it('returns empty when no saves exist', async () => {
      const freshIfid = 'populate-empty-' + Date.now();
      const saves = await populateKnownSaves(freshIfid);
      expect(Object.keys(saves)).toHaveLength(0);
    });

    it('detects default autosave', async () => {
      const freshIfid = 'populate-default-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload());

      const saves = await populateKnownSaves(freshIfid);
      expect(saves['']).toBe(true);
    });

    it('detects named slot saves', async () => {
      const freshIfid = 'populate-slots-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'slot-a');
      await quickSave(freshIfid, ptId, makePayload(), 'slot-b');

      const saves = await populateKnownSaves(freshIfid);
      expect(saves['slot-a']).toBe(true);
      expect(saves['slot-b']).toBe(true);
      expect('' in saves).toBe(false);
    });

    it('detects both default and named saves', async () => {
      const freshIfid = 'populate-both-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload());
      await quickSave(freshIfid, ptId, makePayload(), 'my-slot');

      const saves = await populateKnownSaves(freshIfid);
      expect(saves['']).toBe(true);
      expect(saves['my-slot']).toBe(true);
    });
  });

  describe('getSlotSaveInfo', () => {
    it('returns null when no save exists', async () => {
      const freshIfid = 'info-none-' + Date.now();
      const info = await getSlotSaveInfo(freshIfid, 'missing');
      expect(info).toBeNull();
    });

    it('returns metadata for default autosave', async () => {
      const freshIfid = 'info-default-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload({ passage: 'Room' }));

      const info = await getSlotSaveInfo(freshIfid);
      expect(info).not.toBeNull();
      expect(info!.slot).toBe('');
      expect(info!.passage).toBe('Room');
      expect(info!.title).toContain('Room');
      expect(info!.createdAt).toBeTruthy();
      expect(info!.updatedAt).toBeTruthy();
    });

    it('returns metadata for named slot', async () => {
      const freshIfid = 'info-slot-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(
        freshIfid,
        ptId,
        makePayload({ passage: 'Hall' }),
        'my-slot',
      );

      const info = await getSlotSaveInfo(freshIfid, 'my-slot');
      expect(info).not.toBeNull();
      expect(info!.slot).toBe('my-slot');
      expect(info!.passage).toBe('Hall');
    });

    it('returns custom metadata', async () => {
      const freshIfid = 'info-custom-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'slot-1', {
        day: 3,
        phase: 'morning',
      });

      const info = await getSlotSaveInfo(freshIfid, 'slot-1');
      expect(info!.custom.day).toBe(3);
      expect(info!.custom.phase).toBe('morning');
    });
  });

  describe('listSlotSaves', () => {
    it('returns empty array when no saves exist', async () => {
      const freshIfid = 'list-empty-' + Date.now();
      const saves = await listSlotSaves(freshIfid);
      expect(saves).toHaveLength(0);
    });

    it('lists default and named saves', async () => {
      const freshIfid = 'list-all-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload({ passage: 'Start' }));
      await quickSave(freshIfid, ptId, makePayload({ passage: 'A' }), 'slot-a');
      await quickSave(freshIfid, ptId, makePayload({ passage: 'B' }), 'slot-b');

      const saves = await listSlotSaves(freshIfid);
      expect(saves).toHaveLength(3);

      const slots = saves.map((s) => s.slot).sort();
      expect(slots).toEqual(['', 'slot-a', 'slot-b']);
    });
  });

  describe('deleteSlotSave', () => {
    it('deletes a named slot save', async () => {
      const freshIfid = 'delete-slot-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'to-delete');

      expect(await hasQuickSave(freshIfid, 'to-delete')).toBe(true);
      await deleteSlotSave(freshIfid, 'to-delete');
      expect(await hasQuickSave(freshIfid, 'to-delete')).toBe(false);
    });

    it('deletes default autosave', async () => {
      const freshIfid = 'delete-default-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload());

      expect(await hasQuickSave(freshIfid)).toBe(true);
      await deleteSlotSave(freshIfid);
      expect(await hasQuickSave(freshIfid)).toBe(false);
    });

    it('removes slot from populateKnownSaves after deletion', async () => {
      const freshIfid = 'delete-populate-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'temp-slot');

      let known = await populateKnownSaves(freshIfid);
      expect(known['temp-slot']).toBe(true);

      await deleteSlotSave(freshIfid, 'temp-slot');

      known = await populateKnownSaves(freshIfid);
      expect('temp-slot' in known).toBe(false);
    });

    it('is a no-op for nonexistent slot', async () => {
      const freshIfid = 'delete-noop-' + Date.now();
      await deleteSlotSave(freshIfid, 'nonexistent'); // should not throw
    });
  });

  describe('quickSave with custom metadata', () => {
    it('stores custom metadata on new save', async () => {
      const freshIfid = 'custom-new-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      const record = await quickSave(freshIfid, ptId, makePayload(), 'slot-1', {
        chapter: 5,
      });
      expect(record.meta.custom.chapter).toBe(5);
    });

    it('merges custom metadata on overwrite', async () => {
      const freshIfid = 'custom-merge-' + Date.now();
      const ptId = await startNewPlaythrough(freshIfid);
      await quickSave(freshIfid, ptId, makePayload(), 'slot-1', { a: 1 });
      const updated = await quickSave(
        freshIfid,
        ptId,
        makePayload(),
        'slot-1',
        { b: 2 },
      );
      expect(updated.meta.custom.a).toBe(1);
      expect(updated.meta.custom.b).toBe(2);
    });
  });

  describe('title generation', () => {
    it('generates default title with passage name', async () => {
      const record = await createSave(IFID, playthroughId, makePayload());
      expect(record.meta.title).toContain('Start');
    });

    it('uses custom title generator', async () => {
      setTitleGenerator((payload) => `Save at ${payload.passage}`);
      const record = await createSave(IFID, playthroughId, makePayload());
      expect(record.meta.title).toBe('Save at Start');
      setTitleGenerator(null as any); // reset
    });

    it('uses SaveTitle passage content', async () => {
      setSaveTitlePassage('return "Chapter " + variables.chapter');
      const payload = makePayload();
      payload.variables = { chapter: 5 };
      const record = await createSave(IFID, playthroughId, payload);
      expect(record.meta.title).toBe('Chapter 5');
      setSaveTitlePassage(null as any); // reset
    });

    it('falls back to default if SaveTitle throws', async () => {
      setSaveTitlePassage('throw new Error("oops")');
      const record = await createSave(IFID, playthroughId, makePayload());
      expect(record.meta.title).toContain('Start');
      setSaveTitlePassage(null as any); // reset
    });

    it('falls back to default if titleGenerator throws', async () => {
      setTitleGenerator(() => {
        throw new Error('oops');
      });
      const record = await createSave(IFID, playthroughId, makePayload());
      expect(record.meta.title).toContain('Start');
      setTitleGenerator(null as any); // reset
    });

    it('falls back if titleGenerator returns empty string', async () => {
      setTitleGenerator(() => '  ');
      const record = await createSave(IFID, playthroughId, makePayload());
      expect(record.meta.title).toContain('Start');
      setTitleGenerator(null as any); // reset
    });

    it('isolates SaveTitle passage mutations from the fallback and stored variables (#1083)', async () => {
      setSaveTitlePassage('variables.hero.name = "Changed"; return "";');
      setTitleGenerator(
        ({ variables }) => (variables.hero as { name: string }).name,
      );
      try {
        const record = await createSave(
          IFID,
          playthroughId,
          makePayload({ variables: { hero: { name: 'Alice' } } }),
        );
        expect(record.meta.title).toBe('Alice');
        expect((await loadSave(record.meta.id))?.variables).toEqual({
          hero: { name: 'Alice' },
        });
      } finally {
        setSaveTitlePassage(null as any);
        setTitleGenerator(null as any);
      }
    });

    describe('on overwrite', () => {
      afterEach(() => {
        setTitleGenerator(null as any);
        setSaveTitlePassage(null as any);
      });

      it('overwriteSave regenerates the title from the new state', async () => {
        setTitleGenerator((payload) => `Save at ${payload.passage}`);
        const record = await createSave(IFID, playthroughId, makePayload());
        expect(record.meta.title).toBe('Save at Start');

        const updated = await overwriteSave(
          record.meta.id,
          makePayload({ passage: 'Room' }),
        );

        expect(updated!.meta.title).toBe('Save at Room');
        const stored = await (await getBackend()).getSave(record.meta.id);
        expect(stored!.meta.title).toBe('Save at Room');
        expect(stored!.meta.passage).toBe('Room');
      });

      it('keeps history intact on create and overwrite when the title generator reverses it (#1083)', async () => {
        setTitleGenerator(({ history }) => history.reverse()[0]!.passage);
        const payload = makePayload({
          passage: 'Room',
          history: [
            ...makePayload().history,
            ...makePayload({ passage: 'Room' }).history,
          ],
          historyIndex: 1,
        });
        const record = await createSave(IFID, playthroughId, payload);
        expect(record.meta.title).toBe('Room');
        expect(await loadSave(record.meta.id)).toEqual(payload);
        const updated = await overwriteSave(record.meta.id, payload);
        expect(updated?.meta.title).toBe('Room');
        expect(await loadSave(record.meta.id)).toEqual(payload);
      });

      it('regenerates the default title, which names the passage', async () => {
        const record = await createSave(IFID, playthroughId, makePayload());
        expect(record.meta.title).toMatch(/^Start - /);

        const updated = await overwriteSave(
          record.meta.id,
          makePayload({ passage: 'Room' }),
        );

        expect(updated!.meta.title).toMatch(/^Room - /);
      });

      it('regenerates a SaveTitle passage title from the new variables', async () => {
        setSaveTitlePassage('return "Chapter " + variables.chapter');
        const record = await createSave(
          IFID,
          playthroughId,
          makePayload({ variables: { chapter: 1 } }),
        );
        expect(record.meta.title).toBe('Chapter 1');

        const updated = await overwriteSave(
          record.meta.id,
          makePayload({ variables: { chapter: 2 } }),
        );

        expect(updated!.meta.title).toBe('Chapter 2');
      });

      it('quickSave regenerates the title of the slot it overwrites', async () => {
        setTitleGenerator((payload) => `Save at ${payload.passage}`);
        const freshIfid = 'title-overwrite-' + Date.now();
        const ptId = await startNewPlaythrough(freshIfid);
        await quickSave(freshIfid, ptId, makePayload(), 'slot-1');

        await quickSave(
          freshIfid,
          ptId,
          makePayload({ passage: 'Room' }),
          'slot-1',
        );

        const info = await getSlotSaveInfo(freshIfid, 'slot-1');
        expect(info!.title).toBe('Save at Room');
      });

      it('keeps a title the player gave the save', async () => {
        setTitleGenerator((payload) => `Save at ${payload.passage}`);
        const record = await createSave(IFID, playthroughId, makePayload());
        await renameSave(record.meta.id, 'Before the duel');

        const updated = await overwriteSave(
          record.meta.id,
          makePayload({ passage: 'Room' }),
        );

        expect(updated!.meta.title).toBe('Before the duel');
        expect(updated!.meta.passage).toBe('Room');
      });

      it('refreshes updatedAt but keeps createdAt', async () => {
        const record = await createSave(IFID, playthroughId, makePayload());
        await new Promise((r) => setTimeout(r, 5));

        const updated = await overwriteSave(record.meta.id, makePayload());

        expect(updated!.meta.createdAt).toBe(record.meta.createdAt);
        expect(Date.parse(updated!.meta.updatedAt)).toBeGreaterThan(
          Date.parse(record.meta.updatedAt),
        );
      });
    });
  });

  describe('getStorageInfo', () => {
    it('counts a legacy save without restoring it after a concurrent deletion (#917)', async () => {
      const ifid = 'info-legacy';
      const ptId = await startNewPlaythrough(ifid);
      const record = await createSave(ifid, ptId, makePayload());
      const { id } = record.meta;
      const backend = await getBackend();
      const expectedBytes = record.meta.estimatedBytes;
      delete record.meta.estimatedBytes;
      await backend.putSave(record);

      const getSaves = backend.getSavesByIfid;
      const query = vi
        .spyOn(backend, 'getSavesByIfid')
        .mockImplementationOnce(async (ifid) => {
          const saves = await getSaves(ifid);
          await backend.deleteSave(id);
          return saves;
        });
      try {
        expect(await getStorageInfo(ifid)).toMatchObject({
          saveCount: 1,
          totalBytes: expectedBytes,
        });
        expect(await backend.getSave(id)).toBeUndefined();
      } finally {
        query.mockRestore();
      }
    });

    it('returns counts and estimated bytes', async () => {
      const ifid = 'info-test-' + Date.now();
      const ptId = await startNewPlaythrough(ifid);
      await createSave(ifid, ptId, makePayload());
      await createSave(ifid, ptId, makePayload({ passage: 'Room' }));

      const info = await getStorageInfo(ifid);
      expect(info.saveCount).toBe(2);
      expect(info.playthroughCount).toBeGreaterThanOrEqual(1);
      expect(info.totalBytes).toBeGreaterThan(0);
      expect(info.backend).toBe('memory');
    });
  });

  describe('clearGameData', () => {
    it('removes all saves, playthroughs, and meta for an IFID', async () => {
      const ifid = 'clear-test-' + Date.now();
      const ptId = await startNewPlaythrough(ifid);
      await createSave(ifid, ptId, makePayload());

      await clearGameData(ifid);

      const info = await getStorageInfo(ifid);
      expect(info.saveCount).toBe(0);
      expect(info.playthroughCount).toBe(0);
    });
  });

  describe('a playthrough passed as a promise', () => {
    it('queues the save at the call, before a clear issued after it (#320)', async () => {
      const ifid = 'promise-order-' + Date.now();
      const ptId = await startNewPlaythrough(ifid);
      const playthrough = new Promise<string>((resolve) =>
        setTimeout(() => resolve(ptId), 5),
      );

      const created = createSave(ifid, playthrough, makePayload());
      const cleared = clearGameData(ifid);
      await Promise.all([created, cleared]);

      expect((await getStorageInfo(ifid)).saveCount).toBe(0);
    });

    it('rejects a save whose playthrough resolves to nothing', async () => {
      const ifid = 'promise-empty-' + Date.now();
      await expect(
        createSave(ifid, Promise.resolve(''), makePayload()),
      ).rejects.toThrow('No playthrough');
    });
  });

  describe('deletePlaythroughData', () => {
    it('removes saves and playthrough for a specific playthrough', async () => {
      const ifid = 'delpt-test-' + Date.now();
      const pt1 = await startNewPlaythrough(ifid);
      const pt2 = await startNewPlaythrough(ifid);
      await createSave(ifid, pt1, makePayload());
      await createSave(ifid, pt2, makePayload({ passage: 'Room' }));

      await deletePlaythroughData(ifid, pt1);

      const info = await getStorageInfo(ifid);
      expect(info.saveCount).toBe(1); // Only pt2's save remains
    });
  });
});
