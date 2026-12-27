type RuleChangeListener = (sheet: CSSStyleSheet) => void;

const listenersByPrototype = new WeakMap<object, Set<RuleChangeListener>>();

/** CSSOM rule changes do not produce DOM mutation records. */
export function watchStylesheetRuleChanges(
  view: Window & typeof globalThis,
  listener: RuleChangeListener,
): () => void {
  const subscriptions: Set<RuleChangeListener>[] = [];
  for (const [initialPrototype, grouped] of [
    [view.CSSStyleSheet?.prototype, false],
    [view.CSSGroupingRule?.prototype, true],
  ] as const) {
    let prototype = initialPrototype;
    // Happy DOM exposes a per-window subclass of the actual CSSStyleSheet.
    while (
      prototype &&
      !Object.getOwnPropertyDescriptor(prototype, 'insertRule')
    )
      prototype = Object.getPrototypeOf(prototype);
    if (!prototype) continue;
    let listeners = listenersByPrototype.get(prototype);
    if (!listeners) {
      const callbacks = new Set<RuleChangeListener>();
      listenersByPrototype.set(prototype, callbacks);
      listeners = callbacks;
      for (const name of [
        'insertRule',
        'deleteRule',
        'addRule',
        'removeRule',
        'replace',
        'replaceSync',
      ]) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        if (!descriptor || typeof descriptor.value !== 'function') continue;
        const method = descriptor.value;
        Object.defineProperty(prototype, name, {
          ...descriptor,
          value(this: CSSStyleSheet | CSSGroupingRule, ...args: unknown[]) {
            const result: unknown = Reflect.apply(method, this, args);
            const changed = () => {
              const sheet = grouped
                ? (this as CSSGroupingRule).parentStyleSheet
                : (this as CSSStyleSheet);
              if (sheet) for (const notify of callbacks) notify(sheet);
            };
            if (name === 'replace')
              return (result as Promise<CSSStyleSheet>).then((sheet) => {
                changed();
                return sheet;
              });
            changed();
            return result;
          },
        });
      }
    }
    listeners.add(listener);
    subscriptions.push(listeners);
  }
  return () => {
    for (const listeners of subscriptions) listeners.delete(listener);
  };
}
