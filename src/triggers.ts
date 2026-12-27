import { tokenizeMarkup } from './markup/parse';
import { parseMacroArgs } from './components/macros/macro-args';
import { WATCH_PARAMETERS } from './watch-parameters';
import type { StoryData } from './parser';
import { evaluate } from './expression';
import { executeMutation, readState } from './execute-mutation';
import { useStoryStore } from './store';
import { getRenderedNavigationId } from './passage-render-state';
import { createListeners } from './utils/listeners';
import { showRuntimeError } from './runtime-errors';

export interface WatchOptions {
  goto?: string;
  dialog?: string;
  run?: string;
  once?: boolean;
  name?: string;
  priority?: number;
}

export interface QueuedDialog {
  passageName: string;
  panelClass?: string;
  showCloseButton?: boolean;
  dismissible?: boolean;
}

let registrations = 0;

interface Trigger {
  order: number;
  name?: string;
  condition: string;
  callback?: () => void;
  options?: WatchOptions;
  lastResult: boolean;
  priority: number;
  /** Identity of a {watch} macro's watcher (see addMacroTrigger). */
  macroKey?: string;
}

let triggers: Trigger[] = [];
let checking = false;
let watcherBudget: { remaining: number } | undefined;

/** A condition's value in program order (see readState). */
function evalCondition(condition: string): boolean {
  const state = readState();
  try {
    return !!evaluate(
      condition,
      state.variables,
      state.temporary,
      {},
      state.transient,
    );
  } catch {
    return false;
  }
}

function registerTrigger(
  condition: string,
  callbackOrOptions: (() => void) | WatchOptions,
  macroKey?: string,
): () => void {
  const isCallback = typeof callbackOrOptions === 'function';
  const options = isCallback ? undefined : callbackOrOptions;
  const callback = isCallback ? callbackOrOptions : undefined;

  const trigger: Trigger = {
    order: registrations++,
    name: options?.name,
    condition,
    callback,
    options,
    lastResult: evalCondition(condition),
    priority: options?.priority ?? 0,
    macroKey,
  };

  triggers.push(trigger);
  triggers.sort((a, b) => b.priority - a.priority);

  // By identity: an unsubscribe kept across a restart (resetTriggers) must
  // not remove a watcher added since
  return () => {
    triggers = triggers.filter((t) => t !== trigger);
  };
}

export function addTrigger(
  condition: string,
  callbackOrOptions: (() => void) | WatchOptions,
): () => void {
  return registerTrigger(condition, callbackOrOptions);
}

/**
 * Register the watcher of a {watch} macro. Watchers outlive the passage
 * that declared them, and that passage mounts its macros again on every
 * visit (and on re-renders that remount them), so an identical watcher
 * (same condition and options) that is still registered is kept instead
 * of being added a second time.
 */
export function addMacroTrigger(
  condition: string,
  options: WatchOptions,
): void {
  const macroKey = watcherKey(condition, options);
  const story = useStoryStore.getState().storyData;
  if (story) trustedWatchers(story).add(macroKey);
  if (triggers.some((t) => t.macroKey === macroKey)) return;
  registerTrigger(condition, options, macroKey);
}

/** A {watch} macro's watcher as a save and the session hold it. */
export interface SavedWatcher {
  condition: string;
  options: WatchOptions;
}

// A passage replays its entry variables on load. Watchers removed by its
// initial render must replay too; removals after player actions stay removed.
let macroRenderDepth = 0;
let entryRenderDepth = 0;
let replayNavigation = -1;
const replayRemoved = new Map<
  string,
  { watcher: SavedWatcher; order: number }
>();

/** Entry lifecycle callbacks and deferred initial passage subtrees replay on load. */
export function duringEntryRender<T>(render: () => T): T {
  entryRenderDepth++;
  try {
    return render();
  } finally {
    entryRenderDepth--;
  }
}

function isEntryRender(): boolean {
  return (
    entryRenderDepth > 0 ||
    (macroRenderDepth > 0 &&
      getRenderedNavigationId() !== useStoryStore.getState().navigationId)
  );
}

export function duringMacroRender<T>(render: () => T): T {
  macroRenderDepth++;
  try {
    return render();
  } finally {
    macroRenderDepth--;
  }
}

/** Forget replay removals whose effects have become part of a recorded entry. */
export function clearReplayWatchers(): void {
  replayRemoved.clear();
}

function replayRemovals() {
  const navigation = useStoryStore.getState().navigationId;
  if (navigation !== replayNavigation) {
    replayRemoved.clear();
    replayNavigation = navigation;
  }
  return replayRemoved;
}

