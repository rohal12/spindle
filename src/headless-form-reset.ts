import { headlessResetEvents } from './utils/form-reset-events';

const installed = new WeakSet<typeof HTMLFormElement.prototype>();

/** Run Happy DOM's form reset defaults only after a cancelable notification. */
export function installHappyDomFormReset(
  view: Window & typeof globalThis,
): void {
  const prototype = view.HTMLFormElement.prototype;
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const reset = prototype.reset;
  const resetting = new WeakSet<HTMLFormElement>();
  prototype.reset = function () {
    if (resetting.has(this)) return;
    resetting.add(this);
    try {
      const ResetEvent = this.ownerDocument.defaultView?.Event ?? view.Event;
      const event = new ResetEvent('reset', {
        bubbles: true,
        cancelable: true,
      });
      headlessResetEvents.add(event);
      try {
        if (!this.dispatchEvent(event)) return;
      } finally {
        headlessResetEvents.delete(event);
      }

      // Keep the host's control-specific reset steps and suppress the extra
      // notification it dispatches after them.
      const descriptor = Object.getOwnPropertyDescriptor(this, 'dispatchEvent');
      const dispatch = this.dispatchEvent;
      Object.defineProperty(this, 'dispatchEvent', {
        configurable: true,
        value: (current: Event) =>
          current.type === 'reset' || dispatch.call(this, current),
      });
      try {
        reset.call(this);
      } finally {
        if (descriptor)
          Object.defineProperty(this, 'dispatchEvent', descriptor);
        else Reflect.deleteProperty(this, 'dispatchEvent');
      }
    } finally {
      resetting.delete(this);
    }
  };
}
