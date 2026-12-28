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
  submissionData: ReturnType<typeof installFormData>,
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

  const iframe = view.HTMLIFrameElement.prototype;
  function trackFrame<Args extends (HappyDom.Attr | null)[]>(
    update: (this: Iframe, ...args: Args) => void,
  ) {
    return function (this: Iframe, ...args: Args) {
      const children = frameFor(this[symbols.window])?.childFrames;
      const before = new Set(children);
      const previousFrame = iframeFrames.get(this);
      const previousWindow = previousFrame?.closed
        ? undefined
        : previousFrame?.window;
      const previousName = previousWindow?.name;
      update.apply(this, args);
      const child = children?.find((frame) => !before.has(frame));
      if (child) {
        frameElements.set(child, this);
        iframeFrames.set(this, child);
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

  function findNamedFrame(frame: Frame, name: string): Frame | undefined {
    if (frame.window.name === name) return frame;
    for (const child of frame.childFrames) {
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
    if (!source || !form.isConnected) return;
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
    const data = submissionData(form, submitter);
    if (!data || !form.isConnected) return;
    const action =
      submitter?.getAttribute('formaction') ?? form.getAttribute('action');
    let url: URL;
    try {
      url = action ? new URL(action, document.baseURI) : new URL(document.URL);
    } catch {
      document.location.hash = '#blocked';
      return;
    }
    const encoding = (
      submitter?.getAttribute('formenctype') ?? form.enctype
    ).toLowerCase();
    const method = keyword === 'post' ? 'post' : 'get';
    const body = encodeFormSubmission(view, data, method, encoding);
    const target =
      (submitter?.getAttribute('formtarget') ?? form.getAttribute('target')) ||
      document.querySelector('base[target]')?.getAttribute('target') ||
      '';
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
    let valid = true;
    const radios = new Set<string>();
    for (const control of formControls(this, symbols).owned()) {
      if (isDisabledControl(control) || control.closest('datalist')) continue;
      if (
        control instanceof view.HTMLInputElement &&
        control.type === 'radio' &&
        control.name
      ) {
        if (radios.has(control.name)) continue;
        radios.add(control.name);
      }
      if (!control.checkValidity()) valid = false;
    }
    return valid;
  };

  prototype.requestSubmit = function (submitter?: Submitter | null) {
    validateSubmitter(view, submitter, formControls(this, symbols).owns);
    if (!submitter?.formNoValidate && !this.noValidate && !this.checkValidity())
      return;
    const allowed = this.dispatchEvent(
      new view.SubmitEvent('submit', {
        bubbles: true,
        cancelable: true,
        submitter: submitter ?? undefined,
      }),
    );
    if (allowed) submit(this, submitter);
  };
  prototype.submit = function () {
    submit(this);
  };

  const input = view.HTMLInputElement.prototype;
  const { dispatchEvent } = input;
  input.dispatchEvent = function (event) {
    const imageClick =
      event.type === 'click' &&
      event.eventPhase === EventPhaseEnum.none &&
      event instanceof view.MouseEvent &&
      this.type === 'image';
    const allowed = dispatchEvent.call(this, event);
    if (
      imageClick &&
      allowed &&
      this.isConnected &&
      this.type === 'image' &&
      !isDisabledControl(this)
    ) {
      const form = formOwner(this, symbols);
      if (form instanceof view.HTMLFormElement) form.requestSubmit(this);
    }
    return allowed;
  };
}
