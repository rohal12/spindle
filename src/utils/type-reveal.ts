import { composedElements, composedParent } from './element-visibility';

/** DOM text offsets for one synchronous observation, before the DOM changes. */
export type TypePrefixes = WeakMap<Node, number>;

/** Index all siblings once, including text hidden by CSS, as the clip does. */
function textBefore(node: Node, prefixes: TypePrefixes): number {
  const known = prefixes.get(node);
  if (known !== undefined) return known;
  let length = 0;
  // Happy DOM finds nextSibling with a linear search of the parent's children.
  for (const child of node.parentNode!.childNodes) {
    prefixes.set(child, length);
    if (child.nodeType === 1 || child.nodeType === 3)
      length += child.textContent?.length ?? 0;
  }
  return prefixes.get(node)!;
}

/** Remaining revealed characters at this node, across nested typewriters. */
function revealedCharacters(node: Node, prefixes: TypePrefixes): number {
  let available = Infinity;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  for (let at = element; at; at = composedParent(at)) {
    const count = at.getAttribute('data-type-revealed');
    if (count === null) continue;
    let left = Number(count);
    if (!Number.isFinite(left)) continue;
    // The visual clip counts DOM text, including text hidden by other CSS.
    // Shadow content has no measured range until its containing type finishes.
    if (!at.contains(node)) return 0;
    for (let child = node; child !== at; child = child.parentNode!) {
      left -= textBefore(child, prefixes);
    }
    available = Math.min(available, Math.max(0, left));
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
