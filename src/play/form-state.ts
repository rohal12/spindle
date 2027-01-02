import type * as HappyDom from 'happy-dom';
import {
  afterControlAttributeChange,
  formControls,
  isDisabledControl,
  isDisabledOption,
  selectSize,
  type Control,
} from './form-data';
import { textareaLineEndings } from './textarea-value';
import { radioGroup } from './radio-group';
import { unshadowForm } from '../utils/unshadow-form';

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
  if (element[symbols.isConnected]) {
    const document = element[symbols.ownerDocument];
    document[symbols.clearCache]();
    document[symbols.clearComputedStyleCache]();
  } else {
    unshadowForm(element).getRootNode()[symbols.clearCache]();
  }
}

export async function installFormState(
  view: HappyDom.BrowserWindow,
  symbols: Symbols,
  topLayer: {
    isOpen: (element: HappyDom.Element) => boolean;
    isModal: (element: HappyDom.Element) => boolean;
  },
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
  const isControl = (element: HappyDom.Element): element is Control =>
    element instanceof view.HTMLInputElement ||
    element instanceof view.HTMLButtonElement ||
    element instanceof view.HTMLTextAreaElement ||
    element instanceof view.HTMLSelectElement;
  matcher.matchPseudoItem = function (
    scope,
    element,
    children,
    pseudo,
    ignoreErrors,
  ) {
    if (pseudo.name === 'popover-open' && !pseudo.arguments)
      return topLayer.isOpen(element) ? { priorityWeight: 10 } : null;
    if (pseudo.name === 'modal' && !pseudo.arguments)
      return topLayer.isModal(element) ? { priorityWeight: 10 } : null;
    if (pseudo.name === 'indeterminate' && !pseudo.arguments) {
      const mixed =
        element instanceof view.HTMLInputElement
          ? (element.type === 'checkbox' && element.indeterminate) ||
            (element.type === 'radio' &&
              !radioGroup(element, symbols).some((radio) => radio.checked))
          : element instanceof view.HTMLProgressElement &&
            !element.hasAttribute('value');
      return mixed ? { priorityWeight: 10 } : null;
    }
    if (
      (pseudo.name === 'enabled' || pseudo.name === 'disabled') &&
      !pseudo.arguments
    ) {
      let disabled: boolean | undefined;
      if (isControl(element) || element instanceof view.HTMLFieldSetElement)
        disabled = isDisabledControl(element);
      else if (element instanceof view.HTMLOptionElement)
        disabled = isDisabledOption(element);
      else if (element instanceof view.HTMLOptGroupElement)
        disabled = element.disabled;
      return disabled === (pseudo.name === 'disabled')
        ? { priorityWeight: 10 }
        : null;
    }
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
      } else if (isControl(element)) {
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
  const optgroup = view.HTMLOptGroupElement.prototype;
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
  trackSetter(input, 'indeterminate');
  trackSetter(input, 'files');
  trackSetter(select, 'selectedIndex');
  trackSetter(option, 'selected');
  Object.defineProperty(select, 'value', {
    ...Object.getOwnPropertyDescriptor(select, 'value'),
    set(this: HappyDom.HTMLSelectElement, value: string) {
      const expected = `${value}`;
      this.selectedIndex = Array.from(this.options).findIndex(
        (option) => option.value === expected,
      );
    },
  });
  select[symbols.updateSelectedness] = function (preferred) {
    const options = Array.from(this.options);
    if (this.multiple) {
      this[symbols.selectedIndex] = options.findIndex(
        (option) => option.selected,
      );
      return;
    }
    let selected = options.length - 1;
    while (
      selected >= 0 &&
      (preferred
        ? options[selected] !== preferred
        : !options[selected]!.selected)
    )
      selected--;
    if (selected === -1 && selectSize(this) === 1)
      selected = options.findIndex((option) => !isDisabledOption(option));
    // Keep the chosen option or the dropdown default without dirtying it.
    for (const [index, option] of options.entries())
      option[symbols.selectedness] = index === selected;
    this[symbols.selectedIndex] = selected;
  };
  trackSetter(textarea, 'value', (value) =>
    textareaLineEndings(String(value === null ? '' : value)),
  );
  trackSetter(textarea, 'defaultValue');

  Object.defineProperties(option, {
    defaultSelected: {
      configurable: true,
      enumerable: true,
      get(this: HappyDom.HTMLOptionElement) {
        return this.hasAttribute('selected');
      },
      set(this: HappyDom.HTMLOptionElement, value: boolean) {
        this.toggleAttribute('selected', Boolean(value));
      },
    },
    text: {
      ...Object.getOwnPropertyDescriptor(option, 'text'),
      get(this: HappyDom.HTMLOptionElement) {
        const walker = this.ownerDocument.createTreeWalker(
          this,
          view.NodeFilter.SHOW_ELEMENT | view.NodeFilter.SHOW_TEXT,
          {
            acceptNode: (node) =>
              node.nodeType === view.Node.TEXT_NODE
                ? view.NodeFilter.FILTER_ACCEPT
                : (node as HappyDom.Element).localName === 'script'
                  ? view.NodeFilter.FILTER_REJECT
                  : view.NodeFilter.FILTER_SKIP,
          },
        );
        let text = '';
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          text += node.textContent;
        return text.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '');
      },
      set(this: HappyDom.HTMLOptionElement, value: string) {
        this.textContent = `${value}`;
      },
    },
    label: {
      configurable: true,
      enumerable: true,
      get(this: HappyDom.HTMLOptionElement) {
        return this.getAttribute('label') ?? this.text;
      },
      set(this: HappyDom.HTMLOptionElement, value: string) {
        this.setAttribute('label', value);
      },
    },
    value: {
      ...Object.getOwnPropertyDescriptor(option, 'value'),
      get(this: HappyDom.HTMLOptionElement) {
        return this.getAttribute('value') ?? this.text;
      },
    },
  });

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
    optgroup,
    fieldset,
    form,
  ]) {
    afterControlAttributeChange(
      prototype,
      symbols,
      (element, attribute, previous) => {
        if (
          attribute.namespaceURI !== null ||
          !relevantAttributes.has(attribute.localName)
        )
          return;
        if (
          attribute.localName === 'disabled' &&
          element.hasAttribute('disabled') !== Boolean(previous) &&
          (element instanceof view.HTMLOptionElement ||
            element instanceof view.HTMLOptGroupElement)
        ) {
          const owner = element.closest('select');
          if (
            owner instanceof view.HTMLSelectElement &&
            owner.selectedIndex === -1 &&
            !owner.multiple
          )
            owner[symbols.updateSelectedness]();
        }
        invalidate(element);
      },
    );
  }
}
