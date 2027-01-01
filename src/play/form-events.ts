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
  const paths = new WeakMap<
    InstanceType<BrowserWindow['Event']>,
    EventTarget[] | null
  >();
  eventPrototype.composedPath = function () {
    const path = paths.get(this);
    return path === undefined ? nativePath.call(this) : (path?.slice() ?? []);
  };

  prototype.dispatchEvent = function (event) {
    if (
      !(event instanceof view.Event) ||
      event[symbols.dispatching] ||
      (event.type === 'load' && event[symbols.target])
    )
      return dispatch.call(this, event);

    const target = (this as Node)[symbols.proxy] ?? this;
    const path: EventTarget[] = [];
    let hasForm = false;
    for (let current: EventTarget | null = target; current;) {
      path.push(current);
      if (!(current instanceof view.Node)) break;
      hasForm ||= current instanceof view.HTMLFormElement;
      current =
        current[symbols.parentNode] ??
        (current[symbols.nodeType] === 9 && event.type !== 'load'
          ? current[symbols.window]
          : event.composed && current instanceof view.ShadowRoot
            ? current.host
            : null);
    }
    if (!hasForm) {
      paths.delete(event);
      return dispatch.call(this, event);
    }

    // Happy DOM dispatches each phase by looking up target.dispatchEvent,
    // which can resolve to a control. Keep its native listener handling and
    // walk the same phases using the raw form when invoking that method.
    paths.set(event, path);
    event[symbols.target] = target;
    event[symbols.dispatching] = true;
    const invoke = (current: EventTarget) => {
      event[symbols.currentTarget] = current;
      unshadowForm(current).dispatchEvent(event);
      return !event.cancelBubble && !event[symbols.immediatePropagationStopped];
    };
    const allowed = () => !event.cancelable || !event.defaultPrevented;
    try {
      event[symbols.eventPhase] = view.Event.CAPTURING_PHASE;
      for (let index = path.length - 1; index >= 0; index--) {
        if (!invoke(path[index]!)) return allowed();
      }
      event[symbols.eventPhase] = view.Event.AT_TARGET;
      if (invoke(target) && event.bubbles) {
        event[symbols.eventPhase] = view.Event.BUBBLING_PHASE;
        for (const ancestor of path.slice(1)) {
          if (!invoke(ancestor)) break;
        }
      }
      return allowed();
    } finally {
      event[symbols.eventPhase] = view.Event.NONE;
      event[symbols.currentTarget] = null;
      event[symbols.dispatching] = false;
      // Happy DOM reconstructs the path from public DOM properties after
      // dispatch, where a form's parentNode can be a named control.
      paths.set(event, null);
    }
  };
}
