import { buffer as streamBuffer } from 'node:stream/consumers';
import type * as HappyDom from 'happy-dom';
import arabicLetter from '@unicode/unicode-17.0.0/Bidi_Class/Arabic_Letter/regex.mjs';
import leftToRight from '@unicode/unicode-17.0.0/Bidi_Class/Left_To_Right/regex.mjs';
import rightToLeft from '@unicode/unicode-17.0.0/Bidi_Class/Right_To_Left/regex.mjs';

type Submitter = HappyDom.HTMLInputElement | HappyDom.HTMLButtonElement;

type Control =
  | HappyDom.HTMLInputElement
  | HappyDom.HTMLButtonElement
  | HappyDom.HTMLSelectElement
  | HappyDom.HTMLTextAreaElement;

const directionInputTypes = new Set([
  'hidden',
  'text',
  'search',
  'tel',
  'url',
  'email',
  'password',
  'submit',
  'reset',
  'button',
]);

function firstStrongDirection(text: string): 'ltr' | 'rtl' | undefined {
  for (const char of text) {
    if (arabicLetter.test(char) || rightToLeft.test(char)) return 'rtl';
    if (leftToRight.test(char)) return 'ltr';
  }
  return undefined;
}

function directionAttribute(
  element: HappyDom.Element,
): 'ltr' | 'rtl' | 'auto' | undefined {
  const dir = element.getAttribute('dir')?.toLowerCase();
  if (dir === 'ltr' || dir === 'rtl' || dir === 'auto') return dir;
  return undefined;
}

function containedDirection(
  element: HappyDom.Element,
): 'ltr' | 'rtl' | undefined {
  for (const node of element.childNodes) {
    let direction;
    if (node.nodeType === 3) {
      direction = firstStrongDirection(node.textContent ?? '');
    } else if (node.nodeType === 1) {
      const child = node as HappyDom.Element;
      if (
        child.matches('bdi, script, style, textarea') ||
        directionAttribute(child)
      )
        continue;
      direction = containedDirection(child);
    }
    if (direction) return direction;
  }
  return undefined;
}

function directionOf(element: HappyDom.Element): 'ltr' | 'rtl' {
  const dir = directionAttribute(element);
  if (dir === 'ltr' || dir === 'rtl') return dir;
  const control = element as
    HappyDom.HTMLInputElement | HappyDom.HTMLTextAreaElement;
  const input = element.localName === 'input';
  if (dir === 'auto' || element.localName === 'bdi') {
    const fromValue =
      element.localName === 'textarea' ||
      (input && directionInputTypes.has(control.type));
    return (
      (fromValue
        ? firstStrongDirection(control.value)
        : containedDirection(element)) ?? 'ltr'
    );
  }
  if (input && control.type === 'tel') return 'ltr';
  const parent =
    element.parentElement ??
    (element.getRootNode() as HappyDom.ShadowRoot).host;
  return parent ? directionOf(parent) : 'ltr';
}

function disabled(control: Control): boolean {
  if (control.disabled) return true;
  for (
    let parent = control.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (parent.localName !== 'fieldset' || !parent.hasAttribute('disabled'))
      continue;
    const legend = [...parent.children].find(
      (child) => child.localName === 'legend',
    );
    if (!legend?.contains(control)) return true;
  }
  return false;
}

// Encode listener-added Node Files with Node's multipart serializer. Happy
// DOM requires a buffered request body to resend it across a 307 or 308.
const multipartSubmissions = new WeakMap<
  object,
  { contentType: string; buffer?: Promise<Buffer> }
>();

export async function prepareFormSubmission(
  request: HappyDom.Request,
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): Promise<void> {
  const stream = request.body;
  const submission = stream && multipartSubmissions.get(stream);
  if (!submission) return;
  const buffer = await (submission.buffer ??= streamBuffer(stream));
  const encoded = new view.Request(request.url, {
    method: request.method,
    body: buffer,
  });
  request[symbols.body] = encoded[symbols.body];
  request[symbols.bodyBuffer] = buffer;
  request[symbols.contentLength] = buffer.length;
  request[symbols.contentType] = submission.contentType;
  request.headers.set('content-type', submission.contentType);
}

const formLineBreaks = (value: string) => value.replace(/\r\n|\r|\n/g, '\r\n');

