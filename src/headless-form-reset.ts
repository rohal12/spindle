import type * as HappyDom from 'happy-dom';
import { formControls } from './play/form-data';
import { headlessResetEvents } from './utils/form-reset-events';

const installed = new WeakSet<HappyDom.HTMLFormElement>();

/** Run Happy DOM's form reset defaults only after a cancelable notification. */
export function installHappyDomFormReset(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const prototype = view.HTMLFormElement.prototype;
  if (installed.has(prototype)) return;
  installed.add(prototype);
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

      // Handle multi-selects here so the host cannot reset only the first
      // default option or mutate a multi-select owned by a different form.
      const dispatch = this.dispatchEvent;
      const getControls = this[symbols.getFormControlItems];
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
            getControls
              .call(this)
              .filter(
                (control) =>
                  !(
                    control instanceof view.HTMLSelectElement &&
                    control.multiple
                  ),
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
      for (const control of formControls(this, symbols).owned()) {
        if (control instanceof view.HTMLInputElement && control.type === 'file')
          control.value = '';
        if (control instanceof view.HTMLSelectElement && control.multiple) {
          let selectedIndex = -1;
          for (const [index, option] of Array.from(control.options).entries()) {
            const selected = option.hasAttribute('selected');
            option[symbols.selectedness] = selected;
            option[symbols.dirtyness] = false;
            if (selected && selectedIndex === -1) selectedIndex = index;
          }
          control[symbols.selectedIndex] = selectedIndex;
          // Happy DOM caches selectedOptions on the selector result.
          control[symbols.clearCache]();
        }
      }
    } finally {
      resetting.delete(this);
    }
  };
}
