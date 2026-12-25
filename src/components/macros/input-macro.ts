import { h } from 'preact';
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { defineMacro, type MacroContext } from '../../define-macro';
import { useStoryStore } from '../../store';
import { subscribeVariableWrites } from '../../utils/variable-writes';
import { batchControlValues } from '../../utils/control-bindings';
import { headlessResetEvents } from '../../utils/form-reset-events';
import {
  actionAttributes,
  useControlAction,
  type UseActionOptions,
} from '../../hooks/use-action';
import { display } from './display';

/** The story variable a `storeVar` macro binds: its first parameter. */
export const VARIABLE_PARAMETER = {
  name: 'variable',
  type: 'variable',
  required: true,
} as const;

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

interface ResetReader {
  element: FormControl;
  prepare: () => {
    capture: (control: FormControl) => () => void;
    off: () => void;
  };
}
const formResets = new WeakMap<
  HTMLFormElement,
  {
    readers: Set<ResetReader>;
    reset: (event: Event) => void;
    capture: () => void;
    view: Window | null;
  }
>();

const pendingResets: (() => void)[] = [];
const observedResetPrototypes = new WeakSet<HTMLFormElement>();
const scriptedResets = new WeakSet<HTMLFormElement>();

/** Capture the native values before the calling script can edit them. */
function captureScriptedReset(form: HTMLFormElement, activate: () => void) {
  const outermost = !scriptedResets.has(form);
  scriptedResets.add(form);
  try {
    activate();
    // A click handler can finish its own reset before the click returns.
    formResets.get(form)?.capture();
  } finally {
    if (outermost) scriptedResets.delete(form);
  }
}

function observeResetActivation(
  view: (Window & typeof globalThis) | null,
): void {
  const form = (view?.HTMLFormElement ?? HTMLFormElement).prototype;
  if (observedResetPrototypes.has(form)) return;
  observedResetPrototypes.add(form);
  const reset = form.reset;
  form.reset = function () {
    captureScriptedReset(this, () => reset.call(this));
  };
  const element = (view?.HTMLElement ?? HTMLElement).prototype;
  const click = element.click;
  element.click = function () {
    if (this.localName === 'button' || this.localName === 'input') {
      const { form, type } = this as HTMLButtonElement | HTMLInputElement;
      if (type === 'reset' && form && formResets.has(form)) {
        return captureScriptedReset(form, () => click.call(this));
      }
    }
    click.call(this);
  };
}

/** Apply native resets in dispatch order, in one binding transaction. */
function queueFormReset(restore: () => void): void {
  if (pendingResets.length === 0) {
    // Trusted reset events can run microtasks before their default action.
    // A task sees the native values and the final cancellation state.
    setTimeout(() => {
      const resets = pendingResets.splice(0);
      batchControlValues(() => {
        for (const reset of resets) reset();
      });
    }, 0);
  }
  pendingResets.push(restore);
}

