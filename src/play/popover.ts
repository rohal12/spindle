import type * as HappyDom from 'happy-dom';
import {
  afterControlAttributeChange,
  afterControlConnection,
  findExactId,
  formTree,
  type Submitter,
} from './form-data';
import { invalidateFormState } from './form-state';
import { unshadowForm } from '../utils/unshadow-form';
import {
  composedElements,
  composedParent,
  FOCUSABLE_SELECTOR,
  hasInertAncestor,
  isRendered,
} from '../utils/element-visibility';

const invokerTypes = new Set(['button', 'submit', 'reset', 'image']);
const popoverCommands = new Set([
  'show-popover',
  'hide-popover',
  'toggle-popover',
]);
const dialogCommands = new Set(['show-modal', 'close', 'request-close']);
type PopoverSource = HappyDom.HTMLElement | null;
type Dialog = HappyDom.HTMLDialogElement;
type FocusTarget = HappyDom.HTMLElement | HappyDom.SVGElement;
type ToggleState = 'open' | 'closed';
type PopoverOptions = { source?: PopoverSource };
type ToggleOptions = PopoverOptions & { force?: boolean };

function containsComposed(
  root: HappyDom.Element,
  node: HappyDom.Element | null,
) {
  for (
    let at = node as unknown as Element | null;
    at;
    at = composedParent(at)
  ) {
    if (at === (root as unknown as Element)) return true;
  }
  return false;
}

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

