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

export function installPopoverActivation(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const open = new WeakSet<HappyDom.Element>();
  const stylesheet = new view.CSSStyleSheet();
  stylesheet.replaceSync(
    ':where([popover]:not(:popover-open)) { display: none; }',
  );

  const prototype = view.HTMLElement.prototype;
  const close = (element: HappyDom.Element) => {
    if (open.delete(element)) invalidateFormState(element, symbols);
  };
  afterControlConnection(prototype, symbols.disconnectedFromDocument, close);
  afterControlAttributeChange(
    prototype,
    symbols,
    (element, attribute, previous) => {
      if (
        attribute.namespaceURI === null &&
        attribute.localName === 'popover' &&
        element.getAttribute('popover') !== previous?.value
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
      else show(target);
    } else if (!showing && (action === 'show' || action === 'show-popover')) {
      show(target);
    }
  }

  function show(element: HappyDom.HTMLElement) {
    open.add(element);
    invalidateFormState(element, symbols);
  }

  return {
    activate,
    isOpen: (element: HappyDom.Element) => open.has(element),
    stylesheet,
  };
}