/** Read every reset value before any binding write can trigger a rerender. */
function subscribeFormReset(
  form: HTMLFormElement,
  read: ResetReader,
): () => void {
  let subscription = formResets.get(form);
  if (!subscription) {
    const readers = new Set<ResetReader>();
    const view = form.ownerDocument.defaultView;
    let previous: (() => void) | undefined;
    const reset = (event: Event) => {
      if (
        event.target !== form ||
        !(event.isTrusted || headlessResetEvents.has(event))
      )
        return;
      // Start before document and form capture handlers can write bindings.
      // A detached form has no window in its reset event path.
      if (
        event.currentTarget === form &&
        view &&
        event.composedPath().includes(view)
      )
        return;
      // Finish reading the previous default action before another reset of
      // this form can replace its values in the same task.
      previous?.();
      const pending = Array.from(readers, ({ element, prepare }) => ({
        element,
        ...prepare(),
      }));
      const path = scriptedResets.has(form) ? [] : event.composedPath();
      const end = path[path.length - 1];
      let defaults: FormControl[] | undefined;
      const snapshotDefaults = (current: Event) => {
        if (
          current !== event ||
          (current.currentTarget !== end && !current.cancelBubble) ||
          current.defaultPrevented
        )
          return;
        // A reset button can finish inside a script that immediately edits
        // the controls again. Use the defaults in effect during the event.
        const snapshot = form.ownerDocument.createElement('form');
        defaults = pending.map(({ element }) => {
          const clone = element.cloneNode(true) as FormControl;
          clone.removeAttribute('form');
          snapshot.appendChild(clone);
          return clone;
        });
        snapshot.reset();
      };
      for (const target of path)
        target.addEventListener('reset', snapshotDefaults);
      let commits: (() => void)[] = [];
      const capture = () => {
        if (previous !== capture || event.eventPhase !== 0) return;
        previous = undefined;
        if (!event.defaultPrevented)
          commits = pending.map(({ element, capture }, index) =>
            capture(defaults?.[index] ?? element),
          );
      };
      previous = capture;
      queueFormReset(() => {
        for (const target of path)
          target.removeEventListener('reset', snapshotDefaults);
        capture();
        for (const { off } of pending) off();
        for (const commit of commits) commit();
      });
    };
    subscription = { readers, reset, capture: () => previous?.(), view };
    formResets.set(form, subscription);
    observeResetActivation(view);
    view?.addEventListener('reset', reset, true);
    form.addEventListener('reset', reset, true);
  }
  const { readers, reset, view } = subscription;
  readers.add(read);
  return () => {
    readers.delete(read);
    if (readers.size === 0) {
      view?.removeEventListener('reset', reset, true);
      form.removeEventListener('reset', reset, true);
      formResets.delete(form);
    }
  };
}

/** Set native defaults and return whether a select started unselected. */
function setResetDefault(control: FormControl): boolean {
  if (control.tagName === 'SELECT') {
    const options = Array.from((control as HTMLSelectElement).options);
    const selected = options.map((option) => option.selected);
    options.forEach((option, i) => (option.defaultSelected = selected[i]!));
    return !selected.includes(true);
  } else if (
    control.tagName === 'INPUT' &&
    ['checkbox', 'radio'].includes((control as HTMLInputElement).type)
  ) {
    (control as HTMLInputElement).defaultChecked = (
      control as HTMLInputElement
    ).checked;
  } else {
    (control as HTMLInputElement | HTMLTextAreaElement).defaultValue =
      control.value;
  }
  return false;
}

/**
 * Register the automation action of a macro bound to a story variable: keyed
 * by the variable (or `key`), with the variable's value unless `action`
 * gives another.
 */
