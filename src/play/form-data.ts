/// <reference lib="es2021.weakref" />

import { buffer as streamBuffer } from 'node:stream/consumers';
import type * as HappyDom from 'happy-dom';
import arabicLetter from '@unicode/unicode-17.0.0/Bidi_Class/Arabic_Letter/regex.mjs';
import leftToRight from '@unicode/unicode-17.0.0/Bidi_Class/Left_To_Right/regex.mjs';
import rightToLeft from '@unicode/unicode-17.0.0/Bidi_Class/Right_To_Left/regex.mjs';
import { textareaEntry } from './textarea-value';
import { unshadowForm } from '../utils/unshadow-form';

export type Submitter = HappyDom.HTMLInputElement | HappyDom.HTMLButtonElement;

export type Control =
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
    const raw = unshadowForm(node);
    let direction;
    if (raw.nodeType === 3) {
      direction = firstStrongDirection(raw.textContent ?? '');
    } else if (raw.nodeType === 1) {
      const child = raw as HappyDom.Element;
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
  element = unshadowForm(element);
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

export function isDisabledControl(
  control: Control | HappyDom.HTMLFieldSetElement,
): boolean {
  if (control.disabled) return true;
  for (
    let parent = control.parentElement;
    parent;
    parent = unshadowForm(parent).parentElement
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

export function reflectedSelectSize(value: string | null): number {
  const parsed = /^[\t\n\f\r ]*\+?(\d+)/.exec(value ?? '');
  const size = Number(parsed?.[1] ?? 0);
  return size <= 0x7fffffff ? size : 0;
}

export function selectSize(select: HappyDom.HTMLSelectElement): number {
  return (
    reflectedSelectSize(select.getAttribute('size')) ||
    (select.multiple ? 4 : 1)
  );
}

export function isDisabledOption(option: HappyDom.HTMLOptionElement): boolean {
  return (
    option.disabled || !!option.parentElement?.matches('optgroup[disabled]')
  );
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

type FormTree =
  HappyDom.Document | HappyDom.DocumentFragment | HappyDom.Element;

export function formTree(
  node: HappyDom.Node,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const root = unshadowForm(node).getRootNode();
  // Happy DOM binds form methods to the raw node behind the form proxy.
  return (root[symbols.proxy] ?? root) as FormTree;
}

export function findExactId(root: FormTree, id: string) {
  const raw = unshadowForm(root);
  return 'id' in raw && raw.id === id
    ? root
    : [...raw.querySelectorAll('[id]')].find(
        (element) => unshadowForm(element).id === id,
      );
}

function explicitFormId(control: HappyDom.Element): string | null {
  // Detached controls use their nearest ancestor form.
  return control.isConnected ? control.getAttribute('form') : null;
}

export function afterControlConnection<Control extends HappyDom.Element>(
  control: Control,
  hook:
    | typeof HappyDom.PropertySymbol.connectedToNode
    | typeof HappyDom.PropertySymbol.connectedToDocument
    | typeof HappyDom.PropertySymbol.disconnectedFromDocument
    | typeof HappyDom.PropertySymbol.disconnectedFromNode,
  update: (control: Control) => void,
): void {
  const original = control[hook];
  control[hook] = function (this: Control) {
    original.call(this);
    update(this);
  };
}

export function afterControlAttributeChange<Control extends HappyDom.Element>(
  control: Control,
  symbols: typeof HappyDom.PropertySymbol,
  update: (
    control: Control,
    attribute: HappyDom.Attr,
    previous: HappyDom.Attr | null,
  ) => void,
): void {
  const setAttribute = control[symbols.onSetAttribute];
  control[symbols.onSetAttribute] = function (attribute, previous) {
    setAttribute.call(this, attribute, previous);
    update(this, attribute, previous);
  };
  const removeAttribute = control[symbols.onRemoveAttribute];
  control[symbols.onRemoveAttribute] = function (attribute) {
    removeAttribute.call(this, attribute);
    update(this, attribute, attribute);
  };
}

type FormIdListener = (control: HappyDom.Element) => void;
type FormIdObserver = {
  notify: (record: HappyDom.MutationRecord) => void;
  listeners: Set<FormIdListener>;
};
const formIdObservers = new WeakMap<FormTree, FormIdObserver>();

/** Notice reassociation synchronously, even across two edits in one task. */
export function watchFormIds(
  control: HappyDom.Element,
  symbols: typeof HappyDom.PropertySymbol,
  listener: FormIdListener,
): void {
  const root = formTree(control, symbols);
  let observer = formIdObservers.get(root);
  if (!observer) {
    const listeners = new Set<FormIdListener>();
    const notify = (record: HappyDom.MutationRecord) => {
      const ids = new Set<string>();
      if (record.type === 'attributes') {
        const target = record.target as HappyDom.Element;
        if (record.oldValue) ids.add(record.oldValue);
        if (target.id) ids.add(target.id);
      } else {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node.nodeType !== 1) continue;
          const element = node as HappyDom.Element;
          if (element.id) ids.add(element.id);
          for (const child of element.querySelectorAll('[id]'))
            ids.add(child.id);
        }
      }
      if (!ids.size) return;
      for (const candidate of root.querySelectorAll('[form]')) {
        if (!ids.has(candidate.getAttribute('form')!)) continue;
        for (const notifyOwner of listeners) notifyOwner(candidate);
      }
    };
    observer = { listeners, notify };
    formIdObservers.set(root, observer);
    root[symbols.observeMutations]({
      callback: new WeakRef(notify),
      options: {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['id'],
      },
    });
  }
  observer.listeners.add(listener);
}

export function formOwner(
  control: HappyDom.Element,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const id = explicitFormId(control);
  const owner =
    id === null
      ? control.closest('form')
      : id
        ? findExactId(formTree(control, symbols), id)
        : null;
  return owner &&
    owner[symbols.nodeType] === 1 &&
    (owner as HappyDom.Element)[symbols.localName] === 'form'
    ? (owner as HappyDom.Element)
    : null;
}

export function formControls(
  element: HappyDom.HTMLFormElement,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const form = element[symbols.proxy] ?? element;
  const root = formTree(form, symbols);
  const formId = unshadowForm(form).id;
  let explicitOwner: boolean | undefined;
  const owns = (control: HappyDom.Element) => {
    const id = explicitFormId(control);
    if (id === null) return control.closest('form') === form;
    if (!id || id !== formId || formTree(control, symbols) !== root)
      return false;
    return (explicitOwner ??= findExactId(root, id) === form);
  };
  const collect = <T extends HappyDom.Element>(selector: string) =>
    [...unshadowForm(root).querySelectorAll<T>(selector)].filter(owns);
  return {
    owns,
    owned: () => collect<Control>('input, button, select, textarea'),
    listed: () =>
      collect<HappyDom.HTMLFormControlsCollection[number]>(
        'input, button, select, textarea, fieldset, object, output',
      ).filter(
        (control) =>
          control.localName !== 'input' ||
          control.getAttribute('type')?.toLowerCase() !== 'image',
      ),
  };
}

export function validateSubmitter(
  view: HappyDom.Window,
  submitter: unknown,
  owns: (control: Control) => boolean,
): asserts submitter is Submitter | null | undefined {
  if (submitter == null) return;
  const isButton =
    submitter instanceof view.HTMLButtonElement && submitter.type === 'submit';
  const isInput =
    submitter instanceof view.HTMLInputElement &&
    (submitter.type === 'submit' || submitter.type === 'image');
  if (!isButton && !isInput)
    throw new TypeError('The element is not a submit button');
  if (!owns(submitter)) {
    throw new view.DOMException(
      'The submitter is not owned by this form',
      'NotFoundError',
    );
  }
}

/** Construct browser form entries with Node's multipart-compatible FormData. */
export function installFormData(
  view: HappyDom.Window,
  symbols: typeof HappyDom.PropertySymbol,
) {
  const NativeFormData = FormData;
  const constructing = new WeakSet<HappyDom.HTMLFormElement>();
  const isConstructing = (form: HappyDom.HTMLFormElement) =>
    constructing.has(form[symbols.proxy] ?? form);
  const imageCoordinates = new WeakMap<Submitter, readonly [number, number]>();

  // Story code and Node's multipart APIs share the same File constructor.
  // Let Happy DOM carry those files without converting their contents.
  const { DataTransferItem, DataTransferItemList } = view;
  const { add } = DataTransferItemList.prototype;
  DataTransferItemList.prototype.add = function (item, type) {
    if (!(item instanceof File)) return add.call(this, item, type);
    const entry = new DataTransferItem(item as unknown as HappyDom.File);
    this.push(entry);
    return entry;
  };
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

  function collectEntries(
    form: HappyDom.HTMLFormElement,
    controls: ReturnType<typeof formControls>,
    submitter: Submitter | null | undefined,
    data: FormData,
  ): FormData {
    if (constructing.has(form)) {
      throw new view.DOMException(
        'The form is already constructing its entry list',
        'InvalidStateError',
      );
    }
    constructing.add(form);
    try {
      const entries = new NativeFormData();
      for (const control of controls.owned()) {
        if (isDisabledControl(control) || control.closest('datalist')) continue;
        const { name, value } = control;
        if (
          control instanceof view.HTMLInputElement &&
          control.type === 'image'
        ) {
          if (control === submitter) {
            const prefix = name ? `${name}.` : '';
            const [x, y] = imageCoordinates.get(submitter) ?? [0, 0];
            entries.append(`${prefix}x`, String(x));
            entries.append(`${prefix}y`, String(y));
          }
          continue;
        }
        if (!name) continue;
        if (control instanceof view.HTMLSelectElement) {
          for (const option of control.options) {
            if (option.selected && !isDisabledOption(option)) {
              entries.append(name, option.value);
            }
          }
        } else if (
          control instanceof view.HTMLInputElement &&
          control.type === 'file'
        ) {
          if (!control.files.length) {
            entries.append(
              name,
              new File([], '', { type: 'application/octet-stream' }),
            );
          }
          for (const file of control.files) {
            entries.append(
              name,
              file instanceof File
                ? file
                : new File([new Uint8Array(file[symbols.buffer])], file.name, {
                    type: file.type,
                    lastModified: file.lastModified,
                  }),
            );
          }
        } else if (control instanceof view.HTMLButtonElement) {
          if (control === submitter) entries.append(name, value);
        } else if (control.type === 'submit') {
          if (control === submitter) {
            const dirname = control.getAttribute('dirname');
            if (dirname) entries.append(dirname, directionOf(control));
            entries.append(name, control.getAttribute('value') ?? 'Submit');
          }
          continue;
        } else if (control instanceof view.HTMLTextAreaElement) {
          entries.append(name, textareaEntry(control, value));
        } else if (
          control.type !== 'reset' &&
          control.type !== 'button' &&
          ((control.type !== 'checkbox' && control.type !== 'radio') ||
            control.checked)
        ) {
          entries.append(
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
              control.type !== 'button'))
        ) {
          entries.append(dirname, directionOf(control));
        }
      }
      unshadowForm(form).dispatchEvent(
        new FormDataEvent('formdata', {
          bubbles: true,
          formData: entries,
        }) as unknown as HappyDom.Event,
      );
      for (const entry of entries)
        Reflect.apply(NativeFormData.prototype.append, data, entry);
      return data;
    } finally {
      constructing.delete(form);
    }
  }

  const StoryFormData = new Proxy(NativeFormData, {
    construct(target, [element, submitter], newTarget) {
      const data: FormData = Reflect.construct(target, [], newTarget);
      if (element === undefined) return data;
      if (!(element instanceof view.HTMLFormElement)) {
        throw new TypeError('FormData requires an HTMLFormElement');
      }
      const form = element[symbols.proxy] ?? element;
      const controls = formControls(form, symbols);
      validateSubmitter(view, submitter, controls.owns);
      return collectEntries(form, controls, submitter, data);
    },
  });
  globalThis.FormData = StoryFormData;

  function submissionData(
    element: HappyDom.HTMLFormElement,
    submitter?: Submitter | null,
  ): FormData | undefined {
    const form = element[symbols.proxy] ?? element;
    if (isConstructing(form)) return undefined;
    // A submit listener can move or remove the original button. Its
    // ownership was checked before dispatch and entries reflect the new tree.
    return collectEntries(
      form,
      formControls(form, symbols),
      submitter,
      new NativeFormData(),
    );
  }

  return { submissionData, isConstructing, imageCoordinates };
}

const formLineBreaks = (value: string) => value.replace(/\r\n|\r|\n/g, '\r\n');

export function encodeFormSubmission(
  view: HappyDom.Window,
  data: FormData,
  method: 'get' | 'post',
  encoding: string,
): URLSearchParams | HappyDom.Blob | NonNullable<Request['body']> {
  if (method === 'get' || encoding !== 'multipart/form-data') {
    const entries = Array.from(data, ([name, value]): [string, string] => [
      formLineBreaks(name),
      formLineBreaks(typeof value === 'string' ? value : value.name),
    ]);
    if (method === 'post' && encoding === 'text/plain') {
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
}
