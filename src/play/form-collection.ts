import type * as HappyDom from 'happy-dom';
import { installFormEventDispatch } from './form-events';
import {
  afterControlConnection,
  formControls,
  formOwner,
  watchFormIds,
} from './form-data';
import { formTarget, unshadowForm } from '../utils/unshadow-form';

type Form = HappyDom.HTMLFormElement;
type Item = HappyDom.HTMLFormControlsCollection[number];
type NamedItem = Item | HappyDom.HTMLImageElement;
let readingDom = false;

export function withUnshadowedForms<T>(read: () => T): T {
  const previous = readingDom;
  readingDom = true;
  try {
    return read();
  } finally {
    readingDom = previous;
  }
}

export function installFormCollections(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  installFormEventDispatch(view, symbols);
  const prototype = view.HTMLFormElement.prototype;
  const nativeForm = view.HTMLFormElement;
  prototype[symbols.getFormControlItems] = function () {
    return formControls(this, symbols).listed();
  };

  Object.defineProperty(view.RadioNodeList.prototype, 'value', {
    configurable: true,
    get(this: HappyDom.BrowserWindow['RadioNodeList']['prototype']) {
      for (const item of this) {
        if (
          item instanceof view.HTMLInputElement &&
          item.type === 'radio' &&
          item.checked
        )
          return item.value;
      }
      return '';
    },
    set(
      this: HappyDom.BrowserWindow['RadioNodeList']['prototype'],
      value: string,
    ) {
      const expected = String(value);
      for (const item of this) {
        if (
          item instanceof view.HTMLInputElement &&
          item.type === 'radio' &&
          item.value === expected
        ) {
          item.checked = true;
          break;
        }
      }
    },
  });

  function namedItem<T extends NamedItem>(name: string, candidates: () => T[]) {
    if (!name) return null;
    const items = () =>
      candidates().filter(
        (item) => item.id === name || item.getAttribute('name') === name,
      );
    const matches = items();
    if (matches.length <= 1) return matches[0] ?? null;

    // Happy DOM's NodeList uses its backing array for indexed properties and
    // traversal. Resolve that array against the current form on each access.
    const liveItems = new Proxy<Item[]>([], {
      get(_target, key, receiver) {
        return Reflect.get(items(), key, receiver);
      },
      ownKeys: () => Reflect.ownKeys(items()),
      getOwnPropertyDescriptor: (_target, key) =>
        Reflect.getOwnPropertyDescriptor(items(), key),
    });
    // Happy DOM types the list as controls-only; the form getter also uses
    // RadioNodeList for matching images.
    return new view.RadioNodeList(symbols.illegalConstructor, liveItems);
  }

  view.HTMLFormControlCollection.prototype.namedItem = function (name) {
    // The collection's owner is stored in Happy DOM's internal slot.
    const { [symbols.ownerElement]: form } = this as unknown as {
      [symbols.ownerElement]: Form;
    };
    return namedItem(String(name), () => form[symbols.getFormControlItems]());
  };

  const pastNames = new WeakMap<Form, Map<string, NamedItem>>();
  const rememberedOwners = new WeakMap<NamedItem, Form>();
  const watched = new WeakSet<NamedItem>();
  const namedOwner = (item: NamedItem) =>
    item instanceof view.HTMLImageElement
      ? item.closest('form')
      : formOwner(item, symbols);

  function forgetIfReassociated(element: HappyDom.Element) {
    const item = element as NamedItem;
    const owner = rememberedOwners.get(item);
    if (!owner || namedOwner(item) === owner) return;
    const names = pastNames.get(owner);
    if (names) {
      for (const [name, remembered] of names) {
        if (remembered === item) names.delete(name);
      }
    }
    rememberedOwners.delete(item);
  }

  function remember(form: Form, item: NamedItem) {
    forgetIfReassociated(item);
    rememberedOwners.set(item, form);
    if (item.isConnected && item.hasAttribute('form'))
      watchFormIds(item, symbols, forgetIfReassociated);
    if (watched.has(item)) return;
    watched.add(item);
    // Drop aliases at the ownership change itself, even if the control
    // returns to this form before the next named lookup.
    afterControlConnection(item, symbols.connectedToNode, forgetIfReassociated);
    afterControlConnection(
      item,
      symbols.disconnectedFromNode,
      forgetIfReassociated,
    );
    const reportMutation = item[symbols.reportMutation];
    item[symbols.reportMutation] = function (record) {
      if (record.attributeName === 'form') {
        forgetIfReassociated(this);
        if (
          rememberedOwners.has(this) &&
          this.isConnected &&
          this.hasAttribute('form')
        )
          watchFormIds(this, symbols, forgetIfReassociated);
      }
      reportMutation.call(this, record);
    };
  }

  function getFormNamedItem(this: Form, name: string) {
    const form = this[symbols.proxy] ?? this;
    name = String(name);
    let names = pastNames.get(form);
    const previous = names?.get(name);
    if (previous && namedOwner(previous) !== form) names?.delete(name);

    const item =
      namedItem(name, () => form[symbols.getFormControlItems]()) ??
      namedItem(name, () =>
        [
          ...unshadowForm(form).querySelectorAll<HappyDom.HTMLImageElement>(
            'img',
          ),
        ].filter(
          (image) =>
            image instanceof view.HTMLImageElement &&
            image.closest('form') === form,
        ),
      );
    if (!item) return names?.get(name) ?? null;
    if (item instanceof view.HTMLElement) {
      if (!names) {
        const aliases = new Map<string, NamedItem>();
        names = aliases;
        pastNames.set(form, aliases);
        const forgetReassociatedControls = () => {
          for (const control of aliases.values()) forgetIfReassociated(control);
        };
        const reportMutation = form[symbols.reportMutation];
        form[symbols.reportMutation] = function (record) {
          if (record.attributeName === 'id') forgetReassociatedControls();
          reportMutation.call(this, record);
        };
        const disconnected = form[symbols.disconnectedFromDocument];
        form[symbols.disconnectedFromDocument] = function () {
          disconnected.call(this);
          forgetReassociatedControls();
        };
      }
      names.set(name, item);
      remember(form, item);
    }
    return item;
  }
  prototype[symbols.getFormControlNamedItem] =
    getFormNamedItem as Form[typeof symbols.getFormControlNamedItem];

  // Happy DOM resolves built-ins before calling its named property hook.
  // Wrap the constructor so all DOM references use a single proxy that can
  // resolve named controls first, including for cloned and detached forms.
  Object.defineProperty(prototype, formTarget, {
    configurable: true,
    get(this: Form) {
      return this;
    },
  });
  const FormElement = new Proxy(nativeForm, {
    construct(target, args, newTarget) {
      const inner = Reflect.construct(target, args, newTarget) as Form;
      const raw = unshadowForm(inner);
      function shadow(key: PropertyKey) {
        return !readingDom && typeof key === 'string' && key in raw
          ? getFormNamedItem.call(raw, key)
          : null;
      }
      const form = new Proxy(inner, {
        get(target, key) {
          return shadow(key) ?? Reflect.get(target, key);
        },
        getOwnPropertyDescriptor(target, key) {
          const item = shadow(key);
          if (item)
            return {
              value: item,
              writable: false,
              enumerable: false,
              configurable: true,
            };
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      });
      inner[symbols.proxy] = form;
      inner[symbols.formNode] = form;
      return form;
    },
  });
  Object.defineProperty(prototype, 'constructor', { value: FormElement });
  const setFormConstructor = (window: HappyDom.BrowserWindow) =>
    Object.defineProperty(window, 'HTMLFormElement', { value: FormElement });
  setFormConstructor(view);
  if (Object.is(globalThis.HTMLFormElement, nativeForm))
    Object.defineProperty(globalThis, 'HTMLFormElement', {
      value: FormElement,
    });
  const createElementNS = view.Document.prototype.createElementNS;
  view.Document.prototype.createElementNS = function (
    this: HappyDom.Document,
    ...args: Parameters<HappyDom.Document['createElementNS']>
  ) {
    const [namespace, name] = args;
    const window = this[symbols.defaultView];
    if (
      namespace === 'http://www.w3.org/1999/xhtml' &&
      name === 'form' &&
      window?.HTMLFormElement === nativeForm
    )
      setFormConstructor(window);
    return createElementNS.apply(this, args);
  };
}