export async function installPopoverActivation(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const { default: HTMLElementUtility } =
    await import('happy-dom/lib/nodes/html-element/HTMLElementUtility.js');
  const open = new WeakSet<HappyDom.Element>();
  const previousFocus = new WeakMap<
    HappyDom.HTMLElement,
    HappyDom.HTMLElement
  >();
  type Popover = { element: HappyDom.HTMLElement; source: PopoverSource };
  function popoverAncestor(
    list: Popover[],
    element: HappyDom.HTMLElement,
    source: PopoverSource = null,
  ) {
    for (let index = list.length - 1; index >= 0; index--) {
      const parent = list[index]!.element;
      if (containsComposed(parent, element) || containsComposed(parent, source))
        return index;
    }
    return -1;
  }
  const stacks = new WeakMap<
    HappyDom.Document,
    { auto: Popover[]; hint: Popover[] }
  >();
  const stylesheet = new view.CSSStyleSheet();
  stylesheet.replaceSync(
    ':where([popover]:not(:popover-open):not(dialog[open])) { display: none; }',
  );

  const prototype = view.HTMLElement.prototype;
  const modalDialogs = new WeakMap<HappyDom.Document, Dialog[]>();
  const dialogFocus = new WeakMap<Dialog, FocusTarget>();
  function topModal(element: HappyDom.Element) {
    const stack = modalDialogs.get(element[symbols.ownerDocument]);
    return stack?.[stack.length - 1];
  }
  const blockedByModal = (element: FocusTarget, modal: Dialog) =>
    !containsComposed(modal, element) ||
    hasInertAncestor(
      element as unknown as Element,
      modal as unknown as Element,
    );
  const isModal = (element: HappyDom.Element) =>
    element instanceof view.HTMLDialogElement &&
    (modalDialogs.get(element[symbols.ownerDocument])?.includes(element) ??
      false);
  function forgetDialog(dialog: Dialog) {
    dialogFocus.delete(dialog);
    const stack = modalDialogs.get(dialog[symbols.ownerDocument]);
    const index = stack?.indexOf(dialog) ?? -1;
    if (index >= 0) {
      stack!.splice(index, 1);
      invalidateFormState(dialog, symbols);
    }
  }
  const dialogPrototype = view.HTMLDialogElement.prototype;
  afterControlConnection(
    dialogPrototype,
    symbols.disconnectedFromDocument,
    forgetDialog,
  );
  afterControlAttributeChange(dialogPrototype, symbols, (dialog, attribute) => {
    if (
      attribute.namespaceURI === null &&
      attribute.localName === 'open' &&
      !dialog.open
    )
      forgetDialog(dialog);
  });
  const nativeInert: unknown = Reflect.get(HTMLElementUtility, 'isInert');
  if (typeof nativeInert === 'function') {
    // A top-layer modal escapes inertness inherited from outside the dialog.
    Reflect.set(HTMLElementUtility, 'isInert', (element: FocusTarget) => {
      const modal = topModal(element);
      return modal
        ? blockedByModal(element, modal)
        : nativeInert.call(HTMLElementUtility, element);
    });
  } else {
    for (const element of [prototype, view.SVGElement.prototype]) {
      const focus = element.focus;
      element.focus = function (this: FocusTarget) {
        const modal = topModal(this);
        if (!modal || !blockedByModal(this, modal)) focus.call(this);
      };
    }
  }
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
  class CommandEvent extends view.Event {
    readonly command: string;
    readonly source: HappyDom.Element | null;

    constructor(
      type: string,
      init: HappyDom.IEventInit & {
        command?: string;
        source?: HappyDom.Element | null;
      } = {},
    ) {
      super(type, init);
      this.command = String(init.command ?? '');
      this.source = init.source ?? null;
    }
  }
  for (const event of [ToggleEvent, CommandEvent]) {
    for (const target of [view, globalThis]) {
      Object.defineProperty(target, event.name, {
        configurable: true,
        writable: true,
        value: event,
      });
    }
  }

  function reflectTarget(
    prototype: Submitter,
    property: 'popoverTargetElement' | 'commandForElement',
    attributeName: string,
  ) {
    const targets = new WeakMap<Submitter, HappyDom.Element>();
    afterControlAttributeChange(prototype, symbols, (element, attribute) => {
      if (
        attribute.namespaceURI === null &&
        attribute.localName === attributeName
      )
        targets.delete(element);
    });
    Object.defineProperty(prototype, property, {
      configurable: true,
      enumerable: true,
      get(this: Submitter) {
        const root = formTree(this, symbols);
        const explicit = targets.get(this);
        if (explicit) {
          const targetRoot = formTree(explicit, symbols);
          let scope = root;
          while (
            scope !== targetRoot &&
            scope instanceof view.ShadowRoot &&
            scope.host
          )
            scope = formTree(scope.host, symbols);
          return scope === targetRoot ? explicit : null;
        }
        const id = this.getAttribute(attributeName);
        return (id && findExactId(root, id)) || null;
      },
      set(this: Submitter, target: HappyDom.Element | null) {
        if (target == null) {
          this.removeAttribute(attributeName);
          targets.delete(this);
        } else {
          if (!(target instanceof view.Element))
            throw new view.TypeError(`${property} must be an Element`);
          this.setAttribute(attributeName, '');
          targets.set(this, target);
        }
      },
    });
  }
  const button = view.HTMLButtonElement.prototype;
  reflectTarget(button, 'popoverTargetElement', 'popovertarget');
  reflectTarget(
    view.HTMLInputElement.prototype,
    'popoverTargetElement',
    'popovertarget',
  );
  reflectTarget(button, 'commandForElement', 'commandfor');
  Object.defineProperty(button, 'command', {
    configurable: true,
    enumerable: true,
    get(this: HappyDom.HTMLButtonElement) {
      const value = this.getAttribute('command') ?? '';
      if (value.startsWith('--')) return value;
      const keyword = value.toLowerCase();
      return popoverCommands.has(keyword) || dialogCommands.has(keyword)
        ? keyword
        : '';
    },
    set(this: HappyDom.HTMLButtonElement, value: string) {
      this.setAttribute('command', String(value));
    },
  });

  const pending = new WeakMap<
    HappyDom.HTMLElement,
    { oldState: ToggleState; timer: NodeJS.Timeout }
  >();
  const dispatching = new WeakSet<HappyDom.HTMLElement>();
  const dispatchingDocuments = new WeakSet<HappyDom.Document>();
  const canFocus = (element: FocusTarget) => {
    const raw = unshadowForm(element);
    const dom = raw as unknown as Element;
    const modal = topModal(raw);
    return (
      raw.isConnected &&
      (raw instanceof view.HTMLDialogElement ||
        raw.matches(FOCUSABLE_SELECTOR)) &&
      !raw.matches(':disabled') &&
      !(modal ? blockedByModal(raw, modal) : hasInertAncestor(dom)) &&
      isRendered(dom)
    );
  };
  function focusOnOpen(element: HappyDom.HTMLElement) {
    const raw = unshadowForm(element);
    const dialog = raw instanceof view.HTMLDialogElement;
    let first: FocusTarget | undefined;
    let autofocus: FocusTarget | undefined =
      raw.hasAttribute('autofocus') && canFocus(raw) ? raw : undefined;
    if (!autofocus) {
      for (const child of composedElements(raw as unknown as Element)) {
        const candidate = child as unknown as FocusTarget;
        if (
          !(candidate instanceof view.HTMLElement) &&
          !(candidate instanceof view.SVGElement)
        )
          continue;
        const preferred = unshadowForm(candidate).hasAttribute('autofocus');
        if ((preferred || (dialog && !first)) && canFocus(candidate)) {
          first ??= candidate;
          if (preferred) {
            autofocus = candidate;
            break;
          }
        }
      }
    }
    const target = autofocus ?? first;
    if (target) {
      unshadowForm(target).focus();
    } else if (dialog && raw.isConnected) {
      if (canFocus(raw)) raw.focus();
      else raw[symbols.ownerDocument][symbols.activeElement]?.blur();
    }
  }
  function beforeToggle(
    element: HappyDom.HTMLElement,
    newState: ToggleState,
    source: PopoverSource,
  ) {
    if (dispatching.has(element)) return true;
    const document = element[symbols.ownerDocument];
    const alreadyDispatching = dispatchingDocuments.has(document);
    dispatching.add(element);
    dispatchingDocuments.add(document);
    try {
      return unshadowForm(element).dispatchEvent(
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
    // Coalescing keeps the original state and queues a fresh task, so
    // intervening toggles on other elements dispatch first.
    if (queued) view.clearTimeout(queued.timer);
    const change = {
      oldState: queued?.oldState ?? (newState === 'open' ? 'closed' : 'open'),
      newState,
      source,
    } as const;
    const timer = view.setTimeout(() => {
      pending.delete(element);
      unshadowForm(element).dispatchEvent(new ToggleEvent('toggle', change));
    }, 0);
    pending.set(element, { oldState: change.oldState, timer });
  }

  function showDialog(dialog: Dialog, modal: boolean, source: PopoverSource) {
    if (dialog.open && isModal(dialog) === modal) return;
    if (dialog.open || (modal && (!dialog.isConnected || open.has(dialog))))
      throw new view.DOMException(
        'The dialog cannot be shown in its current state',
        'InvalidStateError',
      );
    if (!beforeToggle(dialog, 'open', source) || dialog.open) return;
    if (modal && (!dialog.isConnected || open.has(dialog))) return;
    const document = dialog[symbols.ownerDocument];
    const active = document[symbols.activeElement];
    if (active) dialogFocus.set(dialog, active);
    dialog.open = true;
    if (modal) {
      let stack = modalDialogs.get(document);
      if (!stack) modalDialogs.set(document, (stack = []));
      stack.push(dialog);
      invalidateFormState(dialog, symbols);
    }
    queueToggle(dialog, 'open', source);
    const stack = stacks.get(document);
    if (stack && dialog.isConnected) {
      for (const list of [stack.hint, stack.auto]) {
        hideAfter(list, popoverAncestor(list, dialog), null, false);
      }
    }
    if (dialog.open) focusOnOpen(dialog);
  }
  function closeDialog(
    dialog: Dialog,
    value?: string,
    source: PopoverSource = null,
  ) {
    if (!dialog.open) return;
    beforeToggle(dialog, 'closed', source);
    if (!dialog.open) return;
    const document = dialog[symbols.ownerDocument];
    const previous = dialogFocus.get(dialog);
    const active = document[symbols.activeElement];
    const focusInside = containsComposed(dialog, active);
    const restore = isModal(dialog) || focusInside;
    dialog.open = false;
    if (value !== undefined) dialog.returnValue = value;
    queueToggle(dialog, 'closed', source);
    view.setTimeout(() => dialog.dispatchEvent(new view.Event('close')), 0);
    if (restore && previous) {
      if (previous[symbols.ownerDocument] === document && canFocus(previous))
        unshadowForm(previous).focus();
    } else if (active && focusInside) {
      unshadowForm(active).blur();
    }
  }
  function requestDialogClose(
    dialog: Dialog,
    value?: string,
    source: PopoverSource = null,
  ) {
    if (!dialog.open || !dialog.isConnected) return;
    if (dialog.dispatchEvent(new view.Event('cancel', { cancelable: true })))
      closeDialog(dialog, value, source);
  }
  dialogPrototype.show = function () {
    showDialog(this, false, null);
  };
  dialogPrototype.showModal = function () {
    showDialog(this, true, null);
  };
  dialogPrototype.close = function (value) {
    closeDialog(this, value === undefined ? undefined : String(value));
  };
  Object.defineProperty(dialogPrototype, 'requestClose', {
    configurable: true,
    writable: true,
    value(this: Dialog, value?: string) {
      requestDialogClose(this, value === undefined ? undefined : String(value));
    },
  });
  const hide = (
    element: HappyDom.HTMLElement,
    source: PopoverSource,
    restoreFocus = true,
  ) => {
    if (!open.has(element)) return;
    if (element[symbols.isConnected]) beforeToggle(element, 'closed', source);
    if (!open.delete(element)) return;
    invalidateFormState(element, symbols);
    const document = element[symbols.ownerDocument];
    const previous = previousFocus.get(element);
    const active = document[symbols.activeElement];
    previousFocus.delete(element);
    if (element[symbols.isConnected]) queueToggle(element, 'closed', source);
    if (
      restoreFocus &&
      previous &&
      previous[symbols.ownerDocument] === document &&
      canFocus(previous) &&
      containsComposed(element, active)
    )
      unshadowForm(previous).focus();
  };
  const hideAfter = (
    stack: Popover[],
    index: number,
    source: PopoverSource = null,
    restoreFocus = true,
  ) => {
    const closing = stack.splice(index + 1);
    const target = closing[0]?.element;
    for (const { element } of closing.reverse())
      hide(element, element === target ? source : null, restoreFocus);
  };
  const close = (
    element: HappyDom.HTMLElement,
    source: PopoverSource = null,
  ) => {
    if (!open.has(element)) return;
    const stack = stacks.get(element[symbols.ownerDocument]);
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
            unshadowForm(element).contains(item.element) ||
            (item.source !== null &&
              unshadowForm(element).contains(item.source)),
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
        popoverMode(unshadowForm(element).getAttribute('popover')) !==
          popoverMode(previous?.value ?? null)
      )
        close(element);
    },
  );

  function activate(invoker: Submitter, source: HappyDom.Node) {
    if (!invoker.isConnected || !invokerTypes.has(invoker.type)) return;
    if (
      invoker instanceof view.HTMLButtonElement &&
      invoker.hasAttribute('commandfor')
    ) {
      const button = invoker as HappyDom.HTMLButtonElement & {
        command: string;
        commandForElement: HappyDom.Element | null;
      };
      const { command, commandForElement: target } = button;
      if (!target || !command) return;
      if (
        dialogCommands.has(command) &&
        !(target instanceof view.HTMLDialogElement)
      )
        return;
      if (popoverCommands.has(command) && !(target instanceof view.HTMLElement))
        return;
      const allowed = unshadowForm(target).dispatchEvent(
        new CommandEvent('command', {
          command,
          source: invoker,
          cancelable: true,
          composed: true,
        }),
      );
      if (!allowed || !target[symbols.isConnected]) return;
      if (target instanceof view.HTMLDialogElement) {
        if (command === 'show-modal' && !target.open && !open.has(target))
          showDialog(target, true, invoker);
        else if (command === 'close' || command === 'request-close') {
          const value = invoker.getAttribute('value') ?? undefined;
          if (command === 'close') closeDialog(target, value, invoker);
          else requestDialogClose(target, value, invoker);
        }
      }
      if (target instanceof view.HTMLElement)
        activatePopover(target, invoker, command);
      return;
    }
    const target = invoker.popoverTargetElement;
    if (
      !(target instanceof view.HTMLElement) ||
      !target[symbols.isConnected] ||
      (invoker.contains(target) && unshadowForm(target).contains(source))
    )
      return;
    const targetAction = invoker
      .getAttribute('popovertargetaction')
      ?.toLowerCase();
    activatePopover(
      target,
      invoker,
      targetAction === 'show' || targetAction === 'hide'
        ? `${targetAction}-popover`
        : 'toggle-popover',
    );
  }

  function activatePopover(
    target: HappyDom.HTMLElement,
    invoker: Submitter,
    action: string,
  ) {
    const showing = open.has(target);
    if (action === 'hide-popover') close(target, invoker);
    else if (action === 'toggle-popover') {
      if (showing) close(target, invoker);
      else show(target, invoker);
    } else if (!showing && action === 'show-popover') {
      show(target, invoker);
    }
  }

  function requirePopover(element: HappyDom.HTMLElement) {
    if (!unshadowForm(element).hasAttribute('popover'))
      throw new view.DOMException(
        'The element has no popover attribute',
        'NotSupportedError',
      );
  }
  function availableMode(element: HappyDom.HTMLElement, scripted: boolean) {
    if (scripted) requirePopover(element);
    if (element[symbols.isConnected] && !isModal(element))
      return popoverMode(unshadowForm(element).getAttribute('popover'));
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
    const document = element[symbols.ownerDocument];
    if (dispatchingDocuments.has(document)) {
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

    let restoreFocus = false;
    if (mode === 'auto' || mode === 'hint') {
      let stack = stacks.get(document);
      if (!stack) {
        stack = { auto: [], hint: [] };
        stacks.set(document, stack);
      }
      if (mode === 'auto') hideAfter(stack.hint, -1);
      const list = stack[mode];
      hideAfter(list, popoverAncestor(list, element, source));
      // Closing another popover can run story code that changes this one.
      if (availableMode(element, scripted) !== mode) {
        if (scripted)
          throw new view.DOMException(
            'The popover mode changed while opening',
            'InvalidStateError',
          );
        return;
      }
      restoreFocus = stack.auto.length === 0 && stack.hint.length === 0;
      list.push({ element, source });
    }
    const active = document[symbols.activeElement];
    if (restoreFocus && active instanceof view.HTMLElement)
      previousFocus.set(element, active);
    open.add(element);
    invalidateFormState(element, symbols);
    queueToggle(element, 'open', source);
    focusOnOpen(element);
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
    if (!element[symbols.isConnected])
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
    isModal,
    stylesheet,
  };
}
