import type * as HappyDom from 'happy-dom';
import {
  afterControlConnection,
  formOwner,
  formTree,
  watchFormIds,
} from './form-data';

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
  const owners = new WeakMap<Input, ReturnType<typeof formOwner>>();
  const reassociate = (element: HappyDom.Element) => {
    if (!(element instanceof view.HTMLInputElement) || !owners.has(element))
      return;
    const owner = formOwner(element, symbols);
    if (owners.get(element) === owner) return;
    owners.set(element, owner);
    if (element.checked) uncheckPeers(element, symbols);
  };
  const trackOwner = (radio: Input) => {
    if (
      radio.type === 'radio' &&
      radio.isConnected &&
      radio.hasAttribute('form')
    ) {
      owners.set(radio, formOwner(radio, symbols));
      watchFormIds(radio, symbols, reassociate);
    } else {
      owners.delete(radio);
    }
  };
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

  afterControlConnection(prototype, symbols.connectedToNode, (radio) => {
    trackOwner(radio);
    if (radio.type === 'radio' && radio.checked) uncheckPeers(radio, symbols);
  });
  afterControlConnection(prototype, symbols.connectedToDocument, trackOwner);
  const updateGroup = (input: Input, name: string) => {
    if (name === 'form' || name === 'type') trackOwner(input);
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
