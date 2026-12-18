import {
  isReaderVisible,
  type DetailsSummaries,
} from './utils/element-visibility';
import { isFullyRevealed, type TypePrefixes } from './utils/type-reveal';
import { readOnlyValue } from './execute-mutation';
import { emit } from './event-emitter';
import {
  checkFields,
  checkObject,
  isBoolean,
  isString,
  type Fail,
  type FieldCheck,
} from './utils/field-checks';

export type ActionType =
  | 'link'
  | 'button'
  | 'cycle'
  | 'textbox'
  | 'numberbox'
  | 'textarea'
  | 'checkbox'
  | 'radiobutton'
  | 'listbox'
  | 'back'
  | 'forward'
  | 'restart'
  | 'save'
  | 'load'
  | 'dialog'
  | 'open-dialog'
  | 'close-dialog';

export interface StoryAction {
  id: string;
  type: ActionType;
  label: string;
  target?: string;
  variable?: string;
  options?: string[];
  value?: unknown;
  disabled?: boolean;
  /**
   * What the control does. An action that finishes later (QuickSave and
   * QuickLoad wait for storage) returns a promise that settles when it has
   * finished; `Story.performAction()` passes it on and
   * `Story.waitForActions()` waits for it (#504).
   */
  perform: (value?: unknown) => void | Promise<void>;
}

/** The fields of a StoryAction that are left out when unset. */
export const OPTIONAL_ACTION_FIELDS = [
  'target',
  'variable',
  'options',
  'value',
  'disabled',
] as const;

export interface ActionMatcher extends Partial<
  Pick<StoryAction, 'id' | 'target' | 'variable' | 'label'>
> {
  type?: string;
  /** `true` matches only disabled actions, `false` only enabled ones. */
  disabled?: boolean;
}

/** The matcher fields compared with the action field of the same name. */
const MATCHED_FIELDS = ['id', 'type', 'target', 'variable', 'label'] as const;

/**
 * Whether an action satisfies every field the matcher sets. Unset matcher
 * fields match anything.
 */
export function actionMatches(
  action: Omit<StoryAction, 'perform'>,
  matcher: ActionMatcher,
): boolean {
  return (
    MATCHED_FIELDS.every(
      (field) =>
        matcher[field] === undefined || action[field] === matcher[field],
    ) &&
    // An action that does not set `disabled` is enabled
    (matcher.disabled === undefined || !!action.disabled === matcher.disabled)
  );
}

const MATCHER_FIELDS: Record<string, [FieldCheck, string]> = {
  type: [isString, 'a string'],
  id: [isString, 'a string'],
  target: [isString, 'a string'],
  variable: [isString, 'a string'],
  label: [isString, 'a string'],
  disabled: [isBoolean, 'true or false'],
};

/**
 * A copy of `value` as an ActionMatcher, or `fail` naming `what` when it is not an
 * object of matcher fields with the right types. The automation YAML and
 * Story.setObservedActions() take matchers from authors.
 */
export function checkActionMatcher(
  value: unknown,
  what: string,
  fail: Fail,
): ActionMatcher {
  const matcher = checkObject(value, what, Object.keys(MATCHER_FIELDS), fail);
  checkFields(matcher, what, MATCHER_FIELDS, fail);
  // A copy: the author's object may change after it was checked
  return { ...matcher } as ActionMatcher;
}

/** A mounted control's hold on its action ID. */
export interface ActionRegistration {
  /**
   * Replace what the action exposes, in place: one `actionsChanged`
   * notification, and it keeps its position in getActions().
   */
  update(action: StoryAction): void;
  /** Remove this registration, and nothing that has taken its ID since. */
  unregister(): void;
}

interface Entry {
  action: StoryAction;
  /** The dialog the control renders in (its close function), if any. */
  dialog: (() => void) | null;
  /** Its panel ref stays live across DOM commits without re-registering. */
  panel: { readonly current: Element | null } | null;
  element: { readonly current: Element | null } | null;
}

/**
 * The registrations holding each ID, oldest first; the newest is the one
 * listed. Generated IDs don't collide, but author IDs can, and one control's
 * cleanup must not remove another control holding the same ID (#233).
 */
const actions = new Map<string, Entry[]>();
const idCounters = new Map<string, number>();
/**
 * IDs handed out and not yet registered, or registered: a control registers
 * in a layout effect, after every control of the same render has allocated its
 * ID, so the registry alone can't tell that "link:Room:2" is taken (#486).
 * Released when the last registration of an ID goes.
 */
const reserved = new Set<string>();

/**
 * The counters reset on every navigation, so a passage's controls get the
 * same IDs each time it is shown. Controls that stay mounted across
 * navigations (e.g. in StoryInterface) keep theirs, so allocation skips every
 * ID still registered (#233) and every one allocated but not registered yet
 * (#486).
 */
