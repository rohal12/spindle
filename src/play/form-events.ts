import type {
  BrowserWindow,
  EventTarget,
  Node,
  PropertySymbol,
} from 'happy-dom';
import { unshadowForm } from '../utils/unshadow-form';

const installed = Symbol.for('spindle.formEventDispatch');

/** Route events through form nodes even when a named control hides a method. */
export function installFormEventDispatch(
  view: BrowserWindow,
  symbols: typeof PropertySymbol,
) {
  // The window constructors can wrap the prototypes already used by
  // HTMLDocument and the native event subclasses.
  const prototype = Object.getPrototypeOf(view.Node.prototype) as EventTarget;
  if (installed in prototype) return;
  Object.defineProperty(prototype, installed, { value: true });
  const eventPrototype = view.Event.prototype;
  const dispatch = prototype.dispatchEvent;
  const nativePath = eventPrototype.composedPath;
  type Event = InstanceType<BrowserWindow['Event']>;
  const capturingAtTarget = new WeakSet<Event>();
  const addListener = prototype.addEventListener;
  const removeListener = prototype.removeEventListener;
  type Listener = NonNullable<Parameters<typeof addListener>[1]>;
  const captureListeners = new WeakMap<Listener, Listener>();
  prototype.addEventListener = function (type, listener, options) {
    if (!listener || !(options === true || (options && options.capture)))
      return addListener.call(this, type, listener, options);
    let wrapped = captureListeners.get(listener);
    if (!wrapped) {
      wrapped = function (this: EventTarget, event: Event) {
        // Happy DOM selects capture listeners using eventPhase. Report the
        // at-target phase only while invoking the registered listener.
        const phase = event[symbols.eventPhase];
        if (capturingAtTarget.has(event))
          event[symbols.eventPhase] = view.Event.AT_TARGET;
        try {
          return typeof listener === 'function'
            ? listener.call(this, event)
            : listener.handleEvent(event);
        } finally {
          event[symbols.eventPhase] = phase;
        }
      };
      captureListeners.set(listener, wrapped);
    }
    return addListener.call(this, type, wrapped, options);
  };
  prototype.removeEventListener = function (
    type,
    listener,
    options?: boolean | { capture?: boolean },
  ) {
    if (options === true || (options && options.capture)) {
      const wrapped = captureListeners.get(listener);
      if (wrapped) removeListener.call(this, type, wrapped);
      return;
    }
    return removeListener.call(this, type, listener);
  };
  type Entry = { current: EventTarget; target: EventTarget; atTarget: boolean };
  const paths = new WeakMap<Event, Entry[] | null>();
  eventPrototype.composedPath = function () {
    const path = paths.get(this);
    if (path === undefined) return nativePath.call(this);
    if (!path) return [];
    let visibleStart = 0;
    for (const [index, { current }] of path.entries()) {
      if (current === this.currentTarget) break;
      if (current instanceof view.ShadowRoot && current.mode === 'closed')
        visibleStart = index + 1;
    }
    return path.slice(visibleStart).map(({ current }) => current);
  };

  prototype.dispatchEvent = function (event) {
    if (
      !(event instanceof view.Event) ||
      event[symbols.dispatching] ||
      (event.type === 'load' && event[symbols.target])
    )
      return dispatch.call(this, event);

    const target = (this as Node)[symbols.proxy] ?? this;
    const path: Entry[] = [];
    let retargeted = target;
    let hasForm = false;
    for (let current: EventTarget | null = target; current;) {
      path.push({
        current,
        target: retargeted,
        atTarget: current === retargeted,
      });
      if (!(current instanceof view.Node)) break;
      hasForm ||= current instanceof view.HTMLFormElement;
      if (current instanceof view.ShadowRoot) {
        const host: EventTarget | null = event.composed ? current.host : null;
        if (host) retargeted = host;
        current = host;
      } else {
        current =
          current[symbols.parentNode] ??
          (current[symbols.nodeType] === 9 && event.type !== 'load'
            ? current[symbols.window]
            : null);
      }
    }
    if (!hasForm) {
      paths.delete(event);
      return dispatch.call(this, event);
    }

    // Happy DOM dispatches each phase by looking up target.dispatchEvent,
    // which can resolve to a control. Keep its native listener handling and
    // walk the same phases using the raw form when invoking that method.
    paths.set(event, path);
    event[symbols.dispatching] = true;
    const invoke = ({ current, target, atTarget }: Entry, capture: boolean) => {
      event[symbols.target] = target;
      event[symbols.currentTarget] = current;
      event[symbols.eventPhase] = capture
        ? view.Event.CAPTURING_PHASE
        : atTarget
          ? view.Event.AT_TARGET
          : view.Event.BUBBLING_PHASE;
      if (capture && atTarget) capturingAtTarget.add(event);
      unshadowForm(current).dispatchEvent(event);
      capturingAtTarget.delete(event);
      return !event.cancelBubble && !event[symbols.immediatePropagationStopped];
    };
    const allowed = () => !event.cancelable || !event.defaultPrevented;
    try {
      for (let index = path.length - 1; index >= 0; index--) {
        if (!invoke(path[index]!, true)) return allowed();
      }
      for (const entry of path) {
        if ((entry.atTarget || event.bubbles) && !invoke(entry, false)) break;
      }
      return allowed();
    } finally {
      event[symbols.eventPhase] = view.Event.NONE;
      event[symbols.currentTarget] = null;
      const last = path[path.length - 1]!;
      event[symbols.target] =
        last.current instanceof view.ShadowRoot ? null : last.target;
      event[symbols.dispatching] = false;
      capturingAtTarget.delete(event);
      // Happy DOM reconstructs the path from public DOM properties after
      // dispatch, where a form's parentNode can be a named control.
      paths.set(event, null);
    }
  };
}
