export type RuleChangeListener = (
  sheet: CSSStyleSheet,
  change?: {
    declaration: CSSStyleDeclaration;
    previousCssText?: string;
    assignedCssText?: unknown;
  },
) => void;

const listenersByPrototype = new WeakMap<object, Set<RuleChangeListener>>();
const namedRulePrototypes = new WeakSet<object>();

function subscribe(
  prototype: object,
  listener: RuleChangeListener,
  install: (notify: RuleChangeListener) => void,
): Set<RuleChangeListener> {
  let listeners = listenersByPrototype.get(prototype);
  if (!listeners) {
    const callbacks = new Set<RuleChangeListener>();
    listenersByPrototype.set(prototype, callbacks);
    listeners = callbacks;
    install((sheet, change) => {
      for (const callback of callbacks) callback(sheet, change);
    });
  }
  listeners.add(listener);
  return listeners;
}

/** Chromium also exposes CSS properties as Web IDL named properties. */
export function prepareStylesheetRuleDeclarations(
  view: Window & typeof globalThis,
): void {
  const declarations = view.CSSStyleDeclaration?.prototype;
  if (
    view.CSSStyleProperties ||
    !declarations ||
    !Object.getOwnPropertyDescriptor(declarations, 'parentRule')?.get
  )
    return;

  const rulePrototype = view.CSSStyleRule?.prototype;
  if (!rulePrototype || namedRulePrototypes.has(rulePrototype)) return;
  const descriptor = Object.getOwnPropertyDescriptor(rulePrototype, 'style');
  if (!descriptor?.configurable || !descriptor.get) return;

  const getStyle = descriptor.get;
  const sample = view.document.createElement('div').style;
  const { getPropertyValue } = declarations;
  const properties: PropertyDescriptorMap = {};
  for (const name of Object.getOwnPropertyNames(sample)) {
    if (name in declarations) continue;
    const kebab = name.replace(
      /[A-Z]/g,
      (letter) => `-${letter.toLowerCase()}`,
    );
    const property = `-${kebab}` in sample ? `-${kebab}` : kebab;
    for (const alias of new Set([name, property])) {
      const native = Object.getOwnPropertyDescriptor(sample, alias);
      if (!native?.configurable || alias in declarations) continue;
      properties[alias] = {
        configurable: true,
        enumerable: native.enumerable,
        get(this: CSSStyleDeclaration) {
          return getPropertyValue.call(this, property);
        },
        set(this: CSSStyleDeclaration, value: string) {
          declarations.setProperty.call(this, property, value);
        },
      };
    }
  }
  const watched = new WeakSet<CSSStyleDeclaration>();
  Object.defineProperty(rulePrototype, 'style', {
    ...descriptor,
    get(this: CSSStyleRule) {
      const style: CSSStyleDeclaration = getStyle.call(this);
      if (!watched.has(style) && Object.isExtensible(style)) {
        // Leave Chromium's native named properties on inline and computed
        // styles alone. Defining aliases on the shared prototype masks them.
        Object.defineProperties(style, properties);
        watched.add(style);
      }
      return style;
    },
  });
  namedRulePrototypes.add(rulePrototype);
}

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
    subscriptions.push(
      subscribe(prototype, listener, (notify) => {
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
              const sheet = grouped
                ? (this as CSSGroupingRule).parentStyleSheet
                : (this as CSSStyleSheet);
              if (!sheet) return result;
              if (name === 'replace')
                return (result as Promise<CSSStyleSheet>).then((replaced) => {
                  notify(replaced);
                  return replaced;
                });
              notify(sheet);
              return result;
            },
          });
        }
      }),
    );
  }

  // Browsers can put named setters (style.display, etc.) on CSSStyleProperties
  // and the declaration methods on its CSSStyleDeclaration base.
  const declarations = view.CSSStyleDeclaration?.prototype;
  const properties = view.CSSStyleProperties?.prototype;
  for (const prototype of new Set([declarations, properties])) {
    if (!prototype) continue;
    subscriptions.push(
      subscribe(prototype, listener, (notify) => {
        const changed = (
          declaration: CSSStyleDeclaration,
          previousCssText?: string,
          assignedCssText?: unknown,
        ) => {
          const sheet = declaration.parentRule?.parentStyleSheet;
          if (sheet)
            notify(sheet, { declaration, previousCssText, assignedCssText });
        };
        const previousText = (style: CSSStyleDeclaration) =>
          'happyDOM' in view && style.parentRule?.parentStyleSheet
            ? style.cssText
            : undefined;
        for (const [name, descriptor] of Object.entries(
          Object.getOwnPropertyDescriptors(prototype),
        )) {
          const setter = descriptor.set;
          if (descriptor.configurable && setter) {
            Object.defineProperty(prototype, name, {
              ...descriptor,
              set(this: CSSStyleDeclaration, value: unknown) {
                setter.call(this, value);
                changed(
                  this,
                  undefined,
                  name === 'cssText' ? value : undefined,
                );
              },
            });
          } else if (name === 'setProperty' || name === 'removeProperty') {
            const method = descriptor.value;
            Object.defineProperty(prototype, name, {
              ...descriptor,
              value(this: CSSStyleDeclaration, ...args: unknown[]) {
                const before = previousText(this);
                const result: unknown = Reflect.apply(method, this, args);
                changed(this, before);
                return result;
              },
            });
          }
        }
      }),
    );
  }
  prepareStylesheetRuleDeclarations(view);

  return () => {
    for (const listeners of subscriptions) listeners.delete(listener);
  };
}
