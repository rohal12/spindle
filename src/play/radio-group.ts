import type * as HappyDom from 'happy-dom';
import { formOwner, formTree } from './form-data';

type Input = HappyDom.HTMLInputElement;
type Symbols = typeof HappyDom.PropertySymbol;

const dirtyRadios = new WeakSet<Input>();

export function radioGroup(input: Input, symbols: Symbols): Input[] {
  if (!input.name) return [input];
  const root = formTree(input, symbols);
  if (root === input) return [input];
  const owner = formOwner(input, symbols);
  return Array.from(
    root.querySelectorAll<Input>('input[type="radio" i]'),
  ).filter(
    (radio) => radio.name === input.name && formOwner(radio, symbols) === owner,
  );
}

function setChecked(input: Input, checked: boolean, symbols: Symbols) {
  input[symbols.checked] = checked;
  input[symbols.clearCache]();
}

function uncheckPeers(input: Input, symbols: Symbols) {
  for (const peer of radioGroup(input, symbols)) {
    if (peer === input || !peer.checked) continue;
    dirtyRadios.add(peer);
    setChecked(peer, false, symbols);
  }
}

export function installRadioCheckedness(
  view: HappyDom.BrowserWindow,
  symbols: Symbols,
) {
  const prototype = view.HTMLInputElement.prototype;
  const checked = Object.getOwnPropertyDescriptor(prototype, 'checked')!;
  Object.defineProperty(prototype, 'checked', {
    ...checked,
    set(this: Input, value: boolean) {
      if (this.type !== 'radio') {
        checked.set!.call(this, value);
        return;
      }
      dirtyRadios.add(this);
      setChecked(this, Boolean(value), symbols);
      if (this.checked) uncheckPeers(this, symbols);
    },
  });

  const connected = prototype[symbols.connectedToNode];
  prototype[symbols.connectedToNode] = function () {
    connected.call(this);
    if (this.type === 'radio' && this.checked) uncheckPeers(this, symbols);
  };
  const updateGroup = (input: Input, name: string) => {
    if (input.type !== 'radio') return;
    if (name === 'checked' && !dirtyRadios.has(input)) {
      input[symbols.checked] = null;
    } else if (name !== 'type' && name !== 'name' && name !== 'form') {
      return;
    }
    if (input.checked) uncheckPeers(input, symbols);
  };
  const setAttribute = prototype[symbols.onSetAttribute];
  prototype[symbols.onSetAttribute] = function (attribute, previous) {
    setAttribute.call(this, attribute, previous);
    updateGroup(this, attribute.name);
  };
  const removeAttribute = prototype[symbols.onRemoveAttribute];
  prototype[symbols.onRemoveAttribute] = function (attribute) {
    removeAttribute.call(this, attribute);
    updateGroup(this, attribute.name);
  };
}

export function resetRadioGroup(
  input: Input,
  selections: Map<string, Input>,
  symbols: Symbols,
) {
  dirtyRadios.delete(input);
  if (!input.checked || !input.name) return;
  const previous = selections.get(input.name);
  if (previous) {
    dirtyRadios.add(previous);
    setChecked(previous, false, symbols);
  }
  selections.set(input.name, input);
}
