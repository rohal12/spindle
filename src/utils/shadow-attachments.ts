type ShadowListener = (host: Element, root: ShadowRoot) => void;

const listeners = new Map<ShadowListener, boolean>();
let restore: (() => void) | undefined;

/** Attaching a shadow root does not notify a MutationObserver on its host. */
export function watchShadowAttachments(
  listener: ShadowListener,
  includeClosed = false,
): () => void {
  if (!listeners.size) {
    const prototype = Element.prototype;
    const attach = prototype.attachShadow;
    const watched = function (this: Element, options: ShadowRootInit) {
      const root = attach.call(this, options);
      for (const [notify, closed] of listeners)
        if (closed || root.mode === 'open') notify(this, root);
      return root;
    };
    prototype.attachShadow = watched;
    restore = () => {
      if (prototype.attachShadow === watched) prototype.attachShadow = attach;
    };
  }
  listeners.set(listener, includeClosed);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      restore?.();
      restore = undefined;
    }
  };
}
