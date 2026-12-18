import { composedElements, composedParent } from './element-visibility';

type SiblingPrefixes = {
  offsets: Map<Node, number>;
  next: number;
  length: number;
};

/** DOM text offsets for one synchronous observation, before the DOM changes. */
export type TypePrefixes = WeakMap<Node, SiblingPrefixes>;

/** Index preceding siblings once, including text hidden by CSS, as the clip does. */
function textBefore(node: Node, prefixes: TypePrefixes): number {
  const parent = node.parentNode!;
  let index = prefixes.get(parent);
  if (!index) {
    index = { offsets: new Map(), next: 0, length: 0 };
    prefixes.set(parent, index);
  }
  const known = index.offsets.get(node);
  if (known !== undefined) return known;

  // Happy DOM finds nextSibling with a linear search of the parent's children.
  const siblings = parent.childNodes;
  while (siblings[index.next] !== node) {
    const child = siblings[index.next]!;
    index.offsets.set(child, index.length);
    if (child.nodeType === 1 || child.nodeType === 3)
      index.length += child.textContent?.length ?? 0;
    index.next++;
  }
  index.offsets.set(node, index.length);
  return index.length;
}

/** The reveal remaining at a node inside one typewriter's DOM. */
export function revealedIn(
  root: Element,
  node: Node,
  count: number,
  prefixes: TypePrefixes,
): number {
  // Shadow content has no measured range until its containing type finishes.
  if (!root.contains(node)) return 0;
  for (let child = node; child !== root; child = child.parentNode!) {
    count -= textBefore(child, prefixes);
    if (count <= 0) return 0;
  }
  return Math.max(0, count);
}

/** Remaining revealed characters at this node, across nested typewriters. */
function revealedCharacters(node: Node, prefixes: TypePrefixes): number {
  let available = Infinity;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  for (let at = element; at; at = composedParent(at)) {
    const count = at.getAttribute('data-type-revealed');
    if (count === null) continue;
    const left = Number(count);
    if (!Number.isFinite(left)) continue;
    available = Math.min(available, revealedIn(at, node, left, prefixes));
  }
  return available;
}

/** Only the prefix that every containing typewriter has revealed. */
export function revealedText(
  node: Text,
  prefixes: TypePrefixes = new WeakMap(),
): string {
  return node.data.slice(0, revealedCharacters(node, prefixes));
}

/** Offer a control once its entire label is revealed, avoiding label spoilers.
 * Controls without DOM text have no measured clip boxes; wait for completion.
 */
export function isFullyRevealed(
  el: Element,
  prefixes: TypePrefixes = new WeakMap(),
): boolean {
  const available = revealedCharacters(el, prefixes);
  if (
    available !== Infinity &&
    (!el.textContent || available < el.textContent.length)
  )
    return false;
  // Custom controls may wrap a typewriter in their label. An enclosing
  // typewriter finishing does not reveal a slower one inside the control.
  for (const child of composedElements(el)) {
    if (
      child.hasAttribute('data-type-revealed') &&
      revealedCharacters(child, prefixes) < (child.textContent?.length ?? 0)
    )
      return false;
  }
  return true;
}
