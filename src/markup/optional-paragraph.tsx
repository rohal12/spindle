import {
  Component,
  createPortal,
  type ComponentChildren,
  type RefCallback,
} from 'preact';
import { findDOMNode } from 'preact/compat';
import { useLayoutEffect, useMemo } from 'preact/hooks';

/** An empty text node that keeps a paragraph's place among its siblings. */
class Anchor extends Component {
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
    // Refs are set before layout effects run, so the effects of the content
    // (measuring, focusing) find it in the document
    const setAnchor: RefCallback<Anchor> = (instance) => {
      anchor = instance && (findDOMNode(instance) as ChildNode | null);
      place();
    };
    return { paragraph, place, setAnchor };
  }, []);

  // Siblings may have moved
  useLayoutEffect(place);
  useLayoutEffect(() => {
    // The content also updates without this component rendering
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
      <Anchor ref={setAnchor} />
    </>
  );
}
