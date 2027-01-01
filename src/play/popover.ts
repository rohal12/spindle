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
type PopoverSource = HappyDom.HTMLElement | null;
type ToggleState = 'open' | 'closed';
type PopoverOptions = { source?: PopoverSource };
type ToggleOptions = PopoverOptions & { force?: boolean };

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
  type Popover = { element: HappyDom.HTMLElement; source: PopoverSource };
  const stacks = new WeakMap<
    HappyDom.Document,
    { auto: Popover[]; hint: Popover[] }
  >();
  const stylesheet = new view.CSSStyleSheet();
  stylesheet.replaceSync(
    ':where([popover]:not(:popover-open):not(dialog[open])) { display: none; }',
  );

  const prototype = view.HTMLElement.prototype;
  const modalDialogs = new WeakSet<HappyDom.HTMLDialogElement>();
  const dialogPrototype = view.HTMLDialogElement.prototype;
  const showModal = dialogPrototype.showModal;
  dialogPrototype.showModal = function () {
    if (!this.open) modalDialogs.add(this);
    showModal.call(this);
  };
  afterControlAttributeChange(dialogPrototype, symbols, (dialog, attribute) => {
    if (
      attribute.namespaceURI === null &&
      attribute.localName === 'open' &&
      !dialog.open
    )
      modalDialogs.delete(dialog);
  });
  class ToggleEvent extends view.Event {
    readonly oldState: string;
    readonly newState: string;
    readonly source: PopoverSource;

    constructor(
      type: string,
      init: HappyDom.IEventInit &
        PopoverOptions & { oldState?: string; newState?: string } = {},
    ) {
      super(type, init);
      this.oldState = String(init.oldState ?? '');
      this.newState = String(init.newState ?? '');
      this.source = init.source ?? null;
    }
  }
  Object.defineProperty(view, 'ToggleEvent', {
    configurable: true,
    writable: true,
    value: ToggleEvent,
  });
  Object.defineProperty(globalThis, 'ToggleEvent', {
    configurable: true,
    writable: true,
    value: ToggleEvent,
  });

  const pending = new WeakMap<
    HappyDom.HTMLElement,
    { oldState: ToggleState; newState: ToggleState; source: PopoverSource }
  >();
  const dispatching = new WeakSet<HappyDom.HTMLElement>();
  const dispatchingDocuments = new WeakSet<HappyDom.Document>();
  function beforeToggle(
    element: HappyDom.HTMLElement,
    newState: ToggleState,
    source: PopoverSource,
  ) {
    if (dispatching.has(element)) return true;
    const document = element.ownerDocument;
    const alreadyDispatching = dispatchingDocuments.has(document);
    dispatching.add(element);
    dispatchingDocuments.add(document);
    try {
      return element.dispatchEvent(
        new ToggleEvent('beforetoggle', {
          oldState: newState === 'open' ? 'closed' : 'open',
          newState,
          source,
          cancelable: newState === 'open',
        }),
      );
    } finally {
      dispatching.delete(element);
      if (!alreadyDispatching) dispatchingDocuments.delete(document);
    }
  }
  function queueToggle(
    element: HappyDom.HTMLElement,
    newState: ToggleState,
    source: PopoverSource,
  ) {
    const queued = pending.get(element);
    if (queued) {
      queued.newState = newState;
      queued.source = source;
      return;
    }
    const change = {
      oldState: newState === 'open' ? 'closed' : 'open',
      newState,
      source,
    } as const;
    pending.set(element, change);
    view.setTimeout(() => {
      pending.delete(element);
      element.dispatchEvent(new ToggleEvent('toggle', change));
    }, 0);
  }
  const hide = (element: HappyDom.HTMLElement, source: PopoverSource) => {
    if (!open.has(element)) return;
    if (element.isConnected) beforeToggle(element, 'closed', source);
    if (!open.delete(element)) return;
    invalidateFormState(element, symbols);
    if (element.isConnected) queueToggle(element, 'closed', source);
  };
  const hideAfter = (
    stack: Popover[],
    index: number,
    source: PopoverSource = null,
  ) => {
    const closing = stack.splice(index + 1);
    const target = closing[0]?.element;
    for (const { element } of closing.reverse())
      hide(element, element === target ? source : null);
  };
  const close = (
    element: HappyDom.HTMLElement,
    source: PopoverSource = null,
  ) => {
    if (!open.has(element)) return;
    const stack = stacks.get(element.ownerDocument);
    if (!stack) {
      hide(element, source);
      return;
    }
    const autoIndex = stack.auto.findIndex((item) => item.element === element);
    if (autoIndex >= 0) {
      const closing = stack.auto.slice(autoIndex);
      const hintIndex = stack.hint.findIndex((item) =>
        closing.some(
          ({ element }) =>
            element.contains(item.element) ||
            (item.source !== null && element.contains(item.source)),
        ),
      );
      if (hintIndex >= 0) hideAfter(stack.hint, hintIndex - 1);
      hideAfter(stack.auto, autoIndex - 1, source);
      return;
    }
    const hintIndex = stack.hint.findIndex((item) => item.element === element);
    if (hintIndex >= 0) hideAfter(stack.hint, hintIndex - 1, source);
    else hide(element, source);
  };
  afterControlConnection(
    prototype,
    symbols.disconnectedFromDocument,
    (element) => close(element),
  );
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
    if (action === 'hide' || action === 'hide-popover') close(target, invoker);
    else if (action === 'toggle' || action === 'toggle-popover') {
      if (showing) close(target, invoker);
      else show(target, invoker);
    } else if (!showing && (action === 'show' || action === 'show-popover')) {
      show(target, invoker);
    }
  }

  function requirePopover(element: HappyDom.HTMLElement) {
    if (!element.hasAttribute('popover'))
      throw new view.DOMException(
        'The element has no popover attribute',
        'NotSupportedError',
      );
  }
  function availableMode(element: HappyDom.HTMLElement, scripted: boolean) {
    if (scripted) requirePopover(element);
    if (
      element.isConnected &&
      !(element instanceof view.HTMLDialogElement && modalDialogs.has(element))
    )
      return popoverMode(element.getAttribute('popover'));
    if (scripted)
      throw new view.DOMException(
        'The popover cannot be shown in its current state',
        'InvalidStateError',
      );
    return null;
  }
  function show(
    element: HappyDom.HTMLElement,
    source: PopoverSource,
    scripted = false,
  ) {
    if (!availableMode(element, scripted) || open.has(element)) return;
    if (dispatchingDocuments.has(element.ownerDocument)) {
      if (scripted)
        throw new view.DOMException(
          'A popover is already changing state',
          'InvalidStateError',
        );
      return;
    }
    if (!beforeToggle(element, 'open', source)) return;
    const mode = availableMode(element, scripted);
    if (!mode) return;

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
        if (parent.contains(element) || (source && parent.contains(source)))
          break;
      }
      hideAfter(list, ancestor);
      // Closing another popover can run story code that changes this one.
      if (availableMode(element, scripted) !== mode) {
        if (scripted)
          throw new view.DOMException(
            'The popover mode changed while opening',
            'InvalidStateError',
          );
        return;
      }
      list.push({ element, source });
    }
    open.add(element);
    invalidateFormState(element, symbols);
    queueToggle(element, 'open', source);
  }

  function checkSource(source: PopoverSource) {
    if (source !== null && !(source instanceof view.HTMLElement))
      throw new view.TypeError('The popover source must be an HTMLElement');
  }

  function hideScripted(element: HappyDom.HTMLElement, source?: PopoverSource) {
    requirePopover(element);
    close(element, source);
    requirePopover(element);
  }

  function toggle(
    element: HappyDom.HTMLElement,
    force: boolean | undefined,
    source: PopoverSource = null,
  ) {
    checkSource(source);
    requirePopover(element);
    if (!element.isConnected)
      throw new view.DOMException(
        'The popover is disconnected',
        'InvalidStateError',
      );
    if (force ?? !open.has(element)) show(element, source, true);
    else hideScripted(element, source);
    return open.has(element);
  }

  Object.defineProperties(prototype, {
    showPopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement, options?: PopoverOptions) {
        const source = options?.source ?? null;
        checkSource(source);
        show(this, source, true);
      },
    },
    hidePopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement) {
        hideScripted(this);
      },
    },
    togglePopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement, options?: boolean | ToggleOptions) {
        const settings =
          options == null ||
          typeof options === 'object' ||
          typeof options === 'function'
            ? (options as ToggleOptions | null | undefined)
            : { force: Boolean(options) };
        const force = settings?.force;
        return toggle(
          this,
          force === undefined ? undefined : Boolean(force),
          settings?.source,
        );
      },
    },
  });

  return {
    activate,
    isOpen: (element: HappyDom.Element) => open.has(element),
    stylesheet,
  };
}
