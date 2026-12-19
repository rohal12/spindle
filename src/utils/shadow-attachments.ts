const listeners = new Set<(host: Element, root: ShadowRoot) => void>();
let restore: (() => void) | undefined;

/** Attaching a shadow root does not notify a MutationObserver on its host. */
export function watchOpenShadowAttachments(
  listener: (host: Element, root: ShadowRoot) => void,
): () => void {
  if (!listeners.size) {
    const prototype = Element.prototype;
    const attach = prototype.attachShadow;
    const watched = function (this: Element, options: ShadowRootInit) {
      const root = attach.call(this, options);
      if (root.mode === 'open') {
        for (const notify of listeners) notify(this, root);
      }
      return root;
    };
    prototype.attachShadow = watched;
    restore = () => {
      if (prototype.attachShadow === watched) prototype.attachShadow = attach;
    };
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      restore?.();
      restore = undefined;
    }
  };
}
