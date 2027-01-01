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
  function beforeToggle(
    element: HappyDom.HTMLElement,
    newState: ToggleState,
    source: PopoverSource,
  ) {
    if (dispatching.has(element)) return true;
    dispatching.add(element);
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

  function canShow(element: HappyDom.HTMLElement) {
    return (
      element.isConnected &&
      !(element instanceof view.HTMLDialogElement && element.open)
    );
  }
  function show(element: HappyDom.HTMLElement, source: PopoverSource) {
    if (!canShow(element) || open.has(element)) return;
    const mode = popoverMode(element.getAttribute('popover'));
    if (!mode || !beforeToggle(element, 'open', source)) return;
    if (
      !canShow(element) ||
      open.has(element) ||
      mode !== popoverMode(element.getAttribute('popover'))
    )
      return;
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
      list.push({ element, source });
    }
    open.add(element);
    invalidateFormState(element, symbols);
    queueToggle(element, 'open', source);
  }

  function toggle(
    element: HappyDom.HTMLElement,
    force: boolean | undefined,
    source: PopoverSource = null,
  ) {
    if (source !== null && !(source instanceof view.HTMLElement))
      throw new view.TypeError('The popover source must be an HTMLElement');
    if (!element.hasAttribute('popover'))
      throw new view.DOMException(
        'The element has no popover attribute',
        'NotSupportedError',
      );
    if (force ?? !open.has(element)) {
      if (!canShow(element))
        throw new view.DOMException(
          'The popover cannot be shown in its current state',
          'InvalidStateError',
        );
      show(element, source);
    } else close(element, source);
    return open.has(element);
  }

  Object.defineProperties(prototype, {
    showPopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement, options?: PopoverOptions) {
        toggle(this, true, options?.source);
      },
    },
    hidePopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement) {
        toggle(this, false);
      },
    },
    togglePopover: {
      configurable: true,
      writable: true,
      value(this: HappyDom.HTMLElement, options?: boolean | ToggleOptions) {
        const force = typeof options === 'boolean' ? options : options?.force;
        return toggle(
          this,
          force === undefined ? undefined : Boolean(force),
          typeof options === 'object' ? options?.source : null,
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
