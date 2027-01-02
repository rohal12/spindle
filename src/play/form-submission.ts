import type * as HappyDom from 'happy-dom';
import {
  afterControlAttributeChange,
  encodeFormSubmission,
  formControls,
  formOwner,
  isDisabledControl,
  reflectedSelectSize,
  selectSize,
  type Control,
  type installFormData,
  validateSubmitter,
  type Submitter,
} from './form-data';
import { installInputValidity } from './input-validity';
import { installFormEventDispatch } from './form-events';
import { unshadowForm } from '../utils/unshadow-form';
import { installFormState } from './form-state';
import { installPopoverActivation } from './popover';
import { radioGroup } from './radio-group';

type Frame = HappyDom.IBrowserFrame;
type Iframe = HappyDom.HTMLIFrameElement;
const nonRequiredInputTypes = new Set([
  'hidden',
  'button',
  'submit',
  'reset',
  'image',
  'range',
  'color',
]);
const readOnlyInputTypes = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
  'number',
]);

/** Submit through Happy DOM's navigator, using browser form attributes and targets. */
export async function installFormSubmission(
  view: HappyDom.Window,
  {
    BrowserWindow,
    Document,
    EventPhaseEnum,
    PropertySymbol: symbols,
  }: typeof HappyDom,
  {
    submissionData,
    isConstructing,
    imageCoordinates,
  }: ReturnType<typeof installFormData>,
): Promise<HappyDom.CSSStyleSheet> {
  installFormEventDispatch(view, symbols);
  // The public frame.goto() only supports GET. Use the same navigator as
  // HTMLFormElement so POST bodies, redirects and history follow the frame.
  const [
    { default: BrowserFrameNavigator },
    { default: BrowserFrameURL },
    { default: WindowBrowserContext },
    { default: CrossOriginBrowserWindow },
  ] = await Promise.all([
    import('happy-dom/lib/browser/utilities/BrowserFrameNavigator.js'),
    import('happy-dom/lib/browser/utilities/BrowserFrameURL.js'),
    import('happy-dom/lib/window/WindowBrowserContext.js'),
    import('happy-dom/lib/window/CrossOriginBrowserWindow.js'),
  ]);
  const frameFor = (window: HappyDom.BrowserWindow) =>
    new WindowBrowserContext(window).getBrowserFrame();
  const frameElements = new WeakMap<Frame, Iframe>();
  type FrameContext = {
    frame: Frame;
    window?: HappyDom.BrowserWindow;
    name: string;
    proxy?: HappyDom.BrowserWindow;
  };
  const iframeContexts = new WeakMap<Iframe, FrameContext>();
  // Happy DOM replaces the frame on srcdoc navigation. Keep the original
  // attachment order until the iframe itself is disconnected.
  const attachedIframes = new WeakMap<Frame, Set<Iframe>>();

  const iframe = view.HTMLIFrameElement.prototype;
  function trackFrame<Args extends (HappyDom.Attr | null)[]>(
    update: (this: Iframe, ...args: Args) => void,
  ) {
    return function (this: Iframe, ...args: Args) {
      const parent = frameFor(this[symbols.window]);
      const children = parent?.childFrames;
      const before = new Set(children);
      update.apply(this, args);
      const child = parent?.childFrames.find((frame) => !before.has(frame));
      const existing = iframeContexts.get(this);
      if (!parent || !child) {
        if (existing) activeWindow(existing);
        return;
      }
      frameElements.set(child, this);
      const context = existing ?? { frame: child, name: this.name };
      context.frame = child;
      iframeContexts.set(this, context);
      activeWindow(context);
      let siblings = attachedIframes.get(parent);
      if (!siblings) attachedIframes.set(parent, (siblings = new Set()));
      siblings.add(this);
    };
  }
  iframe[symbols.connectedToDocument] = trackFrame(
    iframe[symbols.connectedToDocument],
  );
  iframe[symbols.onSetAttribute] = trackFrame(iframe[symbols.onSetAttribute]);
  iframe[symbols.onRemoveAttribute] = trackFrame(
    iframe[symbols.onRemoveAttribute],
  );
  const disconnect = iframe[symbols.disconnectedFromDocument];
  iframe[symbols.disconnectedFromDocument] = function (this: Iframe) {
    const parent = frameFor(this[symbols.window]);
    if (parent) attachedIframes.get(parent)?.delete(this);
    disconnect.call(this);
    iframeContexts.delete(this);
  };

  // Happy DOM caches the Window exposed by an iframe's initial load. Form
  // navigation keeps the frame but replaces its Window and Document.
  const windowDescriptor = Object.getOwnPropertyDescriptor(
    iframe,
    'contentWindow',
  )!;
  const documentDescriptor = Object.getOwnPropertyDescriptor(
    iframe,
    'contentDocument',
  )!;
  const crossOriginWindows = new WeakMap<
    HappyDom.BrowserWindow,
    InstanceType<typeof CrossOriginBrowserWindow>
  >();
  function activeWindow(context: FrameContext) {
    const target = context.frame.window;
    if (target !== context.window && !context.frame.closed) {
      Object.defineProperty(target, 'name', {
        configurable: true,
        enumerable: true,
        get: () => context.name,
        set: (value) => {
          context.name = String(value);
        },
      });
      installFrameLookup(target, target.document, () => context.frame);
      context.window = target;
    }
    return target;
  }

  function sameOrigin(element: Iframe, frame: Frame) {
    return (
      BrowserFrameURL.isSameOrigin(
        element[symbols.window].location,
        new URL(frame.url),
      ) &&
      (!element.hasAttribute('sandbox') ||
        element.sandbox.contains('allow-same-origin'))
    );
  }

  function accessibleWindow(element: Iframe, context: FrameContext) {
    const target = activeWindow(context);
    if (sameOrigin(element, context.frame)) return target;
    let proxy = crossOriginWindows.get(target);
    if (!proxy) {
      proxy = new CrossOriginBrowserWindow(target, element[symbols.window]);
      crossOriginWindows.set(target, proxy);
    }
    return proxy;
  }

  // The element owns the proxy for the lifetime of its browsing context.
  // Each access uses the active Window and checks its current origin.
  function frameProxy(element: Iframe, context: FrameContext) {
    if (context.proxy) return context.proxy;
    const current = () => accessibleWindow(element, context);
    const bound = new WeakMap<
      object,
      Map<PropertyKey, { method: Function; bound: Function }>
    >();
    const proxy = new Proxy({} as HappyDom.BrowserWindow, {
      get(_target, key) {
        const window = current();
        const value = Reflect.get(window, key);
        if (
          value === window &&
          (key === 'self' || key === 'window' || key === 'frames')
        )
          return proxy;
        if (
          !(window instanceof CrossOriginBrowserWindow) ||
          typeof value !== 'function'
        )
          return value;
        let methods = bound.get(window);
        if (!methods) bound.set(window, (methods = new Map()));
        let cached = methods.get(key);
        if (!cached || cached.method !== value) {
          cached = { method: value, bound: value.bind(window) };
          methods.set(key, cached);
        }
        return cached.bound;
      },
      set(_target, key, value) {
        return Reflect.set(current(), key, value);
      },
      has(_target, key) {
        return Reflect.has(current(), key);
      },
      defineProperty(_target, key, descriptor) {
        return (
          !!descriptor.configurable &&
          Reflect.defineProperty(current(), key, descriptor)
        );
      },
      deleteProperty(_target, key) {
        return Reflect.deleteProperty(current(), key);
      },
      preventExtensions() {
        return false;
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(current());
      },
      ownKeys() {
        return Reflect.ownKeys(current());
      },
      getOwnPropertyDescriptor(_target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(current(), key);
        return descriptor && { ...descriptor, configurable: true };
      },
    });
    return (context.proxy = proxy);
  }

  Object.defineProperties(iframe, {
    contentWindow: {
      ...windowDescriptor,
      get(this: Iframe) {
        const context = iframeContexts.get(this);
        return context
          ? frameProxy(this, context)
          : windowDescriptor.get!.call(this);
      },
    },
    contentDocument: {
      ...documentDescriptor,
      get(this: Iframe) {
        const context = iframeContexts.get(this);
        if (!context) return documentDescriptor.get!.call(this);
        return sameOrigin(this, context.frame)
          ? activeWindow(context).document
          : null;
      },
    },
  });

  const defaultView = Object.getOwnPropertyDescriptor(
    Document.prototype,
    'defaultView',
  )!;
  Object.defineProperty(Document.prototype, 'defaultView', {
    ...defaultView,
    get(this: HappyDom.Document) {
      const window = defaultView.get!.call(
        this,
      ) as HappyDom.BrowserWindow | null;
      const frame = window && frameFor(window);
      const element = frame && frameElements.get(frame);
      const context = element && iframeContexts.get(element);
      if (!element || !context || context.frame !== frame) return window;
      return frame.window === window && sameOrigin(element, frame)
        ? frameProxy(element, context)
        : window;
    },
  });

  function orderedChildFrames(parent: Frame): Frame[] {
    const attached = attachedIframes.get(parent);
    if (!attached) return parent.childFrames;
    const active = new Set(parent.childFrames);
    const ordered: Frame[] = [];
    for (const element of attached) {
      const frame = iframeContexts.get(element)?.frame;
      if (frame && active.delete(frame)) ordered.push(frame);
    }
    return ordered.concat([...active]);
  }

  function installFrameLookup(
    window: object,
    document: HappyDom.Document,
    parentFrame: () => Frame | null | undefined,
  ) {
    const children = () => {
      const parent = parentFrame();
      if (!parent) return [];
      return orderedChildFrames(parent).flatMap((frame) => {
        const element = frameElements.get(frame);
        return element && !frame.closed && document.contains(element)
          ? [element]
          : [];
      });
    };
    const lookup = (key: PropertyKey) => {
      if (typeof key !== 'string' || !key) return undefined;
      const frames = children();
      const element = /^(?:0|[1-9]\d*)$/.test(key)
        ? frames[Number(key)]
        : frames.find((element) => iframeContexts.get(element)?.name === key);
      return element?.contentWindow;
    };
    // Frame lookups sit behind existing properties in every window.
    Object.setPrototypeOf(
      window,
      new Proxy(Object.getPrototypeOf(window), {
        get(target, key, receiver) {
          return Reflect.has(target, key)
            ? Reflect.get(target, key, receiver)
            : lookup(key);
        },
        has(target, key) {
          return Reflect.has(target, key) || !!lookup(key);
        },
      }),
    );
    Object.defineProperty(window, 'length', {
      configurable: true,
      enumerable: true,
      get: () => children().length,
      set(value: unknown) {
        Object.defineProperty(window, 'length', {
          configurable: true,
          enumerable: true,
          writable: true,
          value,
        });
      },
    });
  }
  installFrameLookup(globalThis, view.document, () => frameFor(view));

  // Keep Happy DOM's browsing contexts intact while making references back
  // to the root resolve to the story global for same-origin descendants.
  for (const key of ['parent', 'top'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(
      BrowserWindow.prototype,
      key,
    )!;
    Object.defineProperty(BrowserWindow.prototype, key, {
      ...descriptor,
      get(this: HappyDom.BrowserWindow) {
        const related = descriptor.get!.call(this);
        let frame = frameFor(this);
        if (!frame?.parentFrame) return related;
        do {
          const element = frameElements.get(frame);
          if (!element || !sameOrigin(element, frame)) return related;
          frame = frame.parentFrame!;
        } while (key === 'top' && frame.parentFrame);
        if (frame.window === view) return globalThis;
        const element = frameElements.get(frame);
        const context = element && iframeContexts.get(element);
        return element && context?.frame === frame
          ? frameProxy(element, context)
          : related;
      },
    });
  }

  function findNamedFrame(frame: Frame, name: string): Frame | undefined {
    const element = frameElements.get(frame);
    const context = element && iframeContexts.get(element);
    if ((context?.name ?? frame.window.name) === name) return frame;
    for (const child of orderedChildFrames(frame)) {
      const match = findNamedFrame(child, name);
      if (match) return match;
    }
    return undefined;
  }

  function targetFrame(frame: Frame, target: string): Frame {
    switch (target.toLowerCase()) {
      case '':
      case '_self':
        return frame;
      case '_parent':
        return frame.parentFrame ?? frame;
      case '_top':
        return frame.page.mainFrame;
    }
    const isBlank = target.toLowerCase() === '_blank';
    if (!isBlank) {
      const match =
        findNamedFrame(frame.page.mainFrame, target) ??
        frame.page.context.pages.find(
          (page) => page.mainFrame.window.name === target,
        )?.mainFrame;
      if (match) return match;
    }
    const opened = frame.page.context.newPage().mainFrame;
    opened[symbols.openerFrame] = frame;
    if (!isBlank) opened.window.name = target;
    return opened;
  }

  function submit(
    form: HappyDom.HTMLFormElement,
    submitter?: Submitter | null,
  ) {
    form = unshadowForm(form);
    const source = frameFor(form[symbols.window]);
    if (!source || !form.isConnected || isConstructing(form)) return;
    const keyword = (
      submitter?.getAttribute('formmethod') ?? form.getAttribute('method')
    )?.toLowerCase();
    if (keyword === 'dialog') {
      const dialog = form.closest('dialog');
      if (dialog instanceof view.HTMLDialogElement) {
        dialog.close(
          submitter?.type === 'image'
            ? (imageCoordinates.get(submitter) ?? [0, 0]).join(',')
            : submitter
              ? (submitter.getAttribute('value') ?? dialog.returnValue)
              : '',
        );
      }
      return;
    }

    const document = form.ownerDocument;
    // Capture the current submission's settings before formdata listeners
    // can edit the form, and still encode the entry list those listeners edit.
    const action =
      submitter?.getAttribute('formaction') ?? form.getAttribute('action');
    const url = action
      ? URL.parse(action, document.baseURI)
      : URL.parse(document.URL);
    const encoding = (
      submitter?.getAttribute('formenctype') ??
      form.getAttribute('enctype') ??
      ''
    ).toLowerCase();
    const method = keyword === 'post' ? 'post' : 'get';
    const target =
      (submitter?.getAttribute('formtarget') ?? form.getAttribute('target')) ||
      document.querySelector('base[target]')?.getAttribute('target') ||
      '';
    const data = submissionData(form, submitter);
    if (!data || !form.isConnected) return;
    if (!url) {
      document.location.hash = '#blocked';
      return;
    }
    const body = encodeFormSubmission(view, data, method, encoding);
    const frame = targetFrame(source, target);
    if (method === 'get') url.search = String(body);

    const name = frame.window.name;
    const navigating = BrowserFrameNavigator.navigate({
      frame,
      windowClass: BrowserWindow,
      url: url.href,
      method: method === 'post' ? 'POST' : 'GET',
      // Happy DOM's declaration only lists its own FormData, but Fetch
      // also accepts the URLSearchParams, Blob and stream bodies used here.
      formData:
        method === 'post' ? (body as unknown as HappyDom.FormData) : null,
      goToOptions: { referrer: source.page.mainFrame.window.location.origin },
    });
    const destination = frame.window;
    const element = frameElements.get(frame);
    const context = element && iframeContexts.get(element);
    if (context) activeWindow(context);
    else if (name) destination.name = name;
    void navigating
      .then((response) => {
        if (response && frame.window === destination)
          frameElements.get(frame)?.dispatchEvent(new view.Event('load'));
      })
      .catch((error) => {
        source.page.console.error(error);
        if (frame.window === destination)
          frameElements.get(frame)?.dispatchEvent(new view.Event('error'));
      });
  }

  const input = view.HTMLInputElement.prototype;
  const button = view.HTMLButtonElement.prototype;
  const select = view.HTMLSelectElement.prototype;
  const textarea = view.HTMLTextAreaElement.prototype;
  Object.defineProperty(select, 'size', {
    configurable: true,
    enumerable: true,
    get(this: HappyDom.HTMLSelectElement) {
      return reflectedSelectSize(this.getAttribute('size'));
    },
    set(this: HappyDom.HTMLSelectElement, value: number) {
      const size = +value >>> 0;
      this.setAttribute('size', String(size <= 0x7fffffff ? size : 0));
    },
  });
  afterControlAttributeChange(
    select,
    symbols,
    (element, attribute, previous) => {
      if (attribute.namespaceURI !== null || element.multiple) return;
      const size = selectSize(element);
      const stoppedAllowingMultiple = attribute.localName === 'multiple';
      if (!stoppedAllowingMultiple) {
        if (attribute.localName !== 'size' || element.selectedIndex !== -1)
          return;
        const previousSize = reflectedSelectSize(previous?.value ?? null);
        const currentSize = reflectedSelectSize(element.getAttribute('size'));
        if (size !== 1 || currentSize === previousSize) return;
      }
      element[symbols.updateSelectedness]();
      element[symbols.clearCache]();
    },
  );
  const validity = view.ValidityState.prototype;
  const fieldset = view.HTMLFieldSetElement.prototype;
  const fieldsetValidity = new WeakMap<
    HappyDom.HTMLFieldSetElement,
    InstanceType<HappyDom.BrowserWindow['ValidityState']>
  >();
  Object.defineProperty(fieldset, 'validity', {
    configurable: true,
    enumerable: true,
    get(this: HappyDom.HTMLFieldSetElement) {
      let state = fieldsetValidity.get(this);
      if (!state) {
        // The shared getters apply to fieldsets once their custom error
        // message is initialized. Happy DOM's type predates that support.
        const element = this as unknown as Control;
        element[symbols.validationMessage] ??= '';
        state = new view.ValidityState(element);
        fieldsetValidity.set(this, state);
      }
      return state;
    },
  });
  fieldset.setCustomValidity = function (message) {
    const element = this as unknown as Control;
    element[symbols.validationMessage] = String(message);
  };
  const valueMissing = Object.getOwnPropertyDescriptor(
    validity,
    'valueMissing',
  )!;
  Object.defineProperty(validity, 'valueMissing', {
    ...valueMissing,
    get(this: HappyDom.BrowserWindow['ValidityState']['prototype']) {
      const { element } = this as unknown as { element: Control };
      if (element instanceof view.HTMLFieldSetElement) return false;
      if (element instanceof view.HTMLSelectElement) {
        if (!element.required) return false;
        const first = element.options[0];
        const placeholder =
          !element.multiple &&
          selectSize(element) === 1 &&
          first?.parentElement === (element[symbols.proxy] ?? element) &&
          first.value === ''
            ? first
            : null;
        return !Array.from(element.options).some(
          (option) => option.selected && option !== placeholder,
        );
      }
      if (
        element instanceof view.HTMLInputElement &&
        element.type === 'radio'
      ) {
        const group = radioGroup(element, symbols);
        return (
          group.some((radio) => radio.required) &&
          !group.some((radio) => radio.checked)
        );
      }
      if (
        (element instanceof view.HTMLTextAreaElement && element.readOnly) ||
        (element instanceof view.HTMLInputElement &&
          (nonRequiredInputTypes.has(element.type) ||
            (element.readOnly && readOnlyInputTypes.has(element.type))))
      )
        return false;
      return valueMissing.get!.call(this);
    },
  });

  const reportInvalid = (control: Control) => {
    const Event = control.ownerDocument.defaultView?.Event ?? view.Event;
    control.dispatchEvent(new Event('invalid', { cancelable: true }));
    return false;
  };
  const buttonType = Object.getOwnPropertyDescriptor(button, 'type')!;
  Object.defineProperty(button, 'type', {
    ...buttonType,
    get(this: HappyDom.HTMLButtonElement) {
      const type = this.getAttribute('type')?.toLowerCase();
      if (type === 'reset' || type === 'button' || type === 'submit')
        return type;
      return this.hasAttribute('command') || this.hasAttribute('commandfor')
        ? 'button'
        : 'submit';
    },
  });
  const formDescriptor: PropertyDescriptor = {
    configurable: true,
    enumerable: true,
    get(this: HappyDom.Element) {
      const form = formOwner(this, symbols);
      return form instanceof view.HTMLFormElement ? form : null;
    },
  };
  for (const control of [
    input,
    button,
    select,
    textarea,
    view.HTMLFieldSetElement.prototype,
    view.HTMLOutputElement.prototype,
    view.HTMLObjectElement.prototype,
  ]) {
    Object.defineProperty(control, 'form', formDescriptor);
  }
  for (const control of [input, button, select, textarea]) {
    const willValidate = Object.getOwnPropertyDescriptor(
      control,
      'willValidate',
    )!;
    Object.defineProperty(control, 'willValidate', {
      ...willValidate,
      get(this: Control) {
        return (
          willValidate.get!.call(this) &&
          !isDisabledControl(this) &&
          !this.closest('datalist') &&
          (!(this instanceof view.HTMLButtonElement) || this.type === 'submit')
        );
      },
    });
    control.checkValidity = function (this: Control) {
      return !this.willValidate || this.validity.valid || reportInvalid(this);
    };
  }
  const popover = await installPopoverActivation(view, symbols);

  const prototype = view.HTMLFormElement.prototype;
  prototype.checkValidity = function () {
    const controls = formControls(this, symbols).owned();
    const radios = new Map<string, { required: boolean; checked: boolean }>();
    const isRadio = (
      control: (typeof controls)[number],
    ): control is HappyDom.HTMLInputElement & { type: 'radio' } =>
      control instanceof view.HTMLInputElement && control.type === 'radio';
    for (const control of controls) {
      if (!isRadio(control) || !control.name) continue;
      const group = radios.get(control.name) ?? {
        required: false,
        checked: false,
      };
      group.required ||= control.required;
      group.checked ||= control.checked;
      radios.set(control.name, group);
    }

    let valid = true;
    for (const control of controls) {
      if (!control.willValidate) continue;
      if (isRadio(control)) {
        const { required, checked } = radios.get(control.name) ?? control;
        if ((required && !checked) || control.validity.customError) {
          valid = reportInvalid(control);
        }
      } else if (!control.checkValidity()) {
        valid = false;
      }
    }
    return valid;
  };

  const firingSubmissionEvents = new WeakSet<HappyDom.HTMLFormElement>();
  prototype.requestSubmit = function (submitter?: Submitter | null) {
    const form = this[symbols.proxy] ?? this;
    const raw = unshadowForm(form);
    validateSubmitter(view, submitter, formControls(form, symbols).owns);
    if (
      !raw.isConnected ||
      firingSubmissionEvents.has(form) ||
      isConstructing(form)
    )
      return;

    firingSubmissionEvents.add(form);
    try {
      if (
        !submitter?.formNoValidate &&
        !raw.hasAttribute('novalidate') &&
        !prototype.checkValidity.call(form)
      )
        return;
      const allowed = raw.dispatchEvent(
        new view.SubmitEvent('submit', {
          bubbles: true,
          cancelable: true,
          submitter: submitter ?? undefined,
        }),
      );
      if (!allowed) return;
    } finally {
      firingSubmissionEvents.delete(form);
    }
    submit(form, submitter);
  };
  prototype.submit = function () {
    submit(this);
  };

  function notifyCheckedness(control: HappyDom.HTMLInputElement) {
    control.dispatchEvent(
      new view.Event('input', { bubbles: true, composed: true }),
    );
    control.dispatchEvent(new view.Event('change', { bubbles: true }));
  }

  function activationTarget(
    node: HappyDom.Node,
    event: HappyDom.MouseEvent,
  ): Submitter | undefined {
    for (let at: HappyDom.Node | null = node; at;) {
      if (
        at instanceof view.HTMLButtonElement ||
        at instanceof view.HTMLInputElement
      )
        return at;
      if (!event.bubbles) return;
      if (
        at instanceof view.Element &&
        (at.localName === 'label' ||
          at.localName === 'summary' ||
          ((at.localName === 'a' || at.localName === 'area') &&
            at.hasAttribute('href')))
      )
        return;
      at =
        at[symbols.parentNode] ??
        (event.composed && at instanceof view.ShadowRoot ? at.host : null);
    }
    return undefined;
  }

  const node = view.Node.prototype;
  const { dispatchEvent } = node;
  const clickTargets = new WeakMap<HappyDom.MouseEvent, Submitter>();
  node.dispatchEvent = function (event) {
    if (
      !(event instanceof view.MouseEvent) ||
      event.type !== 'click' ||
      event.eventPhase !== EventPhaseEnum.none
    )
      return dispatchEvent.call(this, event);

    // Pick the activation target before listeners can move the clicked node.
    const control = activationTarget(this, event);
    if (!control) return dispatchEvent.call(this, event);
    clickTargets.set(event, control);
    try {
      return isDisabledControl(control)
        ? dispatchEvent.call(this, event)
        : activateClick(this, control, event);
    } finally {
      clickTargets.delete(event);
    }
  };

  function activateClick(
    source: HappyDom.Node,
    control: Submitter,
    event: HappyDom.MouseEvent,
  ): boolean {
    if (control instanceof view.HTMLInputElement && control.type === 'radio') {
      const wasChecked = control.checked;
      const previous = radioGroup(control, symbols).find(
        (radio) => radio.checked,
      );
      control.checked = true;
      const allowed = dispatchEvent.call(source, event);
      if (!allowed) {
        if (
          control.type === 'radio' &&
          previous &&
          radioGroup(control, symbols).includes(previous)
        ) {
          previous.checked = true;
        } else {
          control.checked = false;
        }
      } else if (
        !wasChecked &&
        control.checked &&
        control.isConnected &&
        control.type === 'radio'
      ) {
        notifyCheckedness(control);
      }
      return allowed;
    }
    const checkbox =
      control instanceof view.HTMLInputElement && control.type === 'checkbox'
        ? control
        : undefined;
    const wasChecked = checkbox?.checked;
    const wasIndeterminate = checkbox?.indeterminate;
    if (checkbox) {
      checkbox.checked = !wasChecked;
      checkbox.indeterminate = false;
    }

    const allowed = dispatchEvent.call(source, event);
    if (!allowed) {
      if (checkbox?.type === 'checkbox') {
        checkbox.checked = wasChecked!;
        checkbox.indeterminate = wasIndeterminate!;
      } else if (checkbox?.type === 'radio') {
        checkbox.checked = false;
      }
      return false;
    }
    if (control.type === 'checkbox' || control.type === 'radio') {
      if (checkbox?.isConnected) notifyCheckedness(checkbox);
      return true;
    }
    if (isDisabledControl(control)) return true;
    const form = control.form;
    if (!form || control.type === 'button') {
      popover.activate(control, source);
      return allowed;
    }
    const type = control.type; // A click listener can change the control type.
    if (type === 'reset') {
      prototype.reset.call(form);
    } else if (!control.isConnected) {
      return allowed;
    } else if (type === 'submit') {
      prototype.requestSubmit.call(form, control);
    } else if (type === 'image') {
      const { left, top } = control.getBoundingClientRect();
      const { offsetX, offsetY, clientX, clientY } = event;
      const hasClientPosition = clientX !== 0 || clientY !== 0;
      const previous = imageCoordinates.get(control);
      imageCoordinates.set(control, [
        Math.max(
          0,
          Math.trunc(offsetX || (hasClientPosition ? clientX - left : 0)),
        ),
        Math.max(
          0,
          Math.trunc(offsetY || (hasClientPosition ? clientY - top : 0)),
        ),
      ]);
      try {
        prototype.requestSubmit.call(form, control);
      } finally {
        if (previous) imageCoordinates.set(control, previous);
        else imageCoordinates.delete(control);
      }
    }
    return allowed;
  }

  // Bypass Happy DOM's input and button defaults. Every click now uses the
  // same activation path, including a click that starts on a button child.
  const element = view.HTMLElement.prototype;
  for (const control of [button, input]) {
    control.dispatchEvent = node.dispatchEvent;
    control.click = function (this: Submitter) {
      if (!isDisabledControl(this)) element.click.call(this);
    };
  }

  const label = view.HTMLLabelElement.prototype;
  const dispatchLabel = label.dispatchEvent;
  label.dispatchEvent = function (event) {
    if (
      event instanceof view.MouseEvent &&
      event.type === 'click' &&
      (event.eventPhase === EventPhaseEnum.atTarget ||
        event.eventPhase === EventPhaseEnum.bubbling)
    ) {
      const control = this.control;
      if (control) {
        // The clicked interactive element handles its own activation.
        if (clickTargets.get(event) === control)
          return dispatchEvent.call(this, event);
        for (const target of event.composedPath()) {
          if (target === this) break;
          if (
            target === control ||
            (target instanceof view.Element &&
              unshadowForm(target).matches(
                'a[href], a[xlink\\:href], audio[controls], button, details, embed, iframe, img[usemap], input:not([type="hidden"]), label, select, textarea, video[controls]',
              ))
          )
            return dispatchEvent.call(this, event);
        }
      }
    }
    return dispatchLabel.call(this, event);
  };

  // Length validity wraps input dispatch and form-state tracking wraps value setters.
  await installInputValidity(view, symbols);
  await installFormState(view, symbols, popover);
  return popover.stylesheet;
}
