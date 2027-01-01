import type * as HappyDom from 'happy-dom';
import { isDisabledOption, selectSize } from './play/form-data';
import { installFormCollections } from './play/form-collection';
import { invalidateFormState } from './play/form-state';
import { unshadowForm } from './utils/unshadow-form';
import { installRadioCheckedness, resetRadioGroup } from './play/radio-group';
import {
  headlessResetEvents,
  resetInputValue,
  type FormResetInput,
} from './utils/form-reset-events';

const installed = new WeakSet<HappyDom.HTMLFormElement>();

function installOutputValues(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
) {
  type Output = HappyDom.HTMLOutputElement;
  const defaults = new WeakMap<HappyDom.Element, string>();
  const prototype = view.HTMLOutputElement.prototype;
  const value = Object.getOwnPropertyDescriptor(prototype, 'value')!;
  const defaultValue = Object.getOwnPropertyDescriptor(
    prototype,
    'defaultValue',
  )!;
  const key = (output: Output) => output[symbols.proxy] ?? output;
  Object.defineProperties(prototype, {
    defaultValue: {
      ...defaultValue,
      get(this: Output) {
        return defaults.get(key(this)) ?? this.textContent;
      },
      set(this: Output, next: string) {
        if (defaults.has(key(this))) defaults.set(key(this), String(next));
        else this.textContent = String(next);
      },
    },
    value: {
      ...value,
      set(this: Output, next: string) {
        const text = String(next);
        const current = this.textContent;
        if (!defaults.has(key(this))) defaults.set(key(this), current);
        if (current !== text) this.textContent = text;
      },
    },
  });
  return (output: Output) => {
    const target = key(output);
    const initial = defaults.get(target);
    if (initial === undefined) return;
    defaults.delete(target);
    if (output.textContent !== initial) output.textContent = initial;
  };
}

function resetSelect(
  select: HappyDom.HTMLSelectElement,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const options = Array.from(select.options);
  const multiple = select.multiple;
  let singleDefault = -1;
  if (!multiple) {
    for (let index = options.length - 1; index >= 0; index--) {
      if (!options[index]!.hasAttribute('selected')) continue;
      singleDefault = index;
      break;
    }
    if (singleDefault === -1 && selectSize(select) === 1)
      singleDefault = options.findIndex((option) => !isDisabledOption(option));
  }
  let selectedIndex = -1;
  for (const [index, option] of options.entries()) {
    const selected = multiple
      ? option.hasAttribute('selected')
      : index === singleDefault;
    option[symbols.selectedness] = selected;
    option[symbols.dirtyness] = false;
    if (selected && selectedIndex === -1) selectedIndex = index;
  }
  select[symbols.selectedIndex] = selectedIndex;
  // Happy DOM caches selectedOptions on the selector result.
  select[symbols.clearCache]();
}

/** Run Happy DOM's form reset defaults only after a cancelable notification. */
export function installHappyDomFormReset(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const prototype = view.HTMLFormElement.prototype;
  if (installed.has(prototype)) return;
  installed.add(prototype);
  installFormCollections(view, symbols);
  installRadioCheckedness(view, symbols);
  const resetOutput = installOutputValues(view, symbols);
  const reset = prototype.reset;
  const resetting = new WeakSet<HappyDom.HTMLFormElement>();
  prototype.reset = function resetForm(): void {
    const form = unshadowForm(this);
    if (form !== this) return resetForm.call(form);
    if (resetting.has(this)) return;
    resetting.add(this);
    try {
      const ResetEvent = this.ownerDocument.defaultView?.Event ?? view.Event;
      const event = new ResetEvent('reset', {
        bubbles: true,
        cancelable: true,
      });
      const notification = event as unknown as Event;
      headlessResetEvents.add(notification);
      try {
        if (!this.dispatchEvent(event)) return;
      } finally {
        headlessResetEvents.delete(notification);
      }

      // Use our select and output defaults in place of Happy DOM's.
      const dispatch = this.dispatchEvent;
      const controls = this[symbols.getFormControlItems]();
      const descriptors = ['dispatchEvent', symbols.getFormControlItems].map(
        (key) => [key, Object.getOwnPropertyDescriptor(this, key)] as const,
      );
      Object.defineProperties(this, {
        dispatchEvent: {
          configurable: true,
          value: (current: HappyDom.Event) =>
            current.type === 'reset' || dispatch.call(this, current),
        },
        [symbols.getFormControlItems]: {
          configurable: true,
          value: () =>
            controls.filter(
              (control) =>
                !(control instanceof view.HTMLSelectElement) &&
                !(control instanceof view.HTMLOutputElement),
            ),
        },
      });
      try {
        reset.call(this);
      } finally {
        for (const [key, descriptor] of descriptors) {
          if (descriptor) Object.defineProperty(this, key, descriptor);
          else Reflect.deleteProperty(this, key);
        }
      }
      const checkedRadios = new Map<string, HappyDom.HTMLInputElement>();
      for (const control of controls) {
        if (control instanceof view.HTMLInputElement) {
          (control as typeof control & FormResetInput)[resetInputValue]?.();
          if (control.type === 'file') control.value = '';
          if (control.type === 'radio')
            resetRadioGroup(control, checkedRadios, symbols);
        }
        if (control instanceof view.HTMLSelectElement)
          resetSelect(control, symbols);
        if (control instanceof view.HTMLOutputElement) resetOutput(control);
        invalidateFormState(control, symbols);
      }
    } finally {
      resetting.delete(this);
    }
  };
}