function rememberRemoval(trigger: Trigger): void {
  const removed = replayRemovals();
  if (!trigger.macroKey || !trigger.options) return;
  if (isEntryRender()) {
    // A once watcher may be re-declared and consumed again in this entry.
    // Replay begins with its first registration, before surviving peers.
    if (removed.has(trigger.macroKey)) return;
    removed.set(trigger.macroKey, {
      watcher: {
        condition: trigger.condition,
        options: { ...trigger.options },
      },
      order: trigger.order,
    });
  } else {
    removed.delete(trigger.macroKey);
  }
}

/** Entry-render removals plus still active watchers, absent when none need replay. */
export function savedReplayWatchers(): SavedWatcher[] | undefined {
  const removed = replayRemovals();
  if (!removed.size) return undefined;
  const all = new Map(removed);
  for (const trigger of triggers) {
    if (!trigger.macroKey || !trigger.options || all.has(trigger.macroKey))
      continue;
    all.set(trigger.macroKey, {
      watcher: {
        condition: trigger.condition,
        options: { ...trigger.options },
      },
      order: trigger.order,
    });
  }
  return [...all.values()]
    .sort((a, b) => a.order - b.order)
    .map(({ watcher }) => watcher);
}

/** Canonical identity includes every option, so an imported action cannot change it. */
function watcherKey(condition: string, options: WatchOptions): string {
  const sorted = Object.fromEntries(
    Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return JSON.stringify([condition, sorted]);
}

// Definitions belong to this story, not a slot or the active trigger list.
// Remember dynamically registered definitions through unwatch/restart too.
const definitions = new WeakMap<StoryData, Set<string>>();

function trustedWatchers(story: StoryData): Set<string> {
  let known = definitions.get(story);
  if (known) return known;
  known = new Set();
  definitions.set(story, known);
  for (const passage of story.passages.values()) {
    try {
      for (const token of tokenizeMarkup(passage.content)) {
        if (
          token.type !== 'macro' ||
          token.isClose ||
          token.name.toLowerCase() !== 'watch'
        )
          continue;
        const { condition, options } = parseMacroArgs(
          token.rawArgs,
          WATCH_PARAMETERS,
        );
        if (typeof condition === 'string')
          known.add(watcherKey(condition, options));
      }
    } catch {
      // Script passages and malformed markup are not watcher declarations.
    }
  }
  return known;
}

/** Validate all saved definitions before evaluating any of them or replacing state. */
export function assertTrustedWatchers(watchers: readonly SavedWatcher[]): void {
  if (!watchers.length) return;
  const story = useStoryStore.getState().storyData;
  const known = story && trustedWatchers(story);
  for (const { condition, options } of watchers) {
    if (!known?.has(watcherKey(condition, options))) {
      throw new Error(
        'Invalid save data: watcher is not defined by this story',
      );
    }
  }
}

/**
 * The {watch} macro watchers now registered, for a save or the session:
 * watchers outlive the passage that declared them, so a game restored
 * where it stopped needs the ones its earlier passages registered (and
 * not the ones {unwatch} or `once` removed).
 */
export function savedMacroWatchers(): SavedWatcher[] {
  return triggers
    .filter((t) => t.macroKey !== undefined && t.options)
    .map((t) => ({ condition: t.condition, options: { ...t.options } }));
}

/**
 * The {watch} macros of the story interface that are mounted, and how many
 * interfaces are: the interface mounts once the game has started, so a save
 * made earlier (in StoryInit) holds none of its watchers.
 */
const interfaceWatches = new Set<SavedWatcher>();
let interfacesMounted = 0;

/** Record a mounted interface {watch}; call the result when it unmounts. */
export function declareInterfaceWatch(
  condition: string,
  options: WatchOptions,
): () => void {
  const declared: SavedWatcher = { condition, options };
  interfaceWatches.add(declared);
  return () => {
    interfaceWatches.delete(declared);
  };
}

/** Record a mounted story interface; call the result when it unmounts. */
export function declareInterfaceMounted(): () => void {
  interfacesMounted++;
  return () => {
    interfacesMounted--;
  };
}

/**
 * Whether the story interface has mounted, so that its watchers are among
 * `savedMacroWatchers()`: a save records it (see restoreMacroWatchers).
 */
export function interfaceMounted(): boolean {
  return interfacesMounted > 0;
}

/**
 * Make the {watch} macro watchers those of a loaded game: the ones of
 * `watchers` replace the registered ones (watchers added by Story.watch
 * code stay). The passage shown mounts its own {watch} macros again. A save
 * made before the story interface mounted (`interfaceSaved` false) cannot
 * hold its watchers, so the ones of the mounted interface stay; in a later
 * save a missing one was removed by `once` or {unwatch}, and stays so.
 */
export function restoreMacroWatchers(
  watchers: readonly SavedWatcher[],
  interfaceSaved?: boolean,
): void {
  assertTrustedWatchers(watchers);
  triggers = triggers.filter((t) => t.macroKey === undefined);
  for (const { condition, options } of watchers) {
    addMacroTrigger(condition, options);
  }
  if (interfaceSaved !== false) return;
  for (const { condition, options } of interfaceWatches) {
    addMacroTrigger(condition, options);
  }
}

export function removeTrigger(name: string): void {
  for (const trigger of triggers) {
    if (trigger.name === name) rememberRemoval(trigger);
  }
  // An explicit later unwatch also removes a consumed entry watcher.
  if (!isEntryRender()) {
    for (const [key, { watcher }] of replayRemovals()) {
      if (watcher.options.name === name) replayRemoved.delete(key);
    }
  }
  triggers = triggers.filter((t) => t.name !== name);
}

function fireTrigger(trigger: Trigger): void {
  const { callback, options } = trigger;

  if (callback) {
    callback();
    return;
  }

  if (!options) return;

  if (options.run) {
    // Store state is frozen; go through the mutation pipeline so the run
    // action works on clones and its changes are committed to the store.
    try {
      executeMutation(options.run, {}, () => {});
    } catch (err) {
      console.error(
        `spindle: Error in watch run action for "${trigger.condition}":`,
        err,
      );
    }
  }

  if (options.dialog) {
    pushDialog({ passageName: options.dialog });
  }

  if (options.goto) {
    // A watcher fired by a Story.set in running code navigates after that
    // code's writes so far, so they are part of the moment it leaves (the
    // store commits them first).
    useStoryStore.getState().navigate(options.goto);
  }
}

// Bound the work of a cycle, including watcher checks inside its navigation.
const MAX_WATCHER_ACTIONS = 10_000;

function runCheckLoop(check: { remaining: number }): void {
  if (check.remaining < 0) {
    // A deferred navigation can still complete after its watchers ran out
    // of actions. Use its final state as the baseline for the next update.
    reinitTriggerState();
    return;
  }
  while (check.remaining >= 0) {
    let anyFired = false;

    // Snapshot triggers list — firing may remove `once` triggers
    const registered = triggers;
    for (const trigger of [...registered]) {
      // Skip if removed during this cycle
      if (triggers !== registered && !triggers.includes(trigger)) continue;

      const result = evalCondition(trigger.condition);
      const wasFalse = !trigger.lastResult;
      trigger.lastResult = result;

      if (result && wasFalse) {
        if (--check.remaining < 0) {
          reinitTriggerState();
          showRuntimeError(
            'Watcher chain stopped',
            `More than ${MAX_WATCHER_ACTIONS} watcher actions ran in one update. Check for a cycle.`,
          );
          return;
        }
        anyFired = true;

        if (trigger.options?.once) {
          rememberRemoval(trigger);
          triggers = triggers.filter((t) => t !== trigger);
        }

        fireTrigger(trigger);
        if (check.remaining < 0) return;
      }
    }

    if (!anyFired) break;
  }
}

export function checkTriggers(): void {
  if (!checking) checkWithBudget();
}

/** Keep the action limit across the navigations a watcher requests. */
export function withWatcherBudget(
  run: (budget: { remaining: number }) => void,
): void {
  if (watcherBudget) {
    run(watcherBudget);
    return;
  }
  watcherBudget = { remaining: MAX_WATCHER_ACTIONS };
  try {
    run(watcherBudget);
  } finally {
    watcherBudget = undefined;
  }
}

function checkWithBudget(): void {
  const wasChecking = checking;
  checking = true;
  try {
    withWatcherBudget(runCheckLoop);
  } finally {
    checking = wasChecking;
  }
}

/** Number of live connectTriggersToStore() subscriptions. */
let connections = 0;

/**
 * Check watchers against a navigation that navigate() has just completed.
 * Called by the store before it records the entered moment, so run actions
 * become part of that moment. Runs even when the navigation itself came
 * from a watcher (a check already in progress), since that check started
 * before the navigation and cannot see it.
 */
export function checkTriggersOnNavigation(): void {
  if (connections > 0) checkWithBudget();
}

/**
 * Re-evaluate watchers whenever a namespace their conditions can read
 * ($variables, _temporary, %transient) or the render counts change. Navigation is left to the
 * store: navigate() checks watchers once the new moment is complete
 * (checkTriggersOnNavigation), while history traversal and loads
 * reinitialize watcher state instead of firing.
 */
export function connectTriggersToStore(): () => void {
  let prev = useStoryStore.getState();
  connections++;
  const unsubscribe = useStoryStore.subscribe((state) => {
    const before = prev;
    // Update before checking: run/goto actions re-enter this listener.
    prev = state;

    if (state.navigationId !== before.navigationId) return;

    if (
      state.variables === before.variables &&
      state.temporary === before.temporary &&
      state.transient === before.transient &&
      // hasRendered() / rendered() read the counts an {include} bumps
      state.renderCounts === before.renderCounts
    ) {
      return;
    }

    checkTriggers();
  });

  let connected = true;
  return () => {
    if (!connected) return;
    connected = false;
    connections--;
    unsubscribe();
  };
}

export function reinitTriggerState(): void {
  for (const trigger of triggers) {
    trigger.lastResult = evalCondition(trigger.condition);
  }
}

/**
 * Forget every watcher and close every dialog on display, whoever opened it
 * (restart): a `{dialog}` or menubar dialog of the story interface, which
 * stays mounted, would otherwise stay open over the new game (#397).
 */
export function resetTriggers(): void {
  triggers = [];
  replayRemoved.clear();
  resets++;
  closeAllOpenDialogs();
  resetListeners.notify();
}

let resets = 0;
const resetListeners = createListeners();

/** How many times resetTriggers has forgotten every watcher. */
export function triggerResets(): number {
  return resets;
}

/**
 * Call `listener` after each resetTriggers (a restart): a {watch} that stays
 * mounted, in the story interface, registers its watcher again (#402).
 */
export const subscribeTriggerResets = resetListeners.subscribe;

export interface DialogRequest {
  id: number;
  options: QueuedDialog;
}

interface OpenDialog {
  request?: DialogRequest;
  close?: () => void;
  panel?: Element | null;
}

// Hosted dialogs take their stack position when requested. Other dialogs
// (such as a menubar panel) enter the same stack when they mount.
const openDialogs: OpenDialog[] = [];
const dialogListeners = createListeners();
let dialogRequests: readonly DialogRequest[] = [];
let nextDialogId = 0;

export const subscribeTriggerDialogs = dialogListeners.subscribe;

export function getDialogRequests(): readonly DialogRequest[] {
  return dialogRequests;
}

function updateDialogRequests(): void {
  dialogRequests = openDialogs.flatMap(({ request }) =>
    request ? [request] : [],
  );
  dialogListeners.notify();
}

export function pushDialog(options: QueuedDialog): void {
  openDialogs.push({ request: { id: nextDialogId++, options } });
  updateDialogRequests();
}

function removeDialog(entry: OpenDialog): void {
  const index = openDialogs.lastIndexOf(entry);
  if (index < 0) return;
  openDialogs.splice(index, 1);
  if (entry.request) updateDialogRequests();
}

/**
 * Register a displayed dialog, as the function that closes it (its
 * DialogCloseContext value) and its panel element; returns the function
 * that unregisters it.
 */
export function registerOpenDialog(
  close: () => void,
  panel: Element | null = null,
  request?: DialogRequest,
): () => void {
  const entry = request
    ? openDialogs.find((dialog) => dialog.request === request)
    : {};
  if (!entry) return () => {};
  entry.close = close;
  entry.panel = panel;
  if (!request) openDialogs.push(entry);
  return () => removeDialog(entry);
}

/** The close function of the topmost dialog, or undefined when none is open. */
export function innermostOpenDialog(): (() => void) | undefined {
  for (let i = openDialogs.length - 1; i >= 0; i--) {
    const close = openDialogs[i]!.close;
    if (close) return close;
  }
  return undefined;
}

/** The panels of the dialogs on display, in opening order (innermost last). */
export function openDialogPanels(): Element[] {
  return openDialogs.flatMap((d) => (d.panel ? [d.panel] : []));
}

/** Close the topmost dialog. */
function closeDialog(entry: OpenDialog): void {
  // Advance immediately: two synchronous closes happen before the dialogs'
  // unmount cleanups, and must close two different entries.
  removeDialog(entry);
  entry.close?.();
}

export function closeCurrentDialog(): void {
  const top = openDialogs[openDialogs.length - 1];
  if (top) closeDialog(top);
}

export function closeAllOpenDialogs(): void {
  for (const dialog of [...openDialogs].reverse()) closeDialog(dialog);
}

export function isDialogShowing(): boolean {
  return innermostOpenDialog() !== undefined;
}
