import type * as HappyDom from 'happy-dom';
import {
  afterControlAttributeChange,
  formControls,
  type Control,
} from './form-data';
import { textareaLineEndings } from './textarea-value';

type Symbols = typeof HappyDom.PropertySymbol;
const controlSelector = 'input, button, select, textarea';
const placeholderTypes = new Set([
  'text',
  'search',
  'tel',
  'url',
  'email',
  'password',
  'number',
]);

export function invalidateFormState(
  element: HappyDom.Element,
  symbols: Symbols,
) {
  element[symbols.clearCache]();
  if (element.isConnected) {
    const document = element.ownerDocument;
    document[symbols.clearCache]();
    document[symbols.clearComputedStyleCache]();
  } else {
    element.getRootNode()[symbols.clearCache]();
  }
}

export async function installFormState(
  view: HappyDom.BrowserWindow,
  symbols: Symbols,
) {
  const { default: SelectorItem } =
    await import('happy-dom/lib/query-selector/SelectorItem.js');
  // DOM queries and the computed-style cascade share this matcher.
  type PseudoMatcher = (
    scope: HappyDom.Element | HappyDom.DocumentFragment | null,
    element: HappyDom.Element,
    children: HappyDom.Element[],
    pseudo: { name: string; arguments?: unknown },
    ignoreErrors?: boolean,
  ) => { priorityWeight: number } | null;
  const matcher = SelectorItem.prototype as unknown as {
    matchPseudoItem: PseudoMatcher;
  };
  const { matchPseudoItem } = matcher;
  matcher.matchPseudoItem = function (
    scope,
    element,
    children,
    pseudo,
    ignoreErrors,
  ) {
    if (pseudo.name === 'placeholder-shown' && !pseudo.arguments) {
      const showsPlaceholder =
        (element instanceof view.HTMLTextAreaElement ||
          (element instanceof view.HTMLInputElement &&
            placeholderTypes.has(element.type))) &&
        element.hasAttribute('placeholder') &&
        element.value === '';
      return showsPlaceholder ? { priorityWeight: 10 } : null;
    }
    if (
      (pseudo.name === 'valid' || pseudo.name === 'invalid') &&
      !pseudo.arguments
    ) {
      let valid: boolean | undefined;
      const isValid = (control: Control) =>
        !control.willValidate || control.validity.valid;
      if (element instanceof view.HTMLFormElement) {
        valid = formControls(element, symbols).owned().every(isValid);
      } else if (element instanceof view.HTMLFieldSetElement) {
        valid = Array.from(
          element.querySelectorAll<Control>(controlSelector),
        ).every(isValid);
      } else if (
        element instanceof view.HTMLInputElement ||
        element instanceof view.HTMLButtonElement ||
        element instanceof view.HTMLTextAreaElement ||
        element instanceof view.HTMLSelectElement
      ) {
        if (element.willValidate) valid = element.validity.valid;
      }
      return valid === (pseudo.name === 'valid')
        ? { priorityWeight: 10 }
        : null;
    }
    return matchPseudoItem.call(
      this,
      scope,
      element,
      children,
      pseudo,
      ignoreErrors,
    );
  };

  const invalidate = (element: HappyDom.Element) =>
    invalidateFormState(element, symbols);
  const input = view.HTMLInputElement.prototype;
  const select = view.HTMLSelectElement.prototype;
  const textarea = view.HTMLTextAreaElement.prototype;
  const button = view.HTMLButtonElement.prototype;
  const option = view.HTMLOptionElement.prototype;
  const fieldset = view.HTMLFieldSetElement.prototype;
  const form = view.HTMLFormElement.prototype;

  function trackSetter(
    prototype: HappyDom.Element,
    name: string,
    normalize?: (value: unknown) => string,
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      get: normalize
        ? function (this: HappyDom.Element) {
            return normalize(descriptor.get!.call(this));
          }
        : descriptor.get,
      set(this: HappyDom.Element, next: unknown) {
        descriptor.set!.call(this, normalize ? normalize(next) : next);
        invalidate(this);
      },
    });
  }
  trackSetter(input, 'value');
  trackSetter(input, 'checked');
  trackSetter(input, 'files');
  trackSetter(select, 'value');
  trackSetter(select, 'selectedIndex');
  trackSetter(option, 'selected');
  trackSetter(textarea, 'value', (value) =>
    textareaLineEndings(String(value === null ? '' : value)),
  );
  trackSetter(textarea, 'defaultValue');

  for (const prototype of [input, select, textarea, button]) {
    const { setCustomValidity } = prototype;
    prototype.setCustomValidity = function (this: Control, message) {
      setCustomValidity.call(this, message);
      invalidate(this);
    };
  }
  const relevantAttributes = new Set([
    'checked',
    'disabled',
    'form',
    'id',
    'max',
    'maxlength',
    'min',
    'minlength',
    'multiple',
    'name',
    'pattern',
    'placeholder',
    'readonly',
    'required',
    'selected',
    'size',
    'step',
    'type',
    'value',
    'command',
    'commandfor',
  ]);
  for (const prototype of [
    input,
    select,
    textarea,
    button,
    option,
    fieldset,
    form,
  ]) {
    afterControlAttributeChange(prototype, symbols, (element, attribute) => {
      if (
        attribute.namespaceURI === null &&
        relevantAttributes.has(attribute.localName)
      )
        invalidate(element);
    });
  }
}
