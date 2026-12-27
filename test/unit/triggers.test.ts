// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  addMacroTrigger,
  addTrigger,
  savedMacroWatchers,
  removeTrigger,
  checkTriggers,
  connectTriggersToStore,
  resetTriggers,
  getDialogRequests,
  subscribeTriggerDialogs,
  pushDialog,
  registerOpenDialog,
  closeAllOpenDialogs,
  closeCurrentDialog,
  isDialogShowing,
} from '../../src/triggers';
import type { WatchOptions } from '../../src/triggers';
import { useStoryStore } from '../../src/store';
import { on as emitterOn, resetEmitter } from '../../src/event-emitter';
import { loadSession } from '../../src/saves/save-manager';
import { initPRNG, resetPRNG, getPRNGPull } from '../../src/prng';
import { clearRuntimeErrors, getRuntimeErrors } from '../../src/runtime-errors';
import type { StoryData, Passage } from '../../src/parser';

function makePassage(pid: number, name: string, content: string): Passage {
  return { pid, name, tags: [], metadata: {}, content };
}

function makeStoryData(passages: Passage[], startNode = 1): StoryData {
  const byName = new Map(passages.map((p) => [p.name, p]));
  const byId = new Map(passages.map((p) => [p.pid, p]));
  return {
    name: 'Test',
    startNode,
    ifid: 'test',
    format: 'spindle',
    formatVersion: '0.1.0',
    passages: byName,
    passagesById: byId,
    userCSS: '',
    userScript: '',
  };
}

