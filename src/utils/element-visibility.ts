import { attachedShadowRoot } from './shadow-attachments';
import { unshadowForm } from './unshadow-form';

function isHTMLSlot(node: ParentNode | null): node is HTMLSlotElement {
  const slot = node as Partial<HTMLSlotElement> | null;
  return (
    slot?.localName === 'slot' &&
    slot.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
    typeof slot.assignedNodes === 'function'
  );
}

/** Closed roots hide assignedSlot, and some DOM shims omit the property. */
export function renderedSlot(node: Element | Text): HTMLSlotElement | null {
  const raw = unshadowForm(node);
  const assigned = raw.assignedSlot;
  if (assigned) return assigned;
  const host = raw.parentElement;
  if (!host || (host.shadowRoot && assigned === null)) return null;
  const root = attachedShadowRoot(host);
  for (const slot of root?.querySelectorAll('slot') ?? []) {
    if (isHTMLSlot(slot) && slot.assignedNodes().includes(node)) return slot;
  }
  return null;
}

/** The parent in the rendered tree, including slots and shadow hosts. */
export function composedParent(el: Element | Text): Element | null {
  const raw = unshadowForm(el);
  return (
    renderedSlot(el) ??
    raw.parentElement ??
    (raw.getRootNode() as ShadowRoot).host ??
    null
  );
}

/** Rendered child nodes: shadow content, slot assignments, or fallback. */
export function composedChildNodes(root: ParentNode): Node[] {
  root = unshadowForm(root);
  if (isHTMLSlot(root)) {
    // Visit nested slots themselves so their visibility and filters apply.
    const assigned = root.assignedNodes();
    if (assigned.length) return assigned;
  }
  return Array.from((attachedShadowRoot(root as Element) ?? root).childNodes);
}

/** The elements among a container's rendered child nodes. */
export function composedChildren(root: ParentNode): Element[] {
  return composedChildNodes(root).filter(
    (node): node is Element => unshadowForm(node).nodeType === 1,
  );
}

/** Authored elements in rendered order; unassigned light DOM is omitted. */
export function* composedElements(root: ParentNode): Generator<HTMLElement> {
  for (const el of composedChildren(root)) {
    yield el as HTMLElement;
    yield* composedElements(el);
  }
}

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  'summary',
  '[contenteditable]',
  '[tabindex]',
].join(',');

/** Elements whose content is never text the reader reads. */
const NOT_TEXT = new Set(['script', 'style', 'template', 'noscript']);
const SVG_NOT_TEXT = new Set([
  'title',
  'desc',
  'metadata',
  'defs',
  'symbol',
  'clippath',
  'mask',
  'pattern',
  'marker',
]);

// DOM shims may omit the native hidden rules. Supply their defaults at zero
// specificity, before author rules, so the CSS cascade still decides visibility.
const hiddenDefaults = new WeakSet<Node>();
const needsHiddenDefaults = new WeakMap<Document, boolean>();
function ensureHiddenDefaults(el: Element): void {
  if (!el.hasAttribute('hidden')) return;
  const doc = el.ownerDocument;
  const view = doc.defaultView ?? globalThis.window;
  let needed = needsHiddenDefaults.get(doc);
  if (needed === undefined) {
    const detached = doc.implementation.createHTMLDocument('');
    const probe = detached.createElement('div');
    probe.hidden = true;
    detached.body.append(probe);
    // Browsers don't compute styles in documents without a browsing context.
    needed = view?.getComputedStyle(probe).display === 'block';
    needsHiddenDefaults.set(doc, needed);
  }
  const root = el.getRootNode() as Document | ShadowRoot;
  if (!needed || hiddenDefaults.has(root)) return;
  const container = root.nodeType === 9 ? (root as Document).head : root;
  if (root.nodeType !== 9 && !('host' in root)) return;
  const style = doc.createElement('style');
  style.textContent =
    ':where([hidden]:not([hidden="until-found" i])){display:none}' +
    ':where([hidden="until-found" i]){content-visibility:hidden}';
  container.prepend(style);
  hiddenDefaults.add(root);
}

/** Detached/headless DOMs may have no computed value; CSSOM still resolves
 * duplicate inline declarations and priorities correctly.
 */
