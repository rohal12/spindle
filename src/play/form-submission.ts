import type * as HappyDom from 'happy-dom';
import {
  encodeFormSubmission,
  formControls,
  formOwner,
  isDisabledControl,
  type installFormData,
  validateSubmitter,
  type Submitter,
} from './form-data';

type Frame = HappyDom.IBrowserFrame;
type Iframe = HappyDom.HTMLIFrameElement;

/** Submit through Happy DOM's navigator, using browser form attributes and targets. */
export async function installFormSubmission(
  view: HappyDom.Window,
  { BrowserWindow, EventPhaseEnum, PropertySymbol: symbols }: typeof HappyDom,
  {
    submissionData,
    isConstructing,
    imageCoordinates,
  }: ReturnType<typeof installFormData>,
): Promise<void> {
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
  const iframeFrames = new WeakMap<Iframe, Frame>();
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
      const previousFrame = iframeFrames.get(this);
      const previousWindow = previousFrame?.closed
        ? undefined
        : previousFrame?.window;
      const previousName = previousWindow?.name;
      update.apply(this, args);
      const child = parent?.childFrames.find((frame) => !before.has(frame));
      if (parent && child) {
        frameElements.set(child, this);
        iframeFrames.set(this, child);
        let siblings = attachedIframes.get(parent);
        if (!siblings) attachedIframes.set(parent, (siblings = new Set()));
        siblings.add(this);
      }
      const frame = child ?? previousFrame;
      if (!frame || frame.closed) return;
      // The attribute sets the browsing context name, which scripts can then
      // update through window.name. Preserve that name when a window is replaced.
      if (args[0]?.name === 'name') frame.window.name = this.name;
      else if (frame.window !== previousWindow)
        frame.window.name = previousName ?? this.name;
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
  Object.defineProperties(iframe, {
    contentWindow: {
      ...windowDescriptor,
      get(this: Iframe) {
        const frame = iframeFrames.get(this);
        if (!frame || frame.closed) return windowDescriptor.get!.call(this);
        const parent = this[symbols.window];
        const target = frame.window;
        if (
          BrowserFrameURL.isSameOrigin(parent.location, new URL(frame.url)) &&
          (!this.hasAttribute('sandbox') ||
            this.sandbox.contains('allow-same-origin'))
        )
          return target;
        let proxy = crossOriginWindows.get(target);
        if (!proxy) {
          proxy = new CrossOriginBrowserWindow(target, parent);
          crossOriginWindows.set(target, proxy);
        }
        return proxy;
      },
    },
    contentDocument: {
      ...documentDescriptor,
      get(this: Iframe) {
        const window = this.contentWindow;
        return window instanceof BrowserWindow ? window.document : null;
      },
    },
  });

  function orderedChildFrames(parent: Frame): Frame[] {
    const attached = attachedIframes.get(parent);
    if (!attached) return parent.childFrames;
    const active = new Set(parent.childFrames);
    const ordered: Frame[] = [];
    for (const element of attached) {
      const frame = iframeFrames.get(element);
      if (frame && active.delete(frame)) ordered.push(frame);
    }
    return ordered.concat([...active]);
  }

  function storyFrames(): Iframe[] {
    const root = frameFor(view);
    if (!root) return [];
    return orderedChildFrames(root).flatMap((frame) => {
      const element = frameElements.get(frame);
      return element && !frame.closed && view.document.contains(element)
        ? [element]
        : [];
    });
  }

  function frameWindow(key: PropertyKey) {
    if (typeof key !== 'string' || !key) return undefined;
    const children = storyFrames();
    const element = /^(?:0|[1-9]\d*)$/.test(key)
      ? children[Number(key)]
      : children.find((element) => {
          const window = element.contentWindow;
          return (
            key ===
            (window instanceof BrowserWindow ? window.name : element.name)
          );
        });
    return element?.contentWindow;
  }

  // Keep frames === window and expose live frame lookups behind existing
  // window properties, including story globals with the same name.
  Object.setPrototypeOf(
    globalThis,
    new Proxy(Object.getPrototypeOf(globalThis), {
      get(target, key, receiver) {
        return Reflect.has(target, key)
          ? Reflect.get(target, key, receiver)
          : frameWindow(key);
      },
      has(target, key) {
        return Reflect.has(target, key) || !!frameWindow(key);
      },
    }),
  );
  Object.defineProperty(globalThis, 'length', {
    configurable: true,
    enumerable: true,
    get: () => storyFrames().length,
    set(value: unknown) {
      Object.defineProperty(globalThis, 'length', {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
    },
  });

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
        if (related !== view || this === view) return related;
        for (
          let frame = frameFor(this);
          frame?.parentFrame;
          frame = frame.parentFrame
        ) {
          if (frameElements.get(frame)?.contentWindow !== frame.window)
            return related;
        }
        return globalThis;
      },
    });
  }

  function findNamedFrame(frame: Frame, name: string): Frame | undefined {
    if (frame.window.name === name) return frame;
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
    const source = frameFor(form[symbols.window]);
    if (!source || !form.isConnected || isConstructing(form)) return;
    const keyword = (
      submitter?.getAttribute('formmethod') ?? form.getAttribute('method')
    )?.toLowerCase();
    if (keyword === 'dialog') {
      const dialog = form.closest('dialog');
      if (dialog instanceof view.HTMLDialogElement)
        dialog.close(submitter?.value);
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
      submitter?.getAttribute('formenctype') ?? form.enctype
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
    if (name) destination.name = name;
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
      if (isDisabledControl(control) || control.closest('datalist')) continue;
      if (isRadio(control)) {
        if (control.readOnly) continue;
        const { required, checked } = radios.get(control.name) ?? control;
        if ((required && !checked) || control.validity.customError) {
          control.dispatchEvent(
            new view.Event('invalid', { cancelable: true }),
          );
          valid = false;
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
    validateSubmitter(view, submitter, formControls(form, symbols).owns);
    if (
      !form.isConnected ||
      firingSubmissionEvents.has(form) ||
      isConstructing(form)
    )
      return;

    firingSubmissionEvents.add(form);
    try {
      if (
        !submitter?.formNoValidate &&
        !form.noValidate &&
        !form.checkValidity()
      )
        return;
      const allowed = form.dispatchEvent(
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

  const element = view.HTMLElement.prototype;
  for (const control of [
    view.HTMLButtonElement.prototype,
    view.HTMLInputElement.prototype,
  ]) {
    Object.defineProperty(control, 'form', {
      configurable: true,
      get(this: Submitter) {
        const form = formOwner(this, symbols);
        return form instanceof view.HTMLFormElement ? form : null;
      },
    });

    control.click = function (this: Submitter) {
      if (!isDisabledControl(this)) element.click.call(this);
    };

    const { dispatchEvent } = control;
    control.dispatchEvent = function (this: Submitter, event) {
      if (
        event.type !== 'click' ||
        event.eventPhase !== EventPhaseEnum.none ||
        !(event instanceof view.MouseEvent)
      )
        return dispatchEvent.call(this, event);

      // Synthetic dispatch still delivers the event to disabled controls.
      // Handle the submit controls' activation ourselves, after listeners.
      if (isDisabledControl(this))
        return element.dispatchEvent.call(this, event);
      if (this.type !== 'submit' && this.type !== 'image')
        return dispatchEvent.call(this, event);

      const allowed = element.dispatchEvent.call(this, event);
      if (!allowed || !this.isConnected || isDisabledControl(this))
        return allowed;
      const form = this.form;
      if (!form) return allowed;
      const type = this.type; // A click listener can change the control type.
      if (type === 'submit') {
        form.requestSubmit(this);
      } else if (type === 'image') {
        const { left, top } = this.getBoundingClientRect();
        const { offsetX, offsetY, clientX, clientY } = event;
        const hasClientPosition = clientX !== 0 || clientY !== 0;
        const previous = imageCoordinates.get(this);
        imageCoordinates.set(this, [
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
          form.requestSubmit(this);
        } finally {
          if (previous) imageCoordinates.set(this, previous);
          else imageCoordinates.delete(this);
        }
      } else if (type === 'reset') {
        form.reset();
      }
      return allowed;
    };
  }
}
