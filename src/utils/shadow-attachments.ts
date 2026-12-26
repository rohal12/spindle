type ShadowListener = (host: Element, root: ShadowRoot) => void;

interface ShadowTracking {
  closedRoots: WeakMap<Element, ShadowRoot>;
  listeners: Set<ShadowListener>;
}

export const shadowTrackingKey = 'spindle.shadow-attachments';
const trackingSymbol = Symbol.for(shadowTrackingKey);

/** Also emitted as a classic script in the format head. Keep it self-contained. */
export function installShadowTracking(
  prototype: Element,
  key: string,
): ShadowTracking {
  const symbol = Symbol.for(key);
  const installed = Reflect.get(prototype, symbol) as
    ShadowTracking | undefined;
  if (installed) return installed;
  const closedRoots = new WeakMap<Element, ShadowRoot>();
  const listeners = new Set<ShadowListener>();
  const attach = prototype.attachShadow;
  prototype.attachShadow = function (options) {
    const root = attach.call(this, options);
    if (root.mode === 'closed') closedRoots.set(this, root);
    for (const notify of listeners) notify(this, root);
    return root;
  };
  const tracking = { closedRoots, listeners };
  Object.defineProperty(prototype, symbol, { value: tracking });
  return tracking;
}

export function attachedShadowRoot(host: Element): ShadowRoot | null {
  if (host.shadowRoot) return host.shadowRoot;
  const tracking = Reflect.get(host, trackingSymbol) as
    ShadowTracking | undefined;
  return tracking?.closedRoots.get(host) ?? null;
}

/** Find the focused descendant when a browser retargets an event to its host. */
export function shadowActiveElement(host: Element): Element | null {
  const active = attachedShadowRoot(host)?.activeElement;
  return active ? (shadowActiveElement(active) ?? active) : null;
}

/** Attaching a shadow root does not notify a MutationObserver on its host. */
export function watchShadowAttachments(listener: ShadowListener): () => void {
  const { listeners } = installShadowTracking(
    Element.prototype,
    shadowTrackingKey,
  );
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