describe('triggers dialog queue', () => {
  beforeEach(() => {
    resetTriggers();
    const storyData = makeStoryData([makePassage(1, 'Start', 'Hello')]);
    useStoryStore.getState().init(storyData);
  });

  it('publishes dialog requests in opening order', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTriggerDialogs(listener);
    try {
      pushDialog({ passageName: 'A' });
      pushDialog({ passageName: 'B', panelClass: 'custom' });
      expect(getDialogRequests().map(({ options }) => options)).toEqual([
        { passageName: 'A' },
        { passageName: 'B', panelClass: 'custom' },
      ]);
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it('closes pending requests and mounted dialogs in opening order', () => {
    const close = vi.fn();
    const unregister = registerOpenDialog(close);
    pushDialog({ passageName: 'A' });
    expect(isDialogShowing()).toBe(true);
    closeCurrentDialog();
    expect(getDialogRequests()).toHaveLength(0);
    expect(close).not.toHaveBeenCalled();
    expect(isDialogShowing()).toBe(true);
    closeCurrentDialog();
    expect(close).toHaveBeenCalledTimes(1);
    unregister();
    expect(isDialogShowing()).toBe(false);
  });

  it('clears pending requests and closes mounted dialogs together', () => {
    const close = vi.fn();
    registerOpenDialog(close);
    pushDialog({ passageName: 'A' });
    closeAllOpenDialogs();
    expect(getDialogRequests()).toHaveLength(0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(isDialogShowing()).toBe(false);
  });

  it('opens a dialog when the watch condition becomes true', () => {
    useStoryStore.getState().setVariable('flag', false);
    addTrigger('$flag', { dialog: 'MyDialog' });
    useStoryStore.getState().setVariable('flag', true);
    checkTriggers();
    expect(getDialogRequests()[0]?.options).toEqual({
      passageName: 'MyDialog',
    });
  });

  describe('watch run actions', () => {
    beforeEach(() => {
      const storyData = makeStoryData([
        makePassage(1, 'Start', 'Hello'),
        makePassage(2, 'Next', 'Next'),
      ]);
      useStoryStore
        .getState()
        .init(
          storyData,
          { x: 0, y: 0, list: [1], gone: 1 },
          { tflag: 0, tlist: [] },
        );
    });

    function fire(condition: string, options: WatchOptions): void {
      addTrigger(condition, options);
      useStoryStore.getState().setVariable('x', 1);
      checkTriggers();
    }

    it('assigns story variables', () => {
      fire('$x > 0', { run: '$y = 5' });
      expect(useStoryStore.getState().variables.y).toBe(5);
    });

    it('mutates collections in place', () => {
      fire('$x > 0', { run: '$list.push(2); %tlist.push("a")' });
      const state = useStoryStore.getState();
      expect(state.variables.list).toEqual([1, 2]);
      expect(state.transient.tlist).toEqual(['a']);
    });

    it('writes temporary and transient variables', () => {
      fire('$x > 0', { run: '_t = 3; %tflag = 4' });
      const state = useStoryStore.getState();
      expect(state.temporary.t).toBe(3);
      expect(state.transient.tflag).toBe(4);
    });

    it('deletes variables', () => {
      fire('$x > 0', { run: 'delete $gone' });
      expect('gone' in useStoryStore.getState().variables).toBe(false);
    });

    it('still runs dialog and goto after run', () => {
      fire('$x > 0', { run: '$y = 1', dialog: 'Help', goto: 'Next' });
      const state = useStoryStore.getState();
      expect(state.variables.y).toBe(1);
      expect(getDialogRequests()[0]?.options).toEqual({ passageName: 'Help' });
      expect(state.currentPassage).toBe('Next');
    });

    it('logs a failing run action and still runs dialog', () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      fire('$x > 0', { run: 'undefinedFn()', dialog: 'Help' });
      expect(err).toHaveBeenCalled();
      expect(getDialogRequests()[0]?.options).toEqual({ passageName: 'Help' });
      err.mockRestore();
    });

    it('re-checks other triggers after a run mutation', () => {
      const cb = vi.fn();
      addTrigger('$y === 5', cb);
      fire('$x > 0', { run: '$y = 5' });
      expect(cb).toHaveBeenCalledTimes(1);
    });
  });

  describe('store subscription', () => {
    let disconnect: () => void;

    beforeEach(() => {
      const storyData = makeStoryData([
        makePassage(1, 'Start', 'Hello'),
        makePassage(2, 'Next', 'Next'),
        makePassage(3, 'End', 'End'),
      ]);
      useStoryStore.getState().init(storyData, { x: 0, y: 0 }, { flag: 0 });
      disconnect = connectTriggersToStore();
    });

    afterEach(() => {
      disconnect();
    });

    it('fires when a story variable changes', () => {
      const cb = vi.fn();
      addTrigger('$x > 0', cb);
      useStoryStore.getState().setVariable('x', 1);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('fires when a transient variable changes', () => {
      const cb = vi.fn();
      addTrigger('%flag > 0', cb);
      useStoryStore.getState().setTransient('flag', 1);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('fires when a temporary variable changes', () => {
      const cb = vi.fn();
      addTrigger('_t > 0', cb);
      useStoryStore.getState().setTemporary('t', 1);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('fires on deleting a temporary or transient variable', () => {
      const cb = vi.fn();
      addTrigger('_t === undefined && %flag === undefined', cb);
      useStoryStore.getState().setTemporary('t', 1);
      useStoryStore.getState().deleteTemporary('t');
      expect(cb).not.toHaveBeenCalled();
      useStoryStore.getState().deleteTransient('flag');
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('re-arms temporary conditions when navigation clears temporaries', () => {
      const cb = vi.fn();
      addTrigger('_t > 0', cb);
      useStoryStore.getState().setTemporary('t', 1);
      expect(cb).toHaveBeenCalledTimes(1);
      useStoryStore.getState().navigate('Next');
      useStoryStore.getState().setTemporary('t', 1);
      expect(cb).toHaveBeenCalledTimes(2);
    });

    it('does not fire when history traversal restores variables', () => {
      const cb = vi.fn();
      useStoryStore.getState().setVariable('x', 1);
      useStoryStore.getState().navigate('Next');
      addTrigger('$x === 0', cb);
      useStoryStore.getState().goBack();
      expect(useStoryStore.getState().variables.x).toBe(0);
      expect(cb).not.toHaveBeenCalled();
      useStoryStore.getState().setVariable('x', 1);
      useStoryStore.getState().setVariable('x', 0);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('runs every watcher on the same edge when one navigates', () => {
      const cb = vi.fn();
      addTrigger('%flag > 0', { goto: 'End', priority: 1 });
      addTrigger('%flag > 0', cb);
      useStoryStore.getState().setTransient('flag', 1);
      expect(useStoryStore.getState().currentPassage).toBe('End');
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('re-checks watchers after a run action mutates state', () => {
      const cb = vi.fn();
      addTrigger('%flag > 0', { run: '$y = 5; _t = 1' });
      addTrigger('$y === 5 && _t === 1', cb);
      useStoryStore.getState().setTransient('flag', 1);
      expect(useStoryStore.getState().variables.y).toBe(5);
      expect(cb).toHaveBeenCalledTimes(1);
    });
  });

  describe('watchers and navigation', () => {
    let disconnect: () => void;
    const store = () => useStoryStore.getState();

    beforeEach(() => {
      resetEmitter();
      sessionStorage.clear();
      const storyData = makeStoryData([
        makePassage(1, 'Start', 'Hello'),
        makePassage(2, 'Cave', 'Cave'),
        makePassage(3, 'Next', 'Next'),
        makePassage(4, 'End', 'End'),
      ]);
      store().init(storyData, { torch: false, n: 0 });
      disconnect = connectTriggersToStore();
    });

    afterEach(() => {
      disconnect();
      resetEmitter();
      clearRuntimeErrors();
    });

    function sessionSnapshots(): unknown[] {
      return loadSession('test')!.history.map((m) => m.variables);
    }

    function historySnapshots(): unknown[] {
      return store().history.map((_, i) => store().getHistoryVariables(i));
    }

    it('records a run action fired by navigation in the entered moment', () => {
      addTrigger("hasVisited('Cave')", { run: '$torch = true' });
      store().navigate('Cave');
      expect(store().variables.torch).toBe(true);
      store().navigate('Next');

      expect(store().getHistoryVariables(1)).toEqual({ torch: true, n: 0 });
      expect(sessionSnapshots()).toEqual(historySnapshots());

      store().goBack();
      expect(store().currentPassage).toBe('Cave');
      expect(store().variables.torch).toBe(true);
    });

    it('fires a goto action after the navigation that triggered it', () => {
      const events: string[] = [];
      emitterOn('afternavigate', (to: unknown) => events.push(to as string));
      addTrigger("hasVisited('Cave')", { goto: 'Next' });
      store().navigate('Cave');

      expect(events).toEqual(['Cave', 'Next']);
      expect(store().currentPassage).toBe('Next');
      expect(store().history.map((m) => m.passage)).toEqual([
        'Start',
        'Cave',
        'Next',
      ]);
      expect(sessionSnapshots()).toEqual(historySnapshots());
    });

    it('fires a goto action after the run actions of the same navigation', () => {
      addTrigger("hasVisited('Cave')", { goto: 'Next', priority: 1 });
      addTrigger("hasVisited('Cave')", { run: '$n = 1' });
      store().navigate('Cave');

      expect(store().currentPassage).toBe('Next');
      expect(store().getHistoryVariables(1)).toEqual({ torch: false, n: 1 });
      expect(sessionSnapshots()).toEqual(historySnapshots());
    });

    it('defers a navigation requested by a watcher callback', () => {
      const events: string[] = [];
      emitterOn('afternavigate', (to: unknown) => events.push(to as string));
      addTrigger("hasVisited('Cave')", () => store().navigate('End'));
      store().navigate('Cave');

      expect(events).toEqual(['Cave', 'End']);
      expect(store().history.map((m) => m.passage)).toEqual([
        'Start',
        'Cave',
        'End',
      ]);
      expect(sessionSnapshots()).toEqual(historySnapshots());
    });

    it.each(['beforenavigate', 'afternavigate'] as const)(
      'drops watcher destinations when %s moves through history',
      (event) => {
        const events: string[] = [];
        emitterOn('afternavigate', (to, _from, kind) => {
          events.push(`${kind}:${to}`);
        });
        emitterOn(event, (to: string) => {
          if (to === 'Next') store().goBack();
        });
        addTrigger("hasVisited('Cave')", { goto: 'Next', priority: 1 });
        addTrigger("hasVisited('Cave')", { goto: 'End' });

        store().navigate('Cave');

        expect(events).toEqual(
          event === 'beforenavigate'
            ? ['navigate:Cave', 'back:Start']
            : ['navigate:Cave', 'navigate:Next', 'back:Cave'],
        );
        expect(store().currentPassage).toBe(
          event === 'beforenavigate' ? 'Start' : 'Cave',
        );
        expect(sessionSnapshots()).toEqual(historySnapshots());
      },
    );

    it('allows the history destination to navigate after a watcher goes back', () => {
      emitterOn('afternavigate', (_to, _from, kind) => {
        if (kind === 'back') store().navigate('End');
      });
      addTrigger("hasVisited('Cave')", { goto: 'Next', priority: 1 });
      addTrigger("hasVisited('Cave')", () => store().goBack());

      store().navigate('Cave');

      expect(store().history.map(({ passage }) => passage)).toEqual([
        'Start',
        'End',
      ]);
      expect(store().currentPassage).toBe('End');
      expect(sessionSnapshots()).toEqual(historySnapshots());
    });

    it('bounds watcher cycles across deferred navigations', () => {
      const historyLimit = store().maxHistory;
      store().setMaxHistory(3);
      let actions = 0;
      const stopCave = addTrigger("currentPassage().name === 'Cave'", () => {
        actions++;
        store().navigate('Next');
      });
      const stopNext = addTrigger("currentPassage().name === 'Next'", {
        goto: 'Cave',
      });

      try {
        store().navigate('Cave');
        expect(actions).toBe(5_000);
        expect(getRuntimeErrors()).toMatchObject([
          { context: 'Watcher chain stopped', count: 1 },
        ]);
        expect(sessionSnapshots()).toEqual(historySnapshots());

        stopCave();
        stopNext();
        addTrigger("currentPassage().name === 'End'", { run: '$n = 1' });
        store().navigate('End');
        expect(store().variables.n).toBe(1);
      } finally {
        store().setMaxHistory(historyLimit);
      }
    });

    it('records run actions for a navigation started by a watcher', () => {
      addTrigger('$n > 0', { goto: 'Cave' });
      addTrigger("hasVisited('Cave')", { run: '$torch = true' });
      store().setVariable('n', 1);

      expect(store().currentPassage).toBe('Cave');
      expect(store().getHistoryVariables(1)).toEqual({ torch: true, n: 1 });
      expect(sessionSnapshots()).toEqual(historySnapshots());
    });

    it('records PRNG pulls of a run action fired by navigation', () => {
      initPRNG('seed', false);
      addTrigger("hasVisited('Cave')", { run: '$n = random()' });
      store().navigate('Cave');
      expect(store().history[1]!.prng?.pull).toBe(getPRNGPull());
      resetPRNG();
    });

    it('does not fire when a load restores variables', () => {
      const cb = vi.fn();
      store().navigate('Cave');
      const payload = store().getSavePayload();
      payload.history[1]!.variables = { torch: true, n: 0 };
      addTrigger('$torch', cb);
      store().loadFromPayload(payload);
      expect(store().variables.torch).toBe(true);
      expect(cb).not.toHaveBeenCalled();
    });

    it('still fires watchers changed later in the destination passage', () => {
      const cb = vi.fn();
      addTrigger('$n > 0', cb);
      store().navigate('Cave');
      expect(cb).not.toHaveBeenCalled();
      store().setVariable('n', 1);
      expect(cb).toHaveBeenCalledTimes(1);
    });
  });

  describe('resetTriggers', () => {
    it('clears dialog queue', () => {
      pushDialog({ passageName: 'A' });
      resetTriggers();
      expect(getDialogRequests()).toHaveLength(0);
    });

    it('closes mounted dialogs on reset', () => {
      const close = vi.fn();
      registerOpenDialog(close);
      resetTriggers();
      expect(close).toHaveBeenCalledTimes(1);
    });

    // Like #233's action IDs: trigger ids restart after a reset, so an
    // unsubscribe from before it must not remove a watcher added since
    it('a stale unsubscribe leaves watchers added after the reset', () => {
      useStoryStore.getState().setVariable('flag', false);
      const stale = addTrigger('$flag', () => {});
      resetTriggers();
      const cb = vi.fn();
      addTrigger('$flag', cb);
      stale();
      useStoryStore.getState().setVariable('flag', true);
      checkTriggers();
      expect(cb).toHaveBeenCalledTimes(1);
    });
  });
});

describe('macro watchers across a restored session', () => {
  const store = () => useStoryStore.getState();

  beforeEach(() => {
    resetTriggers();
    sessionStorage.clear();
    store().init(
      makeStoryData([
        makePassage(1, 'Start', 'Start'),
        makePassage(2, 'Next', 'Next'),
      ]),
      { n: 0, hits: 0 },
    );
  });

  afterEach(() => resetTriggers());

  it('keeps the watchers of earlier passages in saves and the session', () => {
    addMacroTrigger('$n > 0', { run: '$hits += 1', name: 'w' });
    store().navigate('Next');
    const expected = [
      { condition: '$n > 0', options: { run: '$hits += 1', name: 'w' } },
    ];
    expect(loadSession('test')!.watchers).toEqual(expected);
    expect(store().getSavePayload().watchers).toEqual(expected);
  });

  it('registers them again when the session is loaded', () => {
    addMacroTrigger('$n > 0', { run: '$hits += 1', name: 'w' });
    store().navigate('Next');
    const payload = store().getSavePayload();

    resetTriggers(); // a fresh page: no watchers
    store().loadFromPayload(payload);
    expect(savedMacroWatchers()).toEqual(payload.watchers);

    const disconnect = connectTriggersToStore();
    store().setVariable('n', 1);
    disconnect();
    expect(store().variables.hits).toBe(1);
  });

  it('does not bring back a watcher that was removed', () => {
    addMacroTrigger('$n > 0', { run: '$hits += 1', name: 'w' });
    removeTrigger('w');
    store().navigate('Next');
    const payload = store().getSavePayload();
    expect(payload.watchers).toEqual([]);

    addMacroTrigger('$n > 0', { run: '$hits += 1', name: 'w' });
    store().loadFromPayload(payload);
    expect(savedMacroWatchers()).toEqual([]);
  });
});

it('restores a literal watcher after the runtime and story instance are replaced (#545)', () => {
  const story = () =>
    makeStoryData([
      makePassage(1, 'Start', 'Start'),
      makePassage(
        2,
        'Previous',
        '{watch "$n > 0" run "$hits += 1" name "persisted"}',
      ),
    ]);
  resetTriggers();
  const store = () => useStoryStore.getState();
  store().init(story(), { n: 0, hits: 0 });
  addMacroTrigger('$n > 0', { run: '$hits += 1', name: 'persisted' });
  const payload = store().getSavePayload();
  resetTriggers();
  // A new story instance has no remembered runtime watcher definitions.
  store().init(story(), { n: 0, hits: 0 });
  store().loadFromPayload(payload);
  expect(savedMacroWatchers()).toHaveLength(1);
  const disconnect = connectTriggersToStore();
  store().setVariable('n', 1);
  expect(store().variables.hits).toBe(1);
  disconnect();
  resetTriggers();
});