export function styleValue(
  el: Element,
  name:
    | 'display'
    | 'visibility'
    | 'content-visibility'
    | 'white-space'
    | 'white-space-collapse'
    | 'opacity',
): string {
  const raw = unshadowForm(el);
  ensureHiddenDefaults(raw);
  return (
    (raw.ownerDocument.defaultView ?? globalThis.window)
      ?.getComputedStyle?.(el)
      .getPropertyValue(name) ||
    (raw as HTMLElement).style?.getPropertyValue(name) ||
    ''
  );
}

/** A traversal's summary index, discarded before the DOM can change. */
export type DetailsSummaries = WeakMap<Element, Element | null>;

/** The first direct summary, shared by visibility and native focus checks. */
export function firstSummary(
  details: Element,
  summaries?: DetailsSummaries,
): Element | null {
  const known = summaries?.get(details);
  if (known !== undefined) return known;
  let summary = details.firstElementChild;
  while (summary && summary.localName !== 'summary')
    summary = summary.nextElementSibling;
  summaries?.set(details, summary);
  return summary;
}

/** Only the first direct summary is visible in a closed details element. */
function isFirstSummary(el: Element, summaries?: DetailsSummaries): boolean {
  return (
    el.localName === 'summary' &&
    el.parentElement !== null &&
    el === firstSummary(el.parentElement!, summaries)
  );
}

/** Opacity hides paint, independent of native keyboard focus. */
export function isTransparent(el: Element): boolean {
  el = unshadowForm(el);
  const opacity = styleValue(el, 'opacity');
  if (
    !opacity ||
    Number(opacity.replace(/%$/, '')) !== 0 ||
    styleValue(el, 'display') === 'contents'
  )
    return false;
  // Reader observations track the mounted passage during its built-in fade.
  return !(
    el.matches('.passage[data-transition]') &&
    el
      .getAnimations?.()
      .some(
        (animation) =>
          'animationName' in animation &&
          animation.animationName === 'passage-fade-in',
      )
  );
}

/**
 * Whether the element hides its whole subtree, including stylesheet rules.
 * This needs computed styles but no layout, so it also works headlessly.
 * A symbol referenced by SVG use is rendered only as an instance root.
 */
export function isHidden(
  el: Element,
  svgInstanceRoot = false,
  summaries?: DetailsSummaries,
): boolean {
  const display = styleValue(el, 'display');
  const raw = unshadowForm(el);
  return (
    (raw.hasAttribute('hidden') &&
      raw.getAttribute('hidden')?.toLowerCase() !== 'until-found' &&
      display === '') ||
    raw.getAttribute('aria-hidden') === 'true' ||
    display === 'none' ||
    isTransparent(el) ||
    NOT_TEXT.has(raw.localName.toLowerCase()) ||
    (raw.namespaceURI === 'http://www.w3.org/2000/svg' &&
      SVG_NOT_TEXT.has(raw.localName.toLowerCase()) &&
      !(svgInstanceRoot && raw.localName.toLowerCase() === 'symbol')) ||
    (raw.parentElement?.tagName === 'DETAILS' &&
      !raw.parentElement.hasAttribute('open') &&
      !isFirstSummary(el, summaries))
  );
}

// Layout containment cannot apply to these box types. In particular, an
// ordinary inline span still paints its contents with content-visibility:hidden.
const NO_LAYOUT_CONTAINMENT = new Set([
  'none',
  'contents',
  'ruby',
  'ruby-base',
  'ruby-text',
  'ruby-base-container',
  'ruby-text-container',
  'table-row',
  'table-row-group',
  'table-header-group',
  'table-footer-group',
  'table-column',
  'table-column-group',
]);

/** content-visibility suppresses contents only in layout containment boxes. */
export function hidesContents(el: Element): boolean {
  el = unshadowForm(el);
  const value = styleValue(el, 'content-visibility');
  const hidden =
    value === 'hidden' ||
    (value === '' &&
      el.getAttribute('hidden')?.toLowerCase() === 'until-found');
  if (!hidden) return false;
  // Some headless DOMs omit the native table-cell and inline display defaults.
  const display =
    styleValue(el, 'display') ||
    (el.localName === 'td' || el.localName === 'th' ? 'table-cell' : 'inline');
  if (NO_LAYOUT_CONTAINMENT.has(display)) return false;
  if (display === 'inline' || display === 'inline list-item') {
    // SVG rendering and native replaced/formatting contexts still suppress
    // their contents even when the computed display is inline.
    return (
      el.namespaceURI === 'http://www.w3.org/2000/svg' ||
      el.matches(
        'img, input, textarea, select, button, fieldset, video, audio, canvas, iframe, embed',
      )
    );
  }
  return true;
}

