import type { Window } from 'happy-dom';
import { headlessEventListeners } from '../utils/headless-event-listeners';

/** Expose the story's global window at the DOM event boundary. */
export function installWindowEvents(window: Window): void {
  const storyWindow = globalThis as unknown as Window;
  type Listener = Parameters<Window['addEventListener']>[1];
  const originals = new WeakMap<object, Listener>();
  const target = window as unknown as EventTarget;
  const { addEventListener, removeEventListener } = headlessEventListeners(
    target,
    { receiver: storyWindow },
  );
  target.addEventListener = addEventListener;
  target.removeEventListener = removeEventListener;

  for (const name of Object.getOwnPropertyNames(window)) {
    const descriptor = Object.getOwnPropertyDescriptor(window, name)!;
    if (!name.startsWith('on') || !descriptor.get || !descriptor.set) continue;
    Object.defineProperty(window, name, {
      ...descriptor,
      get() {
        const listener = descriptor.get!.call(window);
        return originals.get(listener) ?? listener;
      },
      set(listener: Listener) {
        if (typeof listener === 'function') {
          const callback = listener.bind(storyWindow);
          originals.set(callback, listener);
          descriptor.set!.call(window, callback);
        } else descriptor.set!.call(window, listener);
      },
    });
  }

  // Translate references on the real event, retaining its identity, methods,
  // cancellation and element targets. Subclasses share this Event prototype.
  const exposeWindow = (target: unknown) =>
    target === window ? storyWindow : target;
  const prototype = window.Event.prototype;
  for (const name of ['target', 'currentTarget']) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      get() {
        return exposeWindow(descriptor.get!.call(this));
      },
    });
  }
  const { composedPath } = prototype;
  prototype.composedPath = function () {
    return composedPath
      .call(this)
      .map((target) => (target === window ? storyWindow : target));
  };
}
