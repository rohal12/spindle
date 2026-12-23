import {
  Component,
  createPortal,
  type ComponentChildren,
  type RefCallback,
} from 'preact';
import { findDOMNode } from 'preact/compat';
import { useLayoutEffect, useMemo } from 'preact/hooks';

/** An empty text node that keeps a paragraph's place among its siblings. */
export class ParagraphAnchor extends Component {
  override render() {
    return '';
  }
}

/** Whether a paragraph holds nothing but whitespace and comments. */
function isEmpty(paragraph: Element): boolean {
  return Array.from(paragraph.childNodes).every(
    (node) =>
      node.nodeType === Node.COMMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE &&
        !/[^ \t\r\n]/.test(node.nodeValue ?? '')),
  );
}

/**
 * The paragraph of macros that may all turn out to show nothing: a custom
 * macro that only acts, two false `{if}`s on one line. Its `<p>` is in the
 * document only while there is something in it (#982).
 *
 * Only rendering tells, and may tell otherwise later. Rendering the content
 * with or without a `<p>` accordingly would remount it and run its `{set}`s
 * again, so the content stays mounted in one element, which is put in its
 * place and taken out again. A portal renders in the same pass as the content
 * around it, so the order of macros and of their effects stays the same.
 */
export function OptionalParagraph({
  children,
}: {
  children?: ComponentChildren;
}) {
  const { paragraph, place, setAnchor } = useMemo(() => {
    const paragraph = document.createElement('p');
    let anchor: ChildNode | null = null;
    const place = () => {
      if (!anchor || isEmpty(paragraph)) paragraph.remove();
      else if (paragraph.nextSibling !== anchor) anchor.before(paragraph);
    };
    // A portal child can update without refreshing the anchor ref. Place
    // the paragraph as Preact inserts its output, before that child commits.
    const insertBefore = paragraph.insertBefore;
    paragraph.insertBefore = function (node, reference) {
      const inserted = insertBefore.call(this, node, reference);
      if (anchor && !paragraph.parentNode) place();
      return inserted as typeof node;
    };
    // Refs are set before layout effects run, so the effects of the content
    // (measuring, focusing) find it in the document
    const setAnchor: RefCallback<ParagraphAnchor> = (instance) => {
      anchor = instance && (findDOMNode(instance) as ChildNode | null);
      place();
    };
    return { paragraph, place, setAnchor };
  }, []);

  // Siblings may have moved
  useLayoutEffect(place);
  useLayoutEffect(() => {
    // Remove a paragraph emptied by a child update, and handle text edits.
    const observer = new MutationObserver(place);
    observer.observe(paragraph, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      paragraph.remove();
    };
  }, []);

  return (
    <>
      {createPortal(children, paragraph)}
      <ParagraphAnchor ref={setAnchor} />
    </>
  );
}
