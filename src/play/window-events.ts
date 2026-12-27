import type { Window } from 'happy-dom';

/** Expose the story's global window at the DOM event boundary. */
export function installWindowEvents(window: Window): void {
  const storyWindow = globalThis as unknown as Window;
  type Listener = Parameters<Window['addEventListener']>[1];
  const bubbling = new WeakMap<object, Listener>();
  const capturing = new WeakMap<object, Listener>();
  const originals = new WeakMap<object, Listener>();
  const listenersFor = (options?: boolean | { capture?: boolean }) =>
    (typeof options === 'boolean' ? options : options?.capture)
      ? capturing
      : bubbling;
  const wrap = (listener: Listener, wrapped = bubbling): Listener => {
    let callback = wrapped.get(listener);
    if (!callback) {
      callback =
        typeof listener === 'function'
          ? listener.bind(storyWindow)
          : (event) => listener.handleEvent(event);
      wrapped.set(listener, callback);
      originals.set(callback, listener);
    }
    return callback;
  };

  const { addEventListener, removeEventListener } = window;
  window.addEventListener = (type, listener, options) => {
    if (!listener || (typeof options === 'object' && options?.signal?.aborted))
      return;
    addEventListener(type, wrap(listener, listenersFor(options)), options);
  };
  window.removeEventListener = (
    type: string,
    listener: Listener,
    options?: boolean | { capture?: boolean },
  ) => {
    const callback = listenersFor(options).get(listener);
    // Happy DOM passes the registered wrapper when removing once or on abort.
    if (callback) removeEventListener(type, callback);
    else if (originals.has(listener)) removeEventListener(type, listener);
  };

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
        descriptor.set!.call(
          window,
          typeof listener === 'function' ? wrap(listener) : listener,
        );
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
