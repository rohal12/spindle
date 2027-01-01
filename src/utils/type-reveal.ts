import {
  composedChildNodes,
  composedElements,
  composedParent,
  hidesContents,
  isRendered,
  styleValue,
} from './element-visibility';
import { attachedShadowRoot } from './shadow-attachments';
import { unshadowForm } from './unshadow-form';

type TypeText = {
  text: string;
  nodes: Text[];
  offsets: WeakMap<Node, { start: number; end: number }>;
  needsNodeRanges: boolean;
};
export type TypeTextCache = WeakMap<Element, TypeText>;

/** Measure text in rendered order, omitting unassigned light DOM. */
export function typeText(
  root: Element,
  cache: TypeTextCache,
  observeShadow?: (root: ShadowRoot) => void,
): TypeText {
  const cached = cache.get(root);
  if (cached) return cached;
  const offsets: TypeText['offsets'] = new WeakMap();
  const nodes: Text[] = [];
  const parts: string[] = [];
  let length = 0;
  let needsNodeRanges = false;

  function visit(node: Element | Text, visible = true) {
    const start = length;
    if (node.nodeType === 3) {
      if (!visible) {
        needsNodeRanges = true;
        return;
      }
      const text = node as Text;
      nodes.push(text);
      parts.push(text.data);
      length += text.length;
    } else {
      const element = node as Element;
      if (
        element.localName === 'style' ||
        element.localName === 'script' ||
        !isRendered(element, root, false) ||
        hidesContents(element)
      )
        return;
      const shadow = attachedShadowRoot(element);
      if (shadow) {
        needsNodeRanges = true;
        observeShadow?.(shadow);
      }
      const visibility = styleValue(element, 'visibility');
      const showsText = visibility
        ? visibility !== 'hidden' && visibility !== 'collapse'
        : visible;
      for (const child of composedChildNodes(element)) {
        if (child.nodeType === 1 || child.nodeType === 3)
          visit(child as Element | Text, showsText);
      }
    }
    offsets.set(node, { start, end: length });
  }

  visit(root);
  const result = { text: parts.join(''), nodes, offsets, needsNodeRanges };
  cache.set(root, result);
  return result;
}

/** Remaining revealed characters at this node, across nested typewriters. */
function revealedCharacters(
  node: Element | Text,
  cache: TypeTextCache,
): number {
  let available = Infinity;
  const element =
    node.nodeType === 1 ? (node as Element) : composedParent(node);
  for (let at = element; at; at = composedParent(at)) {
    const count = unshadowForm(at).getAttribute('data-type-revealed');
    if (count === null) continue;
    const offset = Number(count);
    if (!Number.isFinite(offset)) continue;
    const span = typeText(at, cache).offsets.get(node);
    available = Math.min(
      available,
      span ? Math.max(0, offset - span.start) : 0,
    );
  }
  return available;
}

/** Only the prefix that every containing typewriter has revealed. */
export function revealedText(
  node: Text,
  cache: TypeTextCache = new WeakMap(),
): string {
  return node.data.slice(0, revealedCharacters(node, cache));
}

/** Offer a control once its entire label is revealed, avoiding label spoilers.
 * Controls without DOM text have no measured clip boxes; wait for completion.
 */
export function isFullyRevealed(
  el: Element,
  cache: TypeTextCache = new WeakMap(),
): boolean {
  const available = revealedCharacters(el, cache);
  if (available !== Infinity) {
    const length = typeText(el, cache).text.length;
    if (!length || available < length) return false;
  }
  // Custom controls may wrap a typewriter in their label. An enclosing
  // typewriter finishing does not reveal a slower one inside the control.
  for (const child of composedElements(el)) {
    if (
      unshadowForm(child).hasAttribute('data-type-revealed') &&
      revealedCharacters(child, cache) < typeText(child, cache).text.length
    )
      return false;
  }
  return true;
}
