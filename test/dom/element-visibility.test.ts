// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import {
  isReaderVisible,
  isRendered,
  isHidden,
} from '../../src/utils/element-visibility';

afterEach(() => document.body.replaceChildren());

it.each([
  '<div hidden style="display:block"><button>Action</button></div>',
  '<style>.show { display:block }</style><div hidden class="show"><button>Action</button></div>',
])('honors author display overrides of hidden (#768)', (html) => {
  document.body.innerHTML = html;
  expect(isHidden(document.querySelector('div')!)).toBe(false);
  expect(isReaderVisible(document.querySelector('button')!)).toBe(true);
});

it('hides contents, but keeps the content-visibility host box (#767, #768)', () => {
  document.body.innerHTML =
    '<div style="content-visibility:hidden"><button>Action</button></div>';
  const host = document.querySelector('div')!;
  const button = document.querySelector('button')!;
  expect(isReaderVisible(host)).toBe(true);
  expect(isReaderVisible(button)).toBe(false);
  host.style.contentVisibility = 'visible';
  expect(isReaderVisible(button)).toBe(true);
  host.setAttribute('hidden', 'until-found');
  host.style.removeProperty('content-visibility');
  expect(isReaderVisible(button)).toBe(false);
  host.style.contentVisibility = 'visible';
  expect(isReaderVisible(button)).toBe(true);
});

it.each(['', 'inline', 'contents', 'table-row', 'ruby', 'ruby-text'])(
  'ignores content-visibility without a layout containment box (%s, #767)',
  (display) => {
    document.body.innerHTML = `<span style="display:${display};content-visibility:hidden"><button>Action</button></span>`;
    expect(isReaderVisible(document.querySelector('button')!)).toBe(true);
  },
);

it.each(['inline-block', 'block'])(
  'hides content in layout containment boxes (%s, #767)',
  (display) => {
    document.body.innerHTML = `<span style="display:${display};content-visibility:hidden"><button>Action</button></span>`;
    expect(isReaderVisible(document.querySelector('button')!)).toBe(false);
  },
);

it.each([
  '<style>.show { display: block !important }</style><div class="show" style="display:none"><button>Action</button></div>',
  '<div style="display:none;display:block"><button>Action</button></div>',
])('uses cascaded display instead of raw declarations (#761)', (html) => {
  document.body.innerHTML = html;
  const el = document.querySelector('div')!;
  expect(isHidden(el)).toBe(false);
  expect(isReaderVisible(el.querySelector('button')!)).toBe(true);
});

it.each(['hidden', 'inert', 'display', 'aria-hidden'])(
  'checks %s on a shadow host and its ancestors (#650)',
  (gate) => {
    const outer = document.createElement('div');
    const host = document.createElement('div');
    outer.append(host);
    document.body.append(outer);
    const button = document.createElement('button');
    host.attachShadow({ mode: 'open' }).append(button);
    expect(isReaderVisible(button)).toBe(true);
    for (const el of [host, outer]) {
      if (gate === 'display') el.style.display = 'none';
      else el.setAttribute(gate, gate === 'aria-hidden' ? 'true' : '');
      expect(isReaderVisible(button)).toBe(false);
      el.removeAttribute(gate === 'display' ? 'style' : gate);
    }
    expect(isReaderVisible(button)).toBe(true);
  },
);

it('checks slotted ancestry and honors a bounded rendering root (#650)', () => {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<div style="display:none"><slot></slot></div>';
  const button = document.createElement('button');
  host.append(button);
  document.body.append(host);
  // happy-dom does not yet assign this browser-provided property.
  Object.defineProperty(button, 'assignedSlot', {
    value: root.querySelector('slot'),
  });
  expect(isReaderVisible(button)).toBe(false);
  root.querySelector('div')!.removeAttribute('style');
  host.style.display = 'none';
  expect(isRendered(button)).toBe(false);
  expect(isRendered(button, root.querySelector('slot')!)).toBe(true);
});

it('checks closed details through shadow hosts, preserving summary content (#650)', () => {
  const details = document.createElement('details');
  details.innerHTML =
    '<summary><div id="summary-host"></div></summary><div id="body-host"></div>';
  document.body.append(details);
  const makeButton = (id: string) => {
    const button = document.createElement('button');
    details.querySelector(id)!.attachShadow({ mode: 'open' }).append(button);
    return button;
  };
  const summary = makeButton('#summary-host');
  const body = makeButton('#body-host');
  expect(isRendered(summary)).toBe(true);
  expect(isRendered(body)).toBe(false);
  details.open = true;
  expect(isRendered(body)).toBe(true);
});

it('tracks the first summary through live closed-details changes (#831)', () => {
  const details = document.createElement('details');
  details.innerHTML =
    '<span>hidden</span><summary><button>First</button></summary><summary><button>Second</button></summary>';
  document.body.append(details);
  const [first, second] = details.querySelectorAll('summary');
  const check = (summary: HTMLElement, visible: boolean) => {
    expect(isHidden(summary)).toBe(!visible);
    expect(isRendered(summary.querySelector('button')!)).toBe(visible);
  };
  check(first!, true);
  check(second!, false);
  details.prepend(second!);
  check(first!, false);
  check(second!, true);
  second!.remove();
  check(first!, true);
  details.append(second!);
  details.open = true;
  check(first!, true);
  check(second!, true);
  details.open = false;
  check(second!, false);
});
