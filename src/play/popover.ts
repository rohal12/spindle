import type * as HappyDom from 'happy-dom';
import {
  afterControlAttributeChange,
  afterControlConnection,
  findExactId,
  formTree,
  type Submitter,
} from './form-data';
import { invalidateFormState } from './form-state';

const invokerTypes = new Set(['button', 'submit', 'reset', 'image']);

function popoverMode(value: string | null) {
  switch (value?.toLowerCase()) {
    case undefined:
      return null;
    case '':
    case 'auto':
      return 'auto';
    case 'hint':
      return 'hint';
    default:
      return 'manual';
  }
}

export function installPopoverActivation(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const open = new WeakSet<HappyDom.Element>();
  type Popover = { element: HappyDom.HTMLElement; invoker: Submitter };
  const stacks = new WeakMap<
    HappyDom.Document,
    { auto: Popover[]; hint: Popover[] }
  >();
  const stylesheet = new view.CSSStyleSheet();
  stylesheet.replaceSync(
    ':where([popover]:not(:popover-open):not(dialog[open])) { display: none; }',
  );

  const prototype = view.HTMLElement.prototype;
  const hide = (element: HappyDom.Element) => {
    if (open.delete(element)) invalidateFormState(element, symbols);
  };
  const hideAfter = (stack: Popover[], index: number) => {
    for (const { element } of stack.splice(index + 1)) hide(element);
  };
  const close = (element: HappyDom.Element) => {
    if (!open.has(element)) return;
    const stack = stacks.get(element.ownerDocument);
    if (!stack) {
      hide(element);
      return;
    }
    const autoIndex = stack.auto.findIndex((item) => item.element === element);
    if (autoIndex >= 0) {
      const closing = stack.auto.slice(autoIndex);
      const hintIndex = stack.hint.findIndex((item) =>
        closing.some(
          ({ element }) =>
            element.contains(item.element) || element.contains(item.invoker),
        ),
      );
      if (hintIndex >= 0) hideAfter(stack.hint, hintIndex - 1);
      hideAfter(stack.auto, autoIndex - 1);
      return;
    }
    const hintIndex = stack.hint.findIndex((item) => item.element === element);
    if (hintIndex >= 0) hideAfter(stack.hint, hintIndex - 1);
    else hide(element);
  };
  afterControlConnection(prototype, symbols.disconnectedFromDocument, close);
  afterControlAttributeChange(
    prototype,
    symbols,
    (element, attribute, previous) => {
      if (
        attribute.namespaceURI === null &&
        attribute.localName === 'popover' &&
        popoverMode(element.getAttribute('popover')) !==
          popoverMode(previous?.value ?? null)
      )
        close(element);
    },
  );

  function activate(invoker: Submitter, source: HappyDom.Node) {
    if (!invoker.isConnected || !invokerTypes.has(invoker.type)) return;
    const commandId =
      invoker instanceof view.HTMLButtonElement
        ? invoker.getAttribute('commandfor')
        : null;
    const id = commandId ?? invoker.getAttribute('popovertarget');
    const target =
      (commandId === null ? invoker.popoverTargetElement : null) ??
      (id ? findExactId(formTree(invoker, symbols), id) : null);
    if (
      !(target instanceof view.HTMLElement) ||
      !target.isConnected ||
      target.ownerDocument !== invoker.ownerDocument ||
      !target.hasAttribute('popover') ||
      (invoker.contains(target) && target.contains(source))
    )
      return;
    const targetAction = invoker
      .getAttribute('popovertargetaction')
      ?.toLowerCase();
    const action =
      commandId === null
        ? targetAction === 'show' || targetAction === 'hide'
          ? targetAction
          : 'toggle'
        : invoker.getAttribute('command')?.toLowerCase();
    const showing = open.has(target);
    if (action === 'hide' || action === 'hide-popover') close(target);
    else if (action === 'toggle' || action === 'toggle-popover') {
      if (showing) close(target);
      else show(target, invoker);
    } else if (!showing && (action === 'show' || action === 'show-popover')) {
      show(target, invoker);
    }
  }

  function show(element: HappyDom.HTMLElement, invoker: Submitter) {
    if (element instanceof view.HTMLDialogElement && element.open) return;
    const mode = popoverMode(element.getAttribute('popover'));
    if (mode === 'auto' || mode === 'hint') {
      const document = element.ownerDocument;
      let stack = stacks.get(document);
      if (!stack) {
        stack = { auto: [], hint: [] };
        stacks.set(document, stack);
      }
      if (mode === 'auto') hideAfter(stack.hint, -1);
      const list = stack[mode];
      let ancestor = list.length - 1;
      for (; ancestor >= 0; ancestor--) {
        const parent = list[ancestor]!.element;
        if (parent.contains(element) || parent.contains(invoker)) break;
      }
      hideAfter(list, ancestor);
      list.push({ element, invoker });
    }
    open.add(element);
    invalidateFormState(element, symbols);
  }

  return {
    activate,
    isOpen: (element: HappyDom.Element) => open.has(element),
    stylesheet,
  };
}