/** Construct browser form entries with Node's multipart-compatible FormData. */
export function installFormData(
  view: HappyDom.Window,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const NativeFormData = FormData;
  const { requestSubmit, submit } = view.HTMLFormElement.prototype;
  const constructing = new WeakSet<HappyDom.HTMLFormElement>();
  const FormDataEvent = class FormDataEvent extends Event {
    #data: FormData;

    constructor(type: string, init: FormDataEventInit) {
      super(type, init);
      if (!(init?.formData instanceof NativeFormData)) {
        throw new TypeError('FormDataEvent requires a FormData object');
      }
      this.#data = init.formData;
    }

    get formData(): FormData {
      return this.#data;
    }
  };
  globalThis.FormDataEvent = FormDataEvent;

  Object.defineProperty(view.HTMLFormElement.prototype, 'requestSubmit', {
    value: function (
      this: HappyDom.HTMLFormElement,
      submitter?: Submitter | null,
    ): void {
      if (submitter != null) {
        requestSubmit.call(this, submitter);
        return;
      }
      if (!this.noValidate && !this.checkValidity()) return;
      const allowed = this.dispatchEvent(
        new view.SubmitEvent('submit', { bubbles: true, cancelable: true }),
      );
      if (allowed) submit.call(this);
    },
  });

  const StoryFormData = new Proxy(NativeFormData, {
    construct(target, [element, submitter], newTarget) {
      const data: FormData = Reflect.construct(target, [], newTarget);
      if (element === undefined) return data;
      if (!(element instanceof view.HTMLFormElement)) {
        throw new TypeError('FormData requires an HTMLFormElement');
      }
      const form = element[symbols.proxy] ?? element;
      // On a detached form, Happy DOM's bound getRootNode returns the raw
      // form while its descendant controls see the form proxy as their root.
      const node = form.getRootNode();
      const root = (node[symbols.proxy] ?? node) as
        HappyDom.Document | HappyDom.DocumentFragment | HappyDom.Element;
      const formId = form.id;
      let ownsExplicitControls: boolean | undefined;
      const belongsToForm = (control: Control) => {
        const id = control.getAttribute('form');
        if (id === null) return control.closest('form') === form;
        if (!id || id !== formId || control.getRootNode() !== root)
          return false;
        // An explicit owner uses the first exact ID match in tree order.
        // Happy DOM's selector parser does not handle every escaped ID.
        return (ownsExplicitControls ??=
          (root instanceof view.Element && root.id === id
            ? root
            : Array.from(root.querySelectorAll('[id]')).find(
                (element) => element.id === id,
              )) === form);
      };
      if (submitter != null) {
        const isButton =
          submitter instanceof view.HTMLButtonElement &&
          submitter.type === 'submit';
        const isInput =
          submitter instanceof view.HTMLInputElement &&
          (submitter.type === 'submit' || submitter.type === 'image');
        if (!isButton && !isInput)
          throw new TypeError('The element is not a submit button');
        if (!belongsToForm(submitter)) {
          throw new view.DOMException(
            'The submitter is not owned by this form',
            'NotFoundError',
          );
        }
      }
      if (constructing.has(form)) {
        throw new view.DOMException(
          'The form is already constructing its entry list',
          'InvalidStateError',
        );
      }
      constructing.add(form);
      try {
        for (const control of root.querySelectorAll<Control>(
          'input, button, select, textarea',
        )) {
          if (
            !belongsToForm(control) ||
            disabled(control) ||
            control.closest('datalist')
          )
            continue;
          const { name, value } = control;
          if (
            control instanceof view.HTMLInputElement &&
            control.type === 'image'
          ) {
            if (control === submitter) {
              const prefix = name ? `${name}.` : '';
              data.append(`${prefix}x`, '0');
              data.append(`${prefix}y`, '0');
            }
            continue;
          }
          if (!name) continue;
          if (control instanceof view.HTMLSelectElement) {
            for (const option of control.options) {
              if (
                option.selected &&
                !option.disabled &&
                !option.parentElement?.matches('optgroup[disabled]')
              ) {
                data.append(name, option.value);
              }
            }
          } else if (
            control instanceof view.HTMLInputElement &&
            control.type === 'file'
          ) {
            if (!control.files.length) {
              data.append(
                name,
                new File([], '', { type: 'application/octet-stream' }),
              );
            }
            for (const file of control.files) {
              data.append(
                name,
                new File([new Uint8Array(file[symbols.buffer])], file.name, {
                  type: file.type,
                  lastModified: file.lastModified,
                }),
              );
            }
          } else if (
            control instanceof view.HTMLButtonElement ||
            control.type === 'submit'
          ) {
            if (control === submitter) data.append(name, value);
          } else if (
            control instanceof view.HTMLTextAreaElement ||
            (control.type !== 'reset' &&
              control.type !== 'button' &&
              ((control.type !== 'checkbox' && control.type !== 'radio') ||
                control.checked))
          ) {
            data.append(
              name,
              control.type === 'hidden' && name.toLowerCase() === '_charset_'
                ? 'UTF-8'
                : value,
            );
          }
          const dirname = control.getAttribute('dirname');
          if (
            dirname &&
            (control instanceof view.HTMLTextAreaElement ||
              (control instanceof view.HTMLInputElement &&
                directionInputTypes.has(control.type) &&
                control.type !== 'reset' &&
                control.type !== 'button' &&
                (control.type !== 'submit' || control === submitter)))
          ) {
            data.append(dirname, directionOf(control));
          }
        }
        form.dispatchEvent(
          new FormDataEvent('formdata', {
            bubbles: true,
            formData: data,
          }) as unknown as HappyDom.Event,
        );
        return data;
      } finally {
        constructing.delete(form);
      }
    },
  });
  globalThis.FormData = StoryFormData;

  // Happy DOM constructs entries through its own window. Use the same data
  // as story code, then pass the listener's final entries to its navigation.
  Object.defineProperty(view, 'FormData', {
    value: new Proxy(view.FormData, {
      construct(target, [form, submitter], newTarget) {
        if (form === undefined) return Reflect.construct(target, [], newTarget);
        const method = submitter?.formMethod || form.method;
        const data = new StoryFormData(form, submitter);
        const encoding = (
          submitter?.getAttribute('formenctype') ?? form.enctype
        ).toLowerCase();
        if (method === 'get' || encoding !== 'multipart/form-data') {
          const entries = Array.from(
            data,
            ([name, value]): [string, string] => [
              formLineBreaks(name),
              formLineBreaks(typeof value === 'string' ? value : value.name),
            ],
          );
          if (method !== 'get' && encoding === 'text/plain') {
            return new view.Blob(
              [entries.map(([name, value]) => `${name}=${value}\r\n`).join('')],
              { type: 'text/plain' },
            );
          }
          return new URLSearchParams(entries);
        }
        const request = new Request('http://localhost/', {
          method: 'POST',
          body: data,
        });
        const body = request.body!;
        multipartSubmissions.set(body, {
          contentType: request.headers.get('content-type')!,
        });
        return body;
      },
    }),
  });
}
