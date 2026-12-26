import { createContext, createPortal, type ComponentChildren } from 'preact';
import { findDOMNode } from 'preact/compat';
import { useLayoutEffect, useMemo } from 'preact/hooks';
import { ParagraphAnchor } from './optional-paragraph';

interface ParagraphLayout {
  setBlock(part: object, block: boolean): void;
}

export const ParagraphLayoutContext = createContext<ParagraphLayout | null>(
  null,
);

/** Report block content when the macro actually renders this fragment. */
export function ParagraphContent({
  block,
  layout,
  children,
}: {
  block: boolean;
  layout: ParagraphLayout;
  children: ComponentChildren;
}) {
  const part = useMemo(() => ({}), []);
  // Set the role before Preact inserts the fragment's DOM and runs its effects.
  layout.setBlock(part, block);
  useLayoutEffect(() => () => layout.setBlock(part, false), [layout, part]);
  return children;
}

/** A stable portal target whose content can move between paragraph runs. */
function paragraphPart(place: () => void, schedulePlace: () => void) {
  const target = document.createDocumentFragment();
  const start = document.createTextNode('');
  const end = document.createTextNode('');
  const paragraph = document.createElement('p');
  target.append(start, end);
  const insertDetached = target.insertBefore.bind(target);

  const blocks = new Set<object>();
  const owned = new WeakSet<Node>();
  let placedAsBlock = false;
  let wrapped = false;
  function* nodes() {
    for (let node = start.nextSibling; node && node !== end;) {
      const next = node.nextSibling;
      yield node;
      node = next;
    }
  }
  function hasContent() {
    for (const node of nodes()) {
      if (
        node.nodeType === Node.ELEMENT_NODE ||
        /[^ \t\r\n]/.test(node.nodeValue ?? '')
      )
        return true;
    }
    return false;
  }
  target.insertBefore = (node, reference) => {
    const before =
      reference &&
      owned.has(reference) &&
      reference.parentNode === end.parentNode &&
      start.compareDocumentPosition(reference) &
        Node.DOCUMENT_POSITION_FOLLOWING &&
      end.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_PRECEDING
        ? reference
        : end;
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of node.childNodes) owned.add(child);
    } else owned.add(node);
    const parent = before.parentNode!;
    if (parent === target) insertDetached(node, before);
    else parent.insertBefore(node, before);
    const block = blocks.size > 0;
    // Most inline insertions already land in the correct paragraph. Only
    // layout changes must run before the inserted content's layout effects.
    if (block !== placedAsBlock || (!block && !wrapped && hasContent()))
      place();
    return node;
  };
  const move = (
    parent: Node,
    before: ChildNode | null,
    inParagraph = false,
  ) => {
    placedAsBlock = blocks.size > 0;
    wrapped = inParagraph;
    if (end.parentNode !== parent || end.nextSibling !== before) {
      for (const node of [start, ...nodes(), end]) {
        // On browsers with state-preserving moves, keep focus and other
        // state when reflowing already-connected elements.
        if (
          parent instanceof Element &&
          parent.moveBefore &&
          parent.isConnected &&
          node.isConnected
        )
          parent.moveBefore(node, before);
        else parent.insertBefore(node, before);
      }
    }
    return start;
  };
  return {
    target,
    paragraph,
    move,
    dispose() {
      paragraph.remove();
      start.remove();
      end.remove();
    },
    get block() {
      return blocks.size > 0;
    },
    hasContent,
    layout: {
      setBlock(part: object, block: boolean) {
        const wasBlock = blocks.size > 0;
        if (block) blocks.add(part);
        else blocks.delete(part);
        // A role change can leave the same DOM in place. Reconcile after
        // Preact finishes the update even if there is no insertion to hook.
        if (wasBlock !== blocks.size > 0) schedulePlace();
      },
    },
  };
}

/** Split around the macros that currently produce block content. */
export function DynamicParagraph({
  parts,
}: {
  parts: { children: ComponentChildren; dynamic: boolean }[];
}) {
  // Each part stays mounted while its neighbors switch between inline and
  // block output. Moving the output also preserves input DOM and local state.
  const { sections, setAnchor, place, dispose } = useMemo(() => {
    let anchor: ChildNode | null = null;
    let observer: MutationObserver | undefined;
    let scheduled = false;
    const sections = parts.map(() => paragraphPart(place, schedulePlace));
    function schedulePlace() {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        place();
      });
    }
    function place() {
      const parent = anchor?.parentNode;
      if (!anchor || !(parent instanceof Element)) return;
      const used = new Set<HTMLParagraphElement>();
      let before = anchor;
      for (let i = sections.length - 1; i >= 0;) {
        const section = sections[i]!;
        if (section.block) {
          before = section.move(parent, before);
          i--;
          continue;
        }
        const end = i;
        let hasContent = false;
        do {
          hasContent ||= sections[i]!.hasContent();
          i--;
        } while (i >= 0 && !sections[i]!.block);
        if (!hasContent) {
          for (let j = end; j > i; j--)
            before = sections[j]!.move(parent, before);
          continue;
        }
        const { paragraph } = sections[i + 1]!;
        used.add(paragraph);
        if (paragraph.parentNode !== parent || paragraph.nextSibling !== before)
          parent.insertBefore(paragraph, before);
        let next: ChildNode | null = null;
        for (let j = end; j > i; j--)
          next = sections[j]!.move(paragraph, next, true);
        before = paragraph;
      }
      for (const { paragraph } of sections) {
        if (paragraph.parentNode && !used.has(paragraph)) paragraph.remove();
      }
    }
    return {
      sections,
      place,
      setAnchor(instance: ParagraphAnchor | null) {
        observer?.disconnect();
        anchor = instance && (findDOMNode(instance) as ChildNode | null);
        if (anchor?.parentNode) {
          place();
          observer = new MutationObserver(place);
          observer.observe(anchor.parentNode, {
            childList: true,
            characterData: true,
            subtree: true,
          });
        }
      },
      dispose() {
        observer?.disconnect();
        anchor = null;
        for (const section of sections) section.dispose();
      },
    };
  }, [parts.length]);

  useLayoutEffect(place);
  useLayoutEffect(() => dispose, [dispose]);

  return (
    <>
      {parts.map(({ children, dynamic }, i) => {
        const { layout, target } = sections[i]!;
        return createPortal(
          dynamic ? (
            <ParagraphLayoutContext.Provider value={layout}>
              {children}
            </ParagraphLayoutContext.Provider>
          ) : (
            children
          ),
          target,
        );
      })}
      <ParagraphAnchor ref={setAnchor} />
    </>
  );
}
