import type * as HappyDom from 'happy-dom';
import { formControls, isDisabledOption } from './play/form-data';
import { headlessResetEvents } from './utils/form-reset-events';

const installed = new WeakSet<HappyDom.HTMLFormElement>();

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
    const parsedSize = /^[\t\n\f\r ]*\+?(\d+)/.exec(
      select.getAttribute('size') ?? '',
    );
    const size = Number(parsedSize?.[1] ?? 0);
    // An invalid unsigned size falls back to the default display size.
    if (singleDefault === -1 && (size <= 1 || size > 0xffffffff))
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
  prototype[symbols.getFormControlItems] = function () {
    return formControls(this, symbols).listed();
  };
  const reset = prototype.reset;
  const resetting = new WeakSet<HappyDom.HTMLFormElement>();
  prototype.reset = function () {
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

      // Restore selects ourselves because the host picks the first default
      // or first option regardless of selection mode or eligibility.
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
              (control) => !(control instanceof view.HTMLSelectElement),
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
      for (const control of controls) {
        if (control instanceof view.HTMLInputElement && control.type === 'file')
          control.value = '';
        if (control instanceof view.HTMLSelectElement)
          resetSelect(control, symbols);
      }
    } finally {
      resetting.delete(this);
    }
  };
}
