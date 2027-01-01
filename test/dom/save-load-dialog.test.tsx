// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { decodeSavePayload } from '../../src/saves/save-manager';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { SaveManagerContent } from '../../src/components/macros/SaveManager';
import { DialogCloseContext } from '../../src/components/PassageDialog';
import { useStoryStore, resolvePlaythroughId } from '../../src/store';
import {
  initSaveSystem,
  startNewPlaythrough,
  createSave,
  exportSave,
  getSavesGrouped,
  populateKnownSaves,
  renameSave,
  overwriteSave,
} from '../../src/saves/save-manager';
import {
  getBackend,
  getBackendType,
  resetBackend,
} from '../../src/saves/storage';
import { on as emitterOn } from '../../src/event-emitter';
import type { StoryData, Passage as PassageData } from '../../src/parser';
import type { SavePayload, SaveExport } from '../../src/saves/types';
import { on } from '../../src/event-emitter';

function makePassage(pid: number, name: string, content: string): PassageData {
  return { pid, name, tags: [], metadata: {}, content };
}

function makeStoryData(passages: PassageData[], startNode = 1): StoryData {
  const byName = new Map(passages.map((p) => [p.name, p]));
  const byId = new Map(passages.map((p) => [p.pid, p]));
  return {
    name: 'Test Story',
    startNode,
    ifid: 'dialog-test-ifid',
    format: 'spindle',
    formatVersion: '0.1.0',
    passages: byName,
    passagesById: byId,
    userCSS: '',
    userScript: '',
  };
}

function makePayload(): SavePayload {
  return {
    passage: 'Start',
    variables: { hp: 100 },
    history: [
      { passage: 'Start', variables: { hp: 100 }, timestamp: Date.now() },
    ],
    historyIndex: 0,
    visitCounts: { Start: 1 },
    renderCounts: { Start: 1 },
  };
}

/** Storage operations in flight (see trackStorage). */
let storageInFlight = 0;
const trackedBackends = new WeakSet<object>();

/**
 * Count the backend's operations in flight, so flush() can wait for the
 * dialog's storage work to finish instead of guessing how long it takes.
 */
async function trackStorage(): Promise<void> {
  const backend = await getBackend();
  if (trackedBackends.has(backend)) return;
  trackedBackends.add(backend);
  const methods = backend as unknown as Record<string, unknown>;
  for (const key of Object.keys(methods)) {
    const method = methods[key];
    if (typeof method !== 'function') continue;
    methods[key] = (...args: unknown[]) => {
      storageInFlight++;
      return Promise.resolve(method.apply(backend, args)).finally(() => {
        storageInFlight--;
      });
    };
  }
}