export function useVariableAction(
  ctx: Pick<MacroContext, 'id' | 'varName' | 'value' | 'setValue' | 'getValue'>,
  action: Omit<UseActionOptions, 'key' | 'authorId' | 'variable'> & {
    key?: string;
  },
  onReset?: (control: FormControl) => unknown,
): ReturnType<typeof useControlAction> {
  const registered = useControlAction({
    key: `$${ctx.varName}`,
    authorId: ctx.id,
    variable: ctx.varName,
    value: ctx.value,
    ...action,
  });
  const control = useRef<FormControl | null>(null);
  const [, refresh] = useState(0);
  const initialized = useRef<{
    element: FormControl;
    unselected?: { value: unknown };
  } | null>(null);
  const subscription = useRef<{
    element: FormControl;
    form: HTMLFormElement;
    off: () => void;
  } | null>(null);
  const resetValue = useRef({
    read: onReset,
    set: ctx.setValue,
    get: ctx.getValue,
    name: ctx.varName,
  });
  resetValue.current = {
    read: onReset,
    set: ctx.setValue,
    get: ctx.getValue,
    name: ctx.varName,
  };
  const ref = useCallback(
    (element: Element | null) => {
      control.current = element as FormControl | null;
      registered.ref(element);
    },
    [registered.ref],
  );
  // Reattach after commits in case the control's form owner changed.
  useLayoutEffect(() => {
    const element = control.current;
    const form = element?.form;
    if (
      subscription.current?.element === element &&
      subscription.current?.form === form
    )
      return;
    subscription.current?.off();
    subscription.current = null;
    if (!element || !onReset) return;
    if (initialized.current?.element !== element) {
      initialized.current = { element };
      // Native reset selects the first option when no option is defaultSelected.
      if (setResetDefault(element)) {
        initialized.current.unselected = { value: ctx.getValue!() };
      }
    }
    if (!form) return;
    const { unselected } = initialized.current;
    subscription.current = {
      element,
      form,
      off: subscribeFormReset(form, {
        element,
        prepare: () => {
          const before = resetValue.current.get!();
          let changed = false;
          const offWrite = subscribeVariableWrites(
            resetValue.current.name!.split('.'),
            () => (changed = true),
          );
          const offStore = useStoryStore.subscribe(() => {
            changed ||= !Object.is(resetValue.current.get!(), before);
          });
          return {
            off: () => {
              offWrite();
              offStore();
            },
            capture: (snapshot) => {
              const restoreBlank =
                unselected &&
                !Array.from((snapshot as HTMLSelectElement).options).some(
                  (option) => option.defaultSelected,
                );
              const value = changed
                ? undefined
                : restoreBlank
                  ? unselected.value
                  : resetValue.current.read!(snapshot);
              return () => {
                if (control.current !== element || element.form !== form)
                  return;
                // A trusted reset may have undone a handler's earlier render.
                if (changed) refresh((version) => version + 1);
                else {
                  if (restoreBlank)
                    (element as HTMLSelectElement).selectedIndex = -1;
                  resetValue.current.set!(value);
                }
              };
            },
          };
        },
      }),
    };
  });
  useLayoutEffect(() => () => subscription.current?.off(), []);
  return { ...registered, ref };
}

/**
 * Define a text input macro, `{name $var "placeholder"}`: an `<input>` of
 * `type` (or, without one, a `<textarea>`) bound to the story variable.
 * `toValue` turns what the reader types, or an automation action's value
 * (`undefined` when it has none), into the variable's value: by default,
 * the text.
 */
export function defineInputMacro(
  name: 'textbox' | 'numberbox' | 'textarea',
  type?: 'text' | 'number',
  toValue = (input: unknown): unknown =>
    input !== undefined ? String(input) : '',
): void {
  defineMacro({
    name,
    interpolate: true,
    storeVar: true,
    parameters: [
      VARIABLE_PARAMETER,
      { name: 'placeholder', type: 'string', holds: 'text' },
    ],
    render(_props, ctx) {
      const { placeholder = '' } = ctx.args;

      // What the reader last typed. A number input reports an unfinished
      // number ("-", "2e") as an empty value, so the text is kept for as
      // long as it still converts to the variable's value, instead of being
      // replaced by that value on every keystroke (#353).
      const typed = ctx.hooks.useRef<string | null>(null);
      const shown =
        typed.current !== null &&
        toValue(typed.current) === ctx.value &&
        type === 'number'
          ? typed.current
          : display(ctx.value);

      const action = useVariableAction(
        ctx,
        {
          type: name,
          label: placeholder || ctx.varName!,
          perform: (v) => ctx.setValue!(toValue(v)),
        },
        (control) => {
          typed.current = control.value;
          return toValue(control.value);
        },
      );

      return h(type ? 'input' : 'textarea', {
        type,
        ...(type === 'number' && { step: 'any' }),
        ...actionAttributes(action, ctx),
        value: shown,
        placeholder,
        onInput: (e: Event) => {
          const text = (e.target as HTMLInputElement).value;
          typed.current = text;
          ctx.setValue!(toValue(text));
        },
      });
    },
  });
}
