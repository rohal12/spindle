import type * as HappyDom from 'happy-dom';

type Control =
  | HappyDom.HTMLInputElement
  | HappyDom.HTMLButtonElement
  | HappyDom.HTMLSelectElement
  | HappyDom.HTMLTextAreaElement;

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

/** Construct browser form entries with Node's multipart-compatible FormData. */
export function installFormData(
  view: HappyDom.Window,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const NativeFormData = FormData;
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

  globalThis.FormData = new Proxy(NativeFormData, {
    construct(target, [form, submitter], newTarget) {
      const data: FormData = Reflect.construct(target, [], newTarget);
      if (form === undefined) return data;
      if (!(form instanceof view.HTMLFormElement)) {
        throw new TypeError('FormData requires an HTMLFormElement');
      }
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
            data.append(name, value);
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
}
