type Listener = EventListenerOrEventListenerObject;

/** Give an IDL event handler a regular listener's registration order. */
export function orderedEventHandler(
  target: EventTarget,
  type: string,
): PropertyDescriptor {
  let handler: EventListener | null = null;
  const invoke: EventListener = (event) => handler?.call(target, event);
  return {
    configurable: true,
    enumerable: true,
    get: () => handler,
    set(next: EventListener | null) {
      const hadHandler = handler !== null;
      handler = typeof next === 'function' ? next : null;
      if (handler && !hadHandler) target.addEventListener(type, invoke);
      else if (!handler && hadHandler) target.removeEventListener(type, invoke);
    },
  };
}

/** Keep Happy DOM listener identity scoped to the event type and phase. */
export function headlessEventListeners(
  target: EventTarget,
  {
    add = target.addEventListener,
    remove = target.removeEventListener,
    receiver = target,
    changed,
  }: {
    add?: EventTarget['addEventListener'];
    remove?: EventTarget['removeEventListener'];
    receiver?: object;
    changed?: (type: string) => void;
  } = {},
) {
  const bubbling = new Map<string, Map<Listener, () => void>>();
  const capturing = new Map<string, Map<Listener, () => void>>();
  const listenersFor = (options?: boolean | EventListenerOptions) =>
    (typeof options === 'boolean' ? options : options?.capture)
      ? capturing
      : bubbling;

  return {
    addEventListener(
      type: string,
      listener: Listener | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      const settings = typeof options === 'object' ? options : undefined;
      const signal = settings?.signal;
      if (!listener || signal?.aborted) return;
      type = String(type);
      const byType = listenersFor(options);
      const listeners = byType.get(type) ?? new Map<Listener, () => void>();
      if (listeners.has(listener)) return;
      const unregister = () => {
        if (listeners.get(listener) !== unregister) return;
        listeners.delete(listener);
        if (!listeners.size) byType.delete(type);
        remove.call(target, type, callback);
        signal?.removeEventListener('abort', unregister);
        changed?.(type);
      };
      const { once, passive } = settings ?? {};
      const callback = (event: Event) => {
        // Happy DOM snapshots listeners before dispatch, including ones that
        // another listener may remove or replace during that dispatch.
        if (listeners.get(listener) !== unregister) return;
        if (once) unregister();
        return typeof listener === 'function'
          ? listener.call(receiver, event)
          : listener.handleEvent(event);
      };
      add.call(target, type, callback, {
        capture: byType === capturing,
        passive,
      });
      listeners.set(listener, unregister);
      byType.set(type, listeners);
      signal?.addEventListener('abort', unregister, { once: true });
      changed?.(type);
    },
    removeEventListener(
      type: string,
      listener: Listener | null,
      options?: boolean | EventListenerOptions,
    ) {
      if (listener) listenersFor(options).get(String(type))?.get(listener)?.();
    },
    hasListeners(type: string) {
      return bubbling.has(type) || capturing.has(type);
    },
  };
}