/**
 * Whether `el` is in a closed `<details>`, other than in the summary that
 * toggles it: the browser renders none of that content (#389).
 */
function inClosedDetails(
  el: Element,
  root?: Element,
  summaries?: DetailsSummaries,
): boolean {
  for (let child = el; child !== root;) {
    const parent = composedParent(child);
    if (!parent) break;
    if (parent.localName === 'details' && !parent.hasAttribute('open')) {
      if (!isFirstSummary(child, summaries)) return true;
    }
    child = parent;
  }
  return false;
}

/**
 * Whether CSS leaves `el` in the tab sequence: not `visibility: hidden`
 * (inherited, so the computed value covers ancestors), not inside a
 * `display: none` element and not in the hidden content of a closed
 * `<details>`. An optional root bounds ancestor checks, so observations can
 * read StoryContext inside its deliberately hidden host.
 */
export function isRendered(
  el: Element,
  root?: Element,
  checkVisibility = true,
  summaries?: DetailsSummaries,
): boolean {
  const visibility = styleValue(el, 'visibility');
  if (checkVisibility && (visibility === 'hidden' || visibility === 'collapse'))
    return false;
  for (let e: Element | null = el; e;) {
    if (styleValue(e, 'display') === 'none') return false;
    if (e !== el && hidesContents(e)) return false;
    if (e === root) break;
    const parent: Element | null = unshadowForm(e).parentElement;
    // Connected light DOM may have no place in its host's rendered tree.
    const next = composedParent(e);
    if (parent && next === parent && attachedShadowRoot(parent)) return false;
    // Slot fallback disappears whenever any light-DOM nodes are assigned.
    if (
      isHTMLSlot(parent) &&
      parent.assignedNodes().length > 0 &&
      renderedSlot(e) !== parent
    )
      return false;
    e = next;
  }
  return !inClosedDetails(el, root, summaries);
}

// A control can be clipped by several nested typewriters. Keep its native
// focus suppressed until each of them releases it.
const typewriterInert = new WeakMap<Element, number>();
const TYPEWRITER_INERT_VALUE = 'spindle-typewriter';

function isAuthoredInert(el: Element): boolean {
  const inert = unshadowForm(el).getAttribute('inert');
  return (
    inert !== null &&
    (inert !== TYPEWRITER_INERT_VALUE || !typewriterInert.has(el))
  );
}

export function hasInertAncestor(el: Element, root?: Element): boolean {
  for (let at: Element | null = el; at; at = composedParent(at)) {
    if (isAuthoredInert(at)) return true;
    if (at === root) break;
  }
  return false;
}

/** Keep the control inert if the author has not already set the attribute. */
export function applyTypewriterInert(control: Element): void {
  if (!control.hasAttribute('inert'))
    control.setAttribute('inert', TYPEWRITER_INERT_VALUE);
}

export function holdTypewriterInert(control: Element): () => void {
  typewriterInert.set(control, (typewriterInert.get(control) ?? 0) + 1);
  return () => {
    const remaining = typewriterInert.get(control)! - 1;
    if (remaining > 0) {
      typewriterInert.set(control, remaining);
    } else {
      typewriterInert.delete(control);
      if (control.getAttribute('inert') === TYPEWRITER_INERT_VALUE)
        control.removeAttribute('inert');
    }
  };
}

/** Whether an element can be seen by a reader or offered as an action. */
export function isReaderVisible(
  el: Element,
  summaries: DetailsSummaries = new WeakMap(),
  checkVisibility = true,
): boolean {
  if (
    !unshadowForm(el).isConnected ||
    !isRendered(el, undefined, checkVisibility, summaries)
  )
    return false;
  for (let at: Element | null = el; at; at = composedParent(at)) {
    // Action visibility checks the typewriter's reveal separately.
    if (isHidden(at, false, summaries) || isAuthoredInert(at)) return false;
  }
  return true;
}