async function flush() {
  // Wait for async effects to settle. Storage work takes macrotasks, and on a
  // slow runner (e.g. CI with coverage) longer than any fixed delay: after the
  // minimum wait, keep waiting until no storage operation is in flight and
  // the DOM has stopped changing.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const deadline = Date.now() + 5000;
  let previous = '';
  let stableTicks = 0;
  while (Date.now() < deadline) {
    const html = document.body.innerHTML;
    stableTicks =
      storageInFlight === 0 && html === previous ? stableTicks + 1 : 0;
    if (stableTicks >= 2) return;
    previous = html;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

function renderSaveManager(container: HTMLElement, onClose?: () => void) {
  render(
    <DialogCloseContext.Provider value={onClose ?? null}>
      <SaveManagerContent />
    </DialogCloseContext.Provider>,
    container,
  );
}

describe('SaveManagerContent', () => {
  let container: HTMLElement;
  let onClose: () => void;
  const IFID = 'dialog-test-ifid';

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    onClose = vi.fn<() => void>();

    const storyData = makeStoryData([makePassage(1, 'Start', 'Hello')]);
    useStoryStore.getState().init(storyData);

    await initSaveSystem();
    await trackStorage();
    const ptId = await startNewPlaythrough(IFID);
    useStoryStore.setState({ playthroughId: ptId });
  });

  afterEach(() => {
    act(() => render(null, container));
    container.remove();
    vi.restoreAllMocks();
    if (typeof indexedDB !== 'undefined') {
      resetBackend();
      vi.unstubAllGlobals();
    }
  });

  it('renders with mode toggle', async () => {
    renderSaveManager(container, onClose);
    await flush();

    const buttons = container.querySelectorAll('.saves-mode-toggle button');
    expect(buttons.length).toBe(2);
    expect(buttons[0]!.textContent).toContain('Save');
    expect(buttons[1]!.textContent).toContain('Load');
  });

  it('starts in load mode', async () => {
    renderSaveManager(container, onClose);
    await flush();

    const loadBtn = container.querySelector('.saves-mode-toggle button.active');
    expect(loadBtn).not.toBeNull();
    expect(loadBtn!.textContent).toContain('Load');
  });

  it('shows "No saves yet" in load mode when empty', async () => {
    renderSaveManager(container, onClose);
    await flush();

    expect(container.textContent).toContain('No saves yet');
  });

  it('switches to save mode on click', async () => {
    renderSaveManager(container, onClose);
    await flush();

    const saveBtn = container.querySelector(
      '.saves-mode-toggle button:first-child',
    ) as HTMLElement;
    await act(() => saveBtn.click());
    await flush();

    expect(saveBtn.classList.contains('active')).toBe(true);
  });

  it('shows "+ New Save" button in save mode', async () => {
    renderSaveManager(container, onClose);
    await flush();

    // Switch to save mode
    const saveBtn = container.querySelector(
      '.saves-mode-toggle button:first-child',
    ) as HTMLElement;
    await act(() => saveBtn.click());
    await flush();

    const newSaveBtn = container.querySelector('.save-slot-new');
    expect(newSaveBtn).not.toBeNull();
    expect(newSaveBtn!.textContent).toContain('New Save');
  });

  it('displays saves after creating one', async () => {
    // Create a save via the manager
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    // Switch to load mode (default)
    const saveSlots = container.querySelectorAll('.save-slot');
    expect(saveSlots.length).toBeGreaterThanOrEqual(1);
  });

  it('shows save actions (Load, Rename, Export, Delete) in load mode', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    const actions = container.querySelectorAll('.save-slot-action');
    const actionTexts = [...actions].map((a) => a.textContent);
    expect(actionTexts).toContain('Load');
    expect(actionTexts).toContain('Rename');
    expect(actionTexts).toContain('Export');
    expect(actionTexts).toContain('Delete');
  });

  it('shows "Save Here" in save mode with existing save', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    // Switch to save mode
    const saveModeBtn = container.querySelector(
      '.saves-mode-toggle button:first-child',
    ) as HTMLElement;
    await act(() => saveModeBtn.click());
    await flush();

    const primaryActions = container.querySelectorAll(
      '.save-slot-action.primary',
    );
    const texts = [...primaryActions].map((a) => a.textContent);
    expect(texts).toContain('Save Here');
  });

  it('shows Import button in toolbar', async () => {
    renderSaveManager(container, onClose);
    await flush();

    const toolbar = container.querySelector('.saves-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar!.textContent).toContain('Import');
  });

  it('warns that saves are temporary only when they are held in memory', async () => {
    renderSaveManager(container, onClose);
    await flush();

    const notice = container.querySelector('.saves-notice');
    if (getBackendType() === 'memory') {
      expect(notice).not.toBeNull();
      expect(notice!.textContent).toContain('Export');
    } else {
      expect(notice).toBeNull();
    }
  });

  it('shows playthrough header with label', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    const header = container.querySelector('.playthrough-header');
    expect(header).not.toBeNull();
    expect(header!.textContent).toContain('Playthrough');
    expect(header!.textContent).toContain('(current)');
  });

  it('exposes the playthrough header as a disclosure button (#364)', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    const header = container.querySelector<HTMLButtonElement>(
      '.playthrough-header',
    )!;
    expect(header.tagName).toBe('BUTTON');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    await act(() => header.click());
    await flush();
    expect(
      container
        .querySelector('.playthrough-header')!
        .getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('collapse toggle hides save slots', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    // Initially saves are visible
    const initialCount = container.querySelectorAll('.save-slot').length;
    expect(initialCount).toBeGreaterThan(0);

    // Click the CURRENT playthrough header to collapse
    const headers = container.querySelectorAll('.playthrough-header');
    // Find the one marked (current)
    let currentHeader: HTMLElement | null = null;
    for (const h of headers) {
      if (h.textContent?.includes('(current)')) {
        currentHeader = h as HTMLElement;
        break;
      }
    }
    expect(currentHeader).not.toBeNull();
    await act(() => currentHeader!.click());
    await flush();

    // After collapsing current playthrough, its saves should be gone
    const afterCount = container.querySelectorAll('.save-slot').length;
    expect(afterCount).toBeLessThan(initialCount);
  });

  it('shows save metadata (passage and time)', async () => {
    const ptId = useStoryStore.getState().playthroughId;
    await createSave(IFID, ptId, makePayload());

    renderSaveManager(container, onClose);
    await flush();

    const meta = container.querySelector('.save-slot-meta');
    expect(meta).not.toBeNull();
    expect(meta!.textContent).toContain('Start');
    // Should have a relative time like "just now"
    expect(meta!.textContent).toContain('just now');
  });

  it('creates a new save when clicking "+ New Save"', async () => {
    renderSaveManager(container, onClose);
    await flush();

    // Switch to save mode
    const saveModeBtn = container.querySelector(
      '.saves-mode-toggle button:first-child',
    ) as HTMLElement;
    await act(() => saveModeBtn.click());
    await flush();

    const newSaveBtn = container.querySelector('.save-slot-new') as HTMLElement;
    await act(async () => newSaveBtn.click());
    await flush();

    // Should now show a save slot
    const saveSlots = container.querySelectorAll('.save-slot');
    expect(saveSlots.length).toBeGreaterThanOrEqual(1);
  });

  describe('export', () => {
    it('Export button is present for each save', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const exportBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Export');
      expect(exportBtns.length).toBeGreaterThanOrEqual(1);
    });

    it('clicking Export triggers download with correct filename', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      // Spy on createElement to capture the anchor element
      const clickSpy = vi.fn();
      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        const el = originalCreateElement(tag);
        if (tag === 'a') {
          el.click = clickSpy;
        }
        return el;
      });

      renderSaveManager(container, onClose);
      await flush();

      const exportBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Export');
      await act(async () => (exportBtns[0] as HTMLElement).click());
      await flush();

      expect(clickSpy).toHaveBeenCalled();

      vi.restoreAllMocks();
    });

    it('shows "Save exported" status after export', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const exportBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Export');
      await act(async () => (exportBtns[0] as HTMLElement).click());
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Save exported');
    });
  });

  describe('import', () => {
    it('Import button triggers file input click', async () => {
      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const clickSpy = vi.spyOn(fileInput, 'click');

      const importBtn = [
        ...container.querySelectorAll('.saves-toolbar-button'),
      ].find((b) => b.textContent === 'Import') as HTMLElement;
      await act(() => importBtn.click());

      expect(clickSpy).toHaveBeenCalled();
    });

    it.each(['Start', 'Removed'])(
      'lists an imported save only when its history passage %s exists (#915)',
      async (passage) => {
        // First create and export a save to get valid data
        const ptId = useStoryStore.getState().playthroughId;
        const payload = makePayload();
        if (passage !== 'Start') {
          payload.history.push(payload.history[0]!);
          payload.history[0] = { ...payload.history[0]!, passage };
          payload.historyIndex = 1;
        }
        const record = await createSave(IFID, ptId, payload);
        const exported = await exportSave(record.meta.id);
        const fileContent = JSON.stringify(exported);

        renderSaveManager(container, onClose);
        await flush();

        const beforeSlots = container.querySelectorAll('.save-slot').length;

        // Simulate file selection
        const fileInput = container.querySelector(
          'input[type="file"]',
        ) as HTMLInputElement;
        const file = new File([fileContent], 'save.json', {
          type: 'application/json',
        });
        Object.defineProperty(fileInput, 'files', {
          value: [file],
          configurable: true,
        });

        await act(async () => {
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await flush();

        const afterSlots = container.querySelectorAll('.save-slot').length;
        if (passage === 'Start') {
          expect(afterSlots).toBe(beforeSlots + 1);
        } else {
          expect(afterSlots).toBe(beforeSlots);
          expect(
            container.querySelector('.saves-status.error')?.textContent,
          ).toContain('passage "Removed"');
        }
      },
    );

    it('shows "Save imported" status after successful import', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      const record = await createSave(IFID, ptId, makePayload());
      const exported = await exportSave(record.meta.id);
      const fileContent = JSON.stringify(exported);

      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const file = new File([fileContent], 'save.json', {
        type: 'application/json',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Save imported');
    });

    it('shows error for invalid JSON file', async () => {
      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const file = new File(['not json'], 'bad.json', {
        type: 'application/json',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.classList.contains('error')).toBe(true);
    });

    it.each([
      [{ foo: 'bar' }, 'Invalid save file format'],
      [
        { formatVersion: -1 },
        'This save was made by an incompatible version of Spindle',
      ],
    ])('reports the save format error for %j (#891)', async (data, message) => {
      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const file = new File([JSON.stringify(data)], 'bad.json', {
        type: 'application/json',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain(message);
      expect(status!.classList.contains('error')).toBe(true);
    });

    it('shows error for save from different story (IFID mismatch)', async () => {
      // Create a valid export but with a different IFID
      const ptId = useStoryStore.getState().playthroughId;
      const record = await createSave(IFID, ptId, makePayload());
      const exported = await exportSave(record.meta.id);
      const modified: SaveExport = {
        ...exported!,
        ifid: 'other-story-ifid',
        save: {
          ...exported!.save,
          meta: { ...exported!.save.meta, ifid: 'other-story-ifid' },
        },
      };
      const fileContent = JSON.stringify(modified);

      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      const file = new File([fileContent], 'other.json', {
        type: 'application/json',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('different story');
      expect(status!.classList.contains('error')).toBe(true);
    });

    it('does nothing when no file is selected', async () => {
      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      // files is empty (no selection)
      Object.defineProperty(fileInput, 'files', {
        value: [],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      // No status should appear
      const status = container.querySelector('.saves-status');
      expect(status).toBeNull();
    });

    it('resets file input value after import', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      const record = await createSave(IFID, ptId, makePayload());
      const exported = await exportSave(record.meta.id);
      const fileContent = JSON.stringify(exported);

      renderSaveManager(container, onClose);
      await flush();

      const fileInput = container.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'value', {
        value: 'C:\\fakepath\\save.json',
        writable: true,
        configurable: true,
      });
      const file = new File([fileContent], 'save.json', {
        type: 'application/json',
      });
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      expect(fileInput.value).toBe('');
    });
  });

  describe('load', () => {
    it('clicking Load restores state from save', async () => {
      // Set up some variables and create a save
      useStoryStore.getState().setVariable('hp', 42);
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, {
        ...makePayload(),
        variables: { hp: 42 },
      });

      // Change state after saving
      useStoryStore.getState().setVariable('hp', 10);

      renderSaveManager(container, onClose);
      await flush();

      const loadBtns = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].filter((b) => b.textContent === 'Load');
      expect(loadBtns.length).toBeGreaterThan(0);

      await act(async () => (loadBtns[0] as HTMLElement).click());
      await flush();

      // State should be restored
      expect(useStoryStore.getState().currentPassage).toBe('Start');
    });

    it('restores built-in value types and fires load events without a slot', async () => {
      const data = {
        date: new Date('2025-01-01T00:00:00.000Z'),
        map: new Map([['a', 1]]),
        set: new Set([1]),
        regex: /a/g,
      };
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, {
        ...makePayload(),
        variables: { data },
        history: [{ passage: 'Start', variables: { data }, timestamp: 1 }],
      });
      const slots: Array<string | undefined> = [];
      const unsubs = [
        on('beforeload', (slot) => slots.push(slot)),
        on('afterload', (slot) => slots.push(slot)),
      ];

      renderSaveManager(container, onClose);
      await flush();
      const loadBtns = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].filter((b) => b.textContent === 'Load');
      await act(async () => (loadBtns[0] as HTMLElement).click());
      await flush();
      unsubs.forEach((u) => u());

      const loaded = useStoryStore.getState().variables.data as typeof data;
      expect(loaded.date).toBeInstanceOf(Date);
      expect(loaded.date.toISOString()).toBe('2025-01-01T00:00:00.000Z');
      expect([...loaded.map]).toEqual([['a', 1]]);
      expect([...loaded.set]).toEqual([1]);
      expect(loaded.regex).toEqual(/a/g);
      expect(slots).toEqual([undefined, undefined]);
    });

    it('shows "Game loaded" status after load', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const loadBtns = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].filter((b) => b.textContent === 'Load');
      await act(async () => (loadBtns[0] as HTMLElement).click());
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Game loaded');
    });
  });

  describe('saves overwritten while the dialog is open (#428)', () => {
    it('lists and loads the latest record', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      useStoryStore
        .getState()
        .init(
          makeStoryData([
            makePassage(1, 'Start', 'Hello'),
            makePassage(2, 'Second', 'Next'),
          ]),
        );
      useStoryStore.setState({ playthroughId: ptId });
      const record = await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();
      expect(container.textContent).toContain('Start');

      // Overwritten elsewhere (a quick save, another tab)
      const newer: SavePayload = {
        ...makePayload(),
        passage: 'Second',
        history: [
          { passage: 'Second', variables: { data: 1 }, timestamp: Date.now() },
        ],
        variables: { data: 1 },
      };
      await overwriteSave(record.meta.id, newer, undefined, ptId);
      await flush();
      expect(container.querySelector('.save-slot')!.textContent).toContain(
        'Second',
      );

      const loadBtn = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].find((b) => b.textContent === 'Load') as HTMLElement;
      await act(async () => loadBtn.click());
      await flush();
      expect(useStoryStore.getState().variables.data).toBe(1);
    });

    it('does not load over a restart issued while the record is read (#434)', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      const payload = makePayload();
      payload.variables = { data: 1 };
      await createSave(IFID, ptId, payload);

      renderSaveManager(container, onClose);
      await flush();

      const loadBtn = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].find((b) => b.textContent === 'Load') as HTMLElement;
      await act(async () => {
        loadBtn.click();
        useStoryStore.getState().restart();
      });
      await flush();
      expect(useStoryStore.getState().variables.data).not.toBe(1);
    });

    it('applies the later of two loads selected before the reads finish (#442)', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      for (const [title, data] of [
        ['First save', 1],
        ['Second save', 2],
      ] as const) {
        const payload = makePayload();
        payload.variables = { data };
        payload.history = [
          { passage: 'Start', variables: { data }, timestamp: Date.now() },
        ];
        const record = await createSave(IFID, ptId, payload);
        await renameSave(record.meta.id, title);
      }

      renderSaveManager(container, onClose);
      await flush();

      const loadOf = (title: string) =>
        [...container.querySelectorAll('.save-slot')]
          .find((row) => row.textContent!.includes(title))!
          .querySelector('.save-slot-action.primary') as HTMLElement;
      const loadBoth = async (first: string, second: string) => {
        await act(async () => {
          loadOf(first).click();
          loadOf(second).click();
        });
        await flush();
        return useStoryStore.getState().variables.data;
      };

      expect(await loadBoth('First save', 'Second save')).toBe(2);
      expect(await loadBoth('Second save', 'First save')).toBe(1);
    });

    it('does not load over a Story.load issued while the record is read (#442)', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      const payload = makePayload();
      payload.variables = { data: 1 };
      await createSave(IFID, ptId, payload);
      await useStoryStore.getState().save('later');
      useStoryStore.setState({ variables: { data: 5 } });

      renderSaveManager(container, onClose);
      await flush();

      const loadBtn = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].find((b) => b.textContent === 'Load') as HTMLElement;
      await act(async () => {
        loadBtn.click();
        void useStoryStore.getState().load('later');
      });
      await flush();
      expect(useStoryStore.getState().variables.data).not.toBe(1);
    });

    it('loads the stored record even before the list catches up', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      const record = await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const loadBtn = [
        ...container.querySelectorAll('.save-slot-action.primary'),
      ].find((b) => b.textContent === 'Load') as HTMLElement;

      await overwriteSave(record.meta.id, {
        ...makePayload(),
        variables: { data: 7 },
        history: [{ passage: 'Start', variables: { data: 7 }, timestamp: 1 }],
      });
      await act(async () => loadBtn.click());
      await flush();
      expect(useStoryStore.getState().variables.data).toBe(7);
    });
  });

  describe('overwrite (Save Here)', () => {
    it('overwrites a save containing legacy metadata with current state (#909)', async () => {
      vi.stubGlobal('indexedDB', new IDBFactory());
      resetBackend();
      await trackStorage();
      const ptId = await startNewPlaythrough(IFID);
      useStoryStore.setState({ playthroughId: ptId });
      const record = await createSave(IFID, ptId, makePayload(), { day: 3 });
      record.meta.custom.value = new Map([['a', 1]]);
      await (await getBackend()).putSave(record);

      renderSaveManager(container, onClose);
      await flush();

      // Switch to save mode
      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();

      const saveHere = container.querySelector<HTMLElement>(
        '.save-slot-action.primary',
      );
      expect(saveHere?.textContent).toBe('Save Here');

      await act(async () => saveHere!.click());
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Save overwritten');
      expect((await exportSave(record.meta.id))?.save.meta.custom).toEqual({
        day: 3,
      });
    });

    it('lists a slot save overwritten after a restart under the current playthrough', async () => {
      const slot = 'restart-overwrite-slot';
      await useStoryStore.getState().save(slot);
      const newPt = await startNewPlaythrough(IFID);
      useStoryStore.setState({ playthroughId: newPt });
      await useStoryStore.getState().save(slot);

      renderSaveManager(container, onClose);
      await flush();

      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();

      // Save mode shows only the current playthrough
      const labels = [...container.querySelectorAll('.playthrough-label')];
      expect(labels.map((l) => l.textContent)).toHaveLength(1);
      expect(labels[0]!.textContent).toContain('(current)');
      expect(container.querySelectorAll('.save-slot')).toHaveLength(1);
    });

    it('lists a save made right after a restart under the new playthrough', async () => {
      const oldPt = useStoryStore.getState().playthroughId;
      await useStoryStore.getState().save('before-restart');

      useStoryStore.getState().restart();
      await useStoryStore.getState().save('after-restart');
      expect(useStoryStore.getState().playthroughId).not.toBe(oldPt);

      renderSaveManager(container, onClose);
      await flush();

      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();

      // Save mode shows only the new playthrough, holding the new save
      const labels = [...container.querySelectorAll('.playthrough-label')];
      expect(labels).toHaveLength(1);
      expect(labels[0]!.textContent).toContain('(current)');
      const slots = [...container.querySelectorAll('.save-slot')];
      expect(slots).toHaveLength(1);
      const groups = await getSavesGrouped(IFID);
      const current = groups.find(
        (g) => g.playthrough.id === useStoryStore.getState().playthroughId,
      )!;
      expect(current.saves.map((s) => s.meta.custom.slot)).toEqual([
        'after-restart',
      ]);
    });

    it('"+ New Save" right after a restart saves into the new playthrough', async () => {
      renderSaveManager(container, onClose);
      await flush();

      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();

      useStoryStore.getState().restart();
      const newSaveBtn = container.querySelector(
        '.save-slot-new',
      ) as HTMLElement;
      await act(async () => newSaveBtn.click());
      await flush();
      const newPt = useStoryStore.getState().playthroughId;

      expect(container.querySelector('.saves-status')!.textContent).toContain(
        'Save created',
      );
      const groups = await getSavesGrouped(IFID);
      const group = groups.find((g) => g.playthrough.id === newPt)!;
      expect(group.saves).toHaveLength(1);
      expect(group.playthrough.label).not.toBe('Unknown Playthrough');
    });
  });

  describe('save hooks', () => {
    /**
     * Record beforesave/aftersave calls, and set $x in beforesave the way an
     * engine integration serializes its state into the save.
     */
    function trackSaveHooks() {
      const calls: string[] = [];
      const unsubs = [
        emitterOn('beforesave', () => {
          calls.push('before');
          useStoryStore.getState().setVariable('x', 42);
        }),
        emitterOn('aftersave', () => calls.push('after')),
      ];
      return { calls, unsub: () => unsubs.forEach((u) => u()) };
    }

    async function switchToSaveMode() {
      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();
    }

    /** Variables stored in the one save of this test's playthrough. */
    async function savedVariables() {
      const ptId = useStoryStore.getState().playthroughId;
      const group = (await getSavesGrouped(IFID)).find(
        (g) => g.playthrough.id === ptId,
      );
      expect(group?.saves).toHaveLength(1);
      return decodeSavePayload(group!.saves[0]!.payload).variables;
    }

    it('"+ New Save" fires beforesave and aftersave once and persists beforesave data', async () => {
      const hooks = trackSaveHooks();
      try {
        renderSaveManager(container, onClose);
        await flush();
        await switchToSaveMode();

        const newSaveBtn = container.querySelector(
          '.save-slot-new',
        ) as HTMLElement;
        await act(async () => newSaveBtn.click());
        await flush();

        expect(hooks.calls).toEqual(['before', 'after']);
        expect(await savedVariables()).toMatchObject({ x: 42 });
      } finally {
        hooks.unsub();
      }
    });

    it('"Save Here" fires beforesave and aftersave once and persists beforesave data', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      const hooks = trackSaveHooks();
      try {
        renderSaveManager(container, onClose);
        await flush();
        await switchToSaveMode();

        const saveHereBtn = [
          ...container.querySelectorAll('.save-slot-action.primary'),
        ].find((b) => b.textContent === 'Save Here') as HTMLElement;
        await act(async () => saveHereBtn.click());
        await flush();

        expect(hooks.calls).toEqual(['before', 'after']);
        expect(await savedVariables()).toMatchObject({ x: 42 });
      } finally {
        hooks.unsub();
      }
    });
  });

  describe('rename', () => {
    it('clicking Rename shows input field', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const renameBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Rename');
      await act(() => (renameBtns[0] as HTMLElement).click());
      await flush();

      const renameInput = container.querySelector('.save-rename-input');
      expect(renameInput).not.toBeNull();
    });

    it('pressing Enter confirms rename', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const renameBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Rename');
      await act(() => (renameBtns[0] as HTMLElement).click());
      await flush();

      const renameInput = container.querySelector(
        '.save-rename-input',
      ) as HTMLInputElement;
      renameInput.value = 'My Custom Save';
      await act(() => {
        renameInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      await act(() => {
        renameInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await flush();

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Save renamed');
    });

    it('keeps the editor of a second save open when the first rename finishes (#438)', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const renameBtns = () =>
        [...container.querySelectorAll('.save-slot-action')].filter(
          (b) => b.textContent === 'Rename',
        ) as HTMLElement[];
      await act(() => renameBtns()[0]!.click());
      await flush();
      const input = container.querySelector(
        '.save-rename-input',
      ) as HTMLInputElement;
      input.value = 'First renamed';
      await act(() => {
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      // Clicking the second Rename blurs the first editor
      const second = renameBtns()[1]!;
      await act(() => {
        input.dispatchEvent(new FocusEvent('blur'));
        second.click();
      });
      await flush();

      expect(container.querySelectorAll('.save-rename-input').length).toBe(1);
    });

    it('pressing Escape cancels rename', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());

      renderSaveManager(container, onClose);
      await flush();

      const renameBtns = [
        ...container.querySelectorAll('.save-slot-action'),
      ].filter((b) => b.textContent === 'Rename');
      await act(() => (renameBtns[0] as HTMLElement).click());
      await flush();

      expect(container.querySelector('.save-rename-input')).not.toBeNull();

      const renameInput = container.querySelector(
        '.save-rename-input',
      ) as HTMLInputElement;
      await act(() => {
        renameInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      await flush();

      expect(container.querySelector('.save-rename-input')).toBeNull();
    });
  });

  describe('delete', () => {
    const deleteButtons = () =>
      [
        ...container.querySelectorAll('.save-slot-action.danger'),
      ] as HTMLElement[];
    const deleteButton = (i: number) => deleteButtons()[i]!;
    const slotCount = () => container.querySelectorAll('.save-slot').length;
    const press = async (el: HTMLElement) => {
      await act(async () => el.click());
      await flush();
    };

    it('the first press arms the button and deletes nothing', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      const confirmSpy = vi.fn<() => boolean>(() => true);
      globalThis.confirm = confirmSpy;
      window.confirm = confirmSpy;

      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      const btn = deleteButton(0);
      expect(btn.textContent).toBe('Delete');
      expect(btn.hasAttribute('aria-label')).toBe(false);
      await press(btn);

      expect(slotCount()).toBe(before);
      expect(container.querySelector('.saves-status')).toBeNull();
      const armed = deleteButton(0);
      expect(armed.textContent).toBe('Press again to delete');
      expect(armed.classList.contains('is-armed')).toBe(true);
      expect(armed.getAttribute('data-armed')).toBe('true');
      expect(armed.getAttribute('aria-label')).toBe(
        'Press again to delete this save',
      );
      expect(armed.getAttribute('title')).toBe(
        'Press again to delete this save',
      );
      // Announced to screen readers
      expect(
        container.querySelector('.saves-sr-only[role="status"]')!.textContent,
      ).toBe('Press again to delete this save');
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('a second press on the same button deletes the save', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      const confirmSpy = vi.fn<() => boolean>(() => true);
      globalThis.confirm = confirmSpy;
      window.confirm = confirmSpy;

      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      await press(deleteButton(0));
      await press(deleteButton(0));

      const status = container.querySelector('.saves-status');
      expect(status).not.toBeNull();
      expect(status!.textContent).toContain('Save deleted');
      expect(slotCount()).toBe(before - 1);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('blur disarms the button', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      const btn = deleteButton(0);
      await press(btn);
      expect(deleteButton(0).classList.contains('is-armed')).toBe(true);

      await act(async () => {
        deleteButton(0).focus();
        deleteButton(0).blur();
      });
      await flush();
      expect(deleteButton(0).textContent).toBe('Delete');
      expect(deleteButton(0).hasAttribute('data-armed')).toBe(false);

      // The next press arms again instead of deleting
      await press(deleteButton(0));
      expect(slotCount()).toBe(before);
      expect(deleteButton(0).classList.contains('is-armed')).toBe(true);
    });

    it('Escape disarms the button and leaves the dialog open', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      const reached = vi.fn();
      document.addEventListener('keydown', reached);
      try {
        await press(deleteButton(0));
        const escape = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        await act(async () => {
          deleteButton(0).dispatchEvent(escape);
        });
        await flush();
        // Handled here: the dialog's own Escape handler does not see it
        expect(reached).not.toHaveBeenCalled();
        expect(escape.defaultPrevented).toBe(true);
      } finally {
        document.removeEventListener('keydown', reached);
      }
      expect(deleteButton(0).textContent).toBe('Delete');
      expect(slotCount()).toBe(before);
    });

    it('pressing anything else disarms the button', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      // A press elsewhere
      await press(deleteButton(0));
      await act(async () => {
        container
          .querySelector('.saves-header')!
          .dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      await flush();
      expect(deleteButton(0).textContent).toBe('Delete');

      // A key elsewhere
      await press(deleteButton(0));
      await act(async () => {
        container
          .querySelector('.saves-header')!
          .dispatchEvent(
            new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
          );
      });
      await flush();
      expect(deleteButton(0).textContent).toBe('Delete');

      // Pressing the armed button itself does not disarm it
      await press(deleteButton(0));
      await act(async () => {
        deleteButton(0).dispatchEvent(
          new Event('pointerdown', { bubbles: true }),
        );
      });
      await flush();
      expect(deleteButton(0).classList.contains('is-armed')).toBe(true);
      expect(slotCount()).toBe(before);
    });

    it('arming one save disarms another', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();
      expect(slotCount()).toBe(before);

      await press(deleteButton(0));
      await press(deleteButton(1));
      const armed = deleteButtons().filter((b) =>
        b.classList.contains('is-armed'),
      );
      expect(armed).toHaveLength(1);
      expect(slotCount()).toBe(before);
    });

    it('disarms after a pause', async () => {
      const ptId = useStoryStore.getState().playthroughId;
      await createSave(IFID, ptId, makePayload());
      renderSaveManager(container, onClose);
      await flush();
      const before = slotCount();

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await act(async () => deleteButton(0).click());
        expect(deleteButton(0).classList.contains('is-armed')).toBe(true);
        await act(async () => {
          vi.advanceTimersByTime(6000);
        });
        expect(deleteButton(0).textContent).toBe('Delete');
      } finally {
        vi.useRealTimers();
      }
      expect(slotCount()).toBe(before);
    });

    it('deleting slot saves clears the slots and the store save cache', async () => {
      const slotIfid = 'dialog-delete-slot-ifid';
      useStoryStore.getState().init({
        ...makeStoryData([makePassage(1, 'Start', 'Hello')]),
        ifid: slotIfid,
      });
      const ptId = await startNewPlaythrough(slotIfid);
      useStoryStore.setState({ playthroughId: ptId, knownSaves: {} });

      const store = useStoryStore.getState();
      await store.save();
      await store.save('named');
      expect(store.hasSave()).toBe(true);
      expect(store.hasSave('named')).toBe(true);

      renderSaveManager(container, onClose);
      await flush();
      expect(container.querySelectorAll('.save-slot').length).toBe(2);

      for (let i = 0; i < 2; i++) {
        const deleteBtn = container.querySelector(
          '.save-slot-action.danger',
        ) as HTMLElement;
        // The first press arms, the second deletes
        await act(async () => deleteBtn.click());
        await flush();
        await act(async () =>
          (
            container.querySelector('.save-slot-action.danger') as HTMLElement
          ).click(),
        );
        await flush();
      }
      expect(container.querySelectorAll('.save-slot').length).toBe(0);

      const state = useStoryStore.getState();
      expect(state.hasSave()).toBe(false);
      expect(state.hasSave('named')).toBe(false);
      expect(await state.getSaveInfo()).toBeNull();
      expect(await state.listSaves()).toEqual([]);
      expect(await populateKnownSaves(slotIfid)).toEqual({});
      expect(
        (await (await getBackend()).getMeta(`slotIndex.${slotIfid}`)) ?? [],
      ).toEqual([]);

      vi.restoreAllMocks();
    });
  });

  describe('status timeout cleanup', () => {
    it('invalidates a queued close callback as soon as the manager unmounts', async () => {
      await createSave(
        IFID,
        useStoryStore.getState().playthroughId,
        makePayload(),
      );
      renderSaveManager(container, onClose);
      await flush();

      const setTimer = window.setTimeout.bind(window);
      let close!: () => void;
      vi.spyOn(window as Window, 'setTimeout').mockImplementation(
        (handler, delay, ...args) => {
          if (delay === 500 && typeof handler === 'function') {
            close = handler as () => void;
            return setTimer(() => {}, delay);
          }
          return setTimer(handler, delay, ...args);
        },
      );
      act(() =>
        (
          container.querySelector('.save-slot-action.primary') as HTMLElement
        ).click(),
      );
      await flush();
      expect(useStoryStore.getState().variables.hp).toBe(100);

      // A due timer may run before Preact's passive unmount cleanup. Keep
      // these commits outside act(), which would flush that cleanup for us.
      render(null, container);
      renderSaveManager(container, onClose);
      close();
      expect(onClose).not.toHaveBeenCalled();
      expect(container.querySelector('.saves-header')).not.toBeNull();
    });

    it('keeps a reopened manager open when an earlier load finishes (#802)', async () => {
      const save = await createSave(
        IFID,
        useStoryStore.getState().playthroughId,
        makePayload(),
      );
      renderSaveManager(container, onClose);
      await flush();

      const backend = await getBackend();
      const getSave = backend.getSave.bind(backend);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => (release = resolve));
      let started!: () => void;
      const reading = new Promise<void>((resolve) => (started = resolve));
      vi.spyOn(backend, 'getSave').mockImplementationOnce(async (id) => {
        started();
        await pending;
        return getSave(id);
      });
      const loadBtn = container.querySelector(
        '.save-slot-action.primary',
      ) as HTMLElement;
      act(() => loadBtn.click());
      await reading;
      act(() => render(null, container));
      // The callback belongs to the persistent opener, shared by both mounts.
      renderSaveManager(container, onClose);
      release();
      await flush();

      expect(useStoryStore.getState().variables.hp).toBe(100);
      expect(useStoryStore.getState().playthroughId).toBe(
        save.meta.playthroughId,
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
      });
      expect(onClose).not.toHaveBeenCalled();
      expect(container.querySelector('.saves-header')).not.toBeNull();
      expect(container.querySelector('.saves-status')).toBeNull();
    });

    it('clears status timeout on unmount', async () => {
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

      renderSaveManager(container, onClose);
      await flush();

      // Create a save to trigger showStatus
      const payload = makePayload();
      await createSave(IFID, useStoryStore.getState().playthroughId!, payload);
      await flush();

      // Switch to save mode and create new save to trigger status message
      const saveBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(async () => saveBtn.click());
      await flush();

      const newSaveBtn = container.querySelector(
        '.save-slot-new',
      ) as HTMLElement;
      if (newSaveBtn) {
        await act(async () => newSaveBtn.click());
        await flush();
      }

      // Record clearTimeout call count before unmount
      const callsBefore = clearSpy.mock.calls.length;

      // Unmount the component
      act(() => render(null, container));

      // clearTimeout should have been called at least once more on unmount
      expect(clearSpy.mock.calls.length).toBeGreaterThan(callsBefore);

      clearSpy.mockRestore();
    });

    it('starts no status timer when a save finishes after unmount', async () => {
      renderSaveManager(container, onClose);
      await flush();
      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(async () => saveModeBtn.click());
      await flush();

      const setSpy = vi.spyOn(globalThis, 'setTimeout');
      // Close the manager while the save is still being written
      act(() => {
        (container.querySelector('.save-slot-new') as HTMLElement).click();
        render(null, container);
      });
      await flush();

      const statusTimers = setSpy.mock.calls.filter(([, ms]) => ms === 3000);
      setSpy.mockRestore();
      expect(statusTimers).toEqual([]);
    });

    it('cancels the pending dialog close on unmount', async () => {
      await createSave(
        IFID,
        useStoryStore.getState().playthroughId,
        makePayload(),
      );
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        renderSaveManager(container, onClose);
        await vi.waitFor(() =>
          expect(container.querySelector('.save-slot')).not.toBeNull(),
        );
        const loadBtn = [
          ...container.querySelectorAll('.save-slot-action.primary'),
        ].find((b) => b.textContent === 'Load') as HTMLElement;
        act(() => loadBtn.click());
        act(() => render(null, container));
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(1000);
        expect(onClose).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('loading a save switches to its playthrough', () => {
    /** A save in the current playthrough, titled `title`; then a restart. */
    async function saveThenRestart(title: string): Promise<[string, string]> {
      const first = useStoryStore.getState().playthroughId;
      const record = await createSave(IFID, first, makePayload());
      await renameSave(record.meta.id, title);
      useStoryStore.getState().restart();
      await resolvePlaythroughId();
      return [first, useStoryStore.getState().playthroughId];
    }

    /** The playthrough group (element) holding the save titled `title`. */
    function groupOf(title: string): HTMLElement {
      const slot = [...container.querySelectorAll('.save-slot')].find(
        (el) => el.querySelector('.save-slot-title')?.textContent === title,
      )!;
      return slot.closest('.playthrough-group') as HTMLElement;
    }

    function clickLoad(title: string): void {
      const slot = [...container.querySelectorAll('.save-slot')].find(
        (el) => el.querySelector('.save-slot-title')?.textContent === title,
      )!;
      const btn = [...slot.querySelectorAll('.save-slot-action')].find(
        (b) => b.textContent === 'Load',
      ) as HTMLElement;
      btn.click();
    }

    it('makes the loaded save’s playthrough the current one', async () => {
      const [first, second] = await saveThenRestart('switch-target');
      expect(second).not.toBe(first);

      // No close handler: the dialog stays open after the load
      renderSaveManager(container);
      await flush();
      expect(
        groupOf('switch-target').querySelector('.playthrough-label')!
          .textContent,
      ).not.toContain('(current)');

      await act(async () => clickLoad('switch-target'));
      await flush();

      expect(useStoryStore.getState().playthroughId).toBe(first);
      expect(
        groupOf('switch-target').querySelector('.playthrough-label')!
          .textContent,
      ).toContain('(current)');

      // Save mode offers the loaded playthrough, and saves into it
      const saveModeBtn = container.querySelector(
        '.saves-mode-toggle button:first-child',
      ) as HTMLElement;
      await act(() => saveModeBtn.click());
      await flush();
      const labels = [...container.querySelectorAll('.playthrough-label')];
      expect(labels).toHaveLength(1);
      expect(labels[0]!.textContent).toContain('(current)');
      expect(groupOf('switch-target')).not.toBeUndefined();

      const newSaveBtn = container.querySelector(
        '.save-slot-new',
      ) as HTMLElement;
      await act(async () => newSaveBtn.click());
      await flush();
      const groups = await getSavesGrouped(IFID);
      expect(
        groups.find((g) => g.playthrough.id === first)!.saves,
      ).toHaveLength(2);
      expect(groups.find((g) => g.playthrough.id === second)!.saves).toEqual(
        [],
      );
    });

    it('records a playthrough deleted while the dialog showed its save again, as imported', async () => {
      const [first] = await saveThenRestart('stale-target');
      renderSaveManager(container);
      await flush();

      // Deleted behind the dialog's back (a change it has not heard of yet)
      const backend = await getBackend();
      await backend.deleteSavesByPlaythrough(first);
      await backend.deletePlaythroughById(first);
      await act(async () => clickLoad('stale-target'));
      await flush();

      expect(useStoryStore.getState().playthroughId).toBe(first);
      const group = (await getSavesGrouped(IFID)).find(
        (g) => g.playthrough.id === first,
      );
      expect(group?.playthrough.label).toBe('Imported');
      // The dialog lists it as the current playthrough
      const labels = [...container.querySelectorAll('.playthrough-label')].map(
        (l) => l.textContent,
      );
      expect(labels).toContain('Imported (current)');
    });
  });
});
