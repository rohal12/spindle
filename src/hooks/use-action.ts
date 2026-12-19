import { createContext } from 'preact';
import { useCallback, useContext, useLayoutEffect, useRef } from 'preact/hooks';
import { h, type ComponentChildren } from 'preact';
import {
  registerAction,
  generateActionId,
  reclaimActionId,
  OPTIONAL_ACTION_FIELDS,
  type ActionRegistration,
  type StoryAction,
} from '../action-registry';
import {
  DialogCloseContext,
  DialogPanelContext,
} from '../components/dialog-close-context';

/** The action to register, and what its ID is generated from. */
export interface UseActionOptions extends Omit<StoryAction, 'id'> {
  key: string;
  authorId?: string;
  /** Skip registration while this component has no rendered control. */
  omit?: boolean;
  /** The exact DOM control, including when authored action IDs collide. */
  element?: { readonly current: Element | null };
}

interface ControlAction {
  id: string;
  ref: (element: Element | null) => void;
}

/** Register a built-in control with its own stable DOM association. */
export function useControlAction(opts: UseActionOptions): ControlAction {
  const element = useRef<Element | null>(null);
  const ref = useCallback((value: Element | null) => {
    element.current = value;
  }, []);
  return { id: useAction({ ...opts, element }), ref };
}

/** Associate a macro control's authored attributes with its runtime action. */
export function actionAttributes(
  action: ControlAction,
  control: { id?: string; cls?: string },
): {
  id?: string;
  class?: string;
  'data-action'?: string;
  ref: ControlAction['ref'];
} {
  return {
    id: control.id,
    class: control.cls,
    'data-action': action.id || undefined,
    ref: action.ref,
  };
}

/** Render a native macro button with its registered action and label. */
export function renderActionButton(
  action: ControlAction,
  control: { id?: string; cls?: string },
  onClick: () => void,
  label: ComponentChildren,
) {
  return h(
    'button',
    { type: 'button', ...actionAttributes(action, control), onClick },
    label,
  );
}

/**
 * While true, controls rendered underneath do not register actions or reserve
 * IDs. Used for display-only content mounted off-screen, so it never shows up
 * in `getActions()` or shifts the IDs of the visible passage's controls.
 */
export const ActionsDisabledContext = createContext(false);

export function useAction(opts: UseActionOptions): string {
  const contextDisabled = useContext(ActionsDisabledContext);
  const disabled = contextDisabled || opts.omit === true;
  // The dialog the control renders in, for observe() to scope by
  const dialog = useContext(DialogCloseContext);
  const panel = useContext(DialogPanelContext);
  const idRef = useRef<string>('');
  const performRef = useRef(opts.perform);
  performRef.current = opts.perform;

  const authorId = opts.authorId || undefined;
  const lastAuthorId = useRef<string | undefined>(undefined);
  const omitted = useRef(false);
  if (!disabled) {
    if (
      !idRef.current ||
      lastAuthorId.current !== authorId ||
      (omitted.current && !authorId && !reclaimActionId(idRef.current))
    ) {
      idRef.current = generateActionId(opts.type, opts.key, authorId);
      lastAuthorId.current = authorId;
    }
    omitted.current = false;
  }

  const id = idRef.current;

  const buildAction = (): StoryAction => {
    const action: StoryAction = {
      id,
      type: opts.type,
      label: opts.label,
      perform: (...args) => performRef.current(...args),
    };
    for (const field of OPTIONAL_ACTION_FIELDS) {
      if (opts[field] !== undefined)
        Object.assign(action, { [field]: opts[field] });
    }
    return action;
  };

  // Registered for the component's lifetime. Unregistering removes only this
  // registration, never another control's holding the same ID (#233).
  const registration = useRef<ActionRegistration | null>(null);
  // Set when the registration below is new in this commit: it is current
  const fresh = useRef(false);
  useLayoutEffect(() => {
    omitted.current = disabled;
    if (disabled) return;
    const own = registerAction(buildAction(), dialog, panel, opts.element);
    registration.current = own;
    fresh.current = true;
    return () => own.unregister();
  }, [id, disabled, dialog, panel, opts.element]);

  // When what the action exposes changes (e.g. an input's value), replace it
  // in place: one `actionsChanged` notification, and it keeps its position in
  // getActions(). Unregistering and registering again would notify twice and
  // move it to the end. Its dependencies include the registration's, so it
  // runs in every commit that registers and clears `fresh` there.
  useLayoutEffect(() => {
    if (disabled) return;
    if (fresh.current) {
      fresh.current = false;
      return;
    }
    registration.current?.update(buildAction());
  }, [
    id,
    disabled,
    dialog,
    panel,
    opts.element,
    opts.type,
    opts.label,
    opts.target,
    opts.variable,
    opts.disabled,
    opts.value,
    JSON.stringify(opts.options),
  ]);

  // A control that registers nothing has no ID (the flag may have turned
  // true after it was generated)
  return disabled ? '' : id;
}