export function generateActionId(
  type: ActionType,
  key: string,
  authorId?: string,
): string {
  if (authorId) {
    reserved.add(authorId);
    return authorId;
  }

  const base = `${type}:${key}`;
  let count = idCounters.get(base) ?? 0;
  let id: string;
  do {
    count++;
    id = count === 1 ? base : `${base}:${count}`;
  } while (actions.has(id) || reserved.has(id));
  idCounters.set(base, count);
  reserved.add(id);
  return id;
}

/**
 * Register `action`, of a control rendered in the dialog `dialog` (the
 * dialog's DialogCloseContext value), or outside any when null.
 */
export function registerAction(
  action: StoryAction,
  dialog: (() => void) | null = null,
  panel: Entry['panel'] = null,
  element: Entry['element'] = null,
): ActionRegistration {
  const id = action.id;
  const entry: Entry = { action, dialog, panel, element };
  const entries = actions.get(id);
  if (entries) {
    console.warn(
      `spindle: two mounted controls share the action ID "${id}"; ` +
        'Story.getActions() lists only the newer one.',
    );
    entries.push(entry);
  } else {
    actions.set(id, [entry]);
  }
  notify();

  return {
    update(next) {
      const current = actions.get(id);
      if (!current?.includes(entry)) return;
      entry.action = next;
      // An older registration of a shared ID isn't listed
      if (current[current.length - 1] === entry) notify();
    },
    unregister() {
      const current = actions.get(id);
      const index = current ? current.indexOf(entry) : -1;
      if (!current || index === -1) return;
      current.splice(index, 1);
      if (current.length === 0) {
        actions.delete(id);
        reserved.delete(id);
      }
      if (index === current.length) notify(); // it was the listed one
    },
  };
}

/** The promises of the performed actions that have not settled yet. */
const running = new Set<Promise<void>>();

/**
 * Perform an action, as `Story.performAction()` does. One that returns a
 * promise is tracked until it settles, for `settleRunningActions()`, and the
 * promise is returned for the caller to await (its rejection stays the
 * caller's to handle).
 */
export function performRegisteredAction(
  action: StoryAction,
  value?: unknown,
): void | Promise<void> {
  const result = action.perform(value);
  if (!result || typeof result.then !== 'function') return result;

  const done = () => void running.delete(result);
  running.add(result);
  result.then(done, done);
  return result.then((v) => v);
}

/** Wait until every performed action has finished, whether or not it failed. */
export async function settleRunningActions(): Promise<void> {
  // An action can perform another while it finishes
  while (running.size > 0) {
    await Promise.allSettled(running);
  }
}

export function getActions(): StoryAction[] {
  return readOnlyValue(Array.from(actions.values(), listed));
}

/**
 * The actions of the controls rendered in the dialog `dialog` (its close
 * function, see registerAction), its nested dialogs' left out.
 */
export function getDialogActions(dialog: () => void): StoryAction[] {
  return readOnlyValue(
    Array.from(actions.values())
      .map((entries) => entries[entries.length - 1]!)
      .filter((entry) => entry.dialog === dialog)
      .map((entry) => effectiveAction(entry.action)),
  );
}

export function getAction(id: string): StoryAction | undefined {
  const entries = actions.get(id);
  return entries && readOnlyValue(listed(entries));
}

function listed(entries: Entry[]): StoryAction {
  return effectiveAction(entries[entries.length - 1]!.action);
}

/** The live control for an action; author IDs need no selector escaping. */
function actionElements(id: string): Element[] {
  if (typeof document === 'undefined') return [];
  const entries = actions.get(id);
  const entry = entries?.[entries.length - 1];
  if (entry?.element) {
    const control = entry.element.current;
    return control ? [control] : [];
  }
  const panel = entry?.panel?.current ?? null;
  return [...(panel ?? document).querySelectorAll('[data-action]')].filter(
    (el) =>
      el.getAttribute('data-action') === id &&
      el.closest('.dialog-panel') === panel,
  );
}

/** Effective native disability, including disabled fieldsets and legends. */
function effectiveAction(action: StoryAction): StoryAction {
  const controls = actionElements(action.id);
  return !action.disabled && controls.some((el) => el.matches(':disabled'))
    ? { ...action, disabled: true }
    : action;
}

/** Whether any connected instance of this action is visible to a reader. */
export function isActionVisible(
  action: StoryAction,
  summaries?: DetailsSummaries,
  prefixes: TypePrefixes = new WeakMap(),
): boolean {
  const elements = actionElements(action.id);
  // Older custom actions need not associate a DOM control. Keep those
  // registrations available; built-ins and associated custom controls are
  // filtered against the live DOM.
  return (
    elements.length === 0 ||
    elements.some(
      (el) => isReaderVisible(el, summaries) && isFullyRevealed(el, prefixes),
    )
  );
}

export function clearActions(): void {
  actions.clear();
  reserved.clear();
  notify();
}

export function resetIdCounters(): void {
  idCounters.clear();
  // Only what is registered stays taken; the rest was never mounted
  for (const id of reserved) if (!actions.has(id)) reserved.delete(id);
}

function notify(): void {
  emit('actionsChanged');
}
