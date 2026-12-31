import { defineMacro } from '../../define-macro';
import {
  applyTypewriterInert,
  composedElements,
  composedParent,
  FOCUSABLE_SELECTOR,
  holdTypewriterInert,
} from '../../utils/element-visibility';
import { watchShadowAttachments } from '../../utils/shadow-attachments';
import { typeText } from '../../utils/type-reveal';
import { DELAY_PARAMETER } from './macro-args';

let segmenter: Intl.Segmenter | undefined;

function updateInert(
  inner: HTMLElement,
  held: Map<Element, () => void>,
  revealed: number | undefined,
  text?: ReturnType<typeof typeText>,
): void {
  const hidden = new Set<Element>();
  if (revealed !== undefined && text) {
    for (const control of composedElements(inner)) {
      if (!control.matches(FOCUSABLE_SELECTOR)) continue;
      const span = text.offsets.get(control);
      if (span && span.end > span.start && revealed >= span.end) continue;
      hidden.add(control);
      if (!held.has(control)) held.set(control, holdTypewriterInert(control));
      applyTypewriterInert(control);
    }
  }
  for (const [control, release] of held) {
    if (hidden.has(control)) continue;
    held.delete(control);
    release();
  }
}

/**
 * The clip-path up to the UTF-16 offset `count` in `root`'s text, in
 * reading order: the boxes the browser laid out for them, each wrapped line
 * as far as its last revealed character, as one path in the coordinates of
 * `inner`'s box. Undefined where there is no layout to measure.
 */
function revealedPath(
  root: HTMLElement,
  inner: HTMLElement,
  count: number,
  text: ReturnType<typeof typeText>,
): string | undefined {
  const range = document.createRange();
  if (!range.getClientRects) return undefined;
  const emptyClip = 'inset(0 100% 0 0)';
  if (count === 0) return emptyClip;
  const rects: DOMRect[] = [];
  if (!text.needsNodeRanges) range.setStart(root, 0);
  for (const node of text.nodes) {
    const { start, end } = text.offsets.get(node)!;
    if (start >= count) break;
    if (text.needsNodeRanges || end >= count) {
      // Separate ranges stay within a shadow tree and omit boxes for text
      // with hidden visibility.
      if (text.needsNodeRanges) range.setStart(node, 0);
      range.setEnd(node, Math.min(count, end) - start);
      for (const rect of range.getClientRects()) rects.push(rect);
    }
  }
  if (rects.length === 0) return emptyClip;
  const origin = inner.getBoundingClientRect();
  let scaleX = inner.currentCSSZoom ?? 1;
  let scaleY = scaleX;
  for (let el: Element | null = inner; el; el = composedParent(el)) {
    const style = getComputedStyle(el);
    if (style.display === 'inline' || style.display === 'contents') continue;
    if (style.scale && style.scale !== 'none') {
      const [x, y = x] = style.scale.split(' ').map(Number);
      scaleX *= x!;
      scaleY *= y!;
    }
    if (style.transform && style.transform !== 'none') {
      const matrix = new DOMMatrixReadOnly(style.transform);
      // Z translation and scale do not change the local X/Y axes. Exclude
      // transforms that mix those axes or project through perspective.
      if (
        matrix.m12 === 0 &&
        matrix.m13 === 0 &&
        matrix.m14 === 0 &&
        matrix.m21 === 0 &&
        matrix.m23 === 0 &&
        matrix.m24 === 0 &&
        matrix.m31 === 0 &&
        matrix.m32 === 0 &&
        matrix.m34 === 0 &&
        matrix.m44 === 1
      ) {
        scaleX *= matrix.a;
        scaleY *= matrix.d;
      }
    }
  }
  if (!scaleX || !scaleY) return undefined;
  let path = '';
  for (const r of Array.from(rects)) {
    if (r.width === 0 && r.height === 0) continue;
    const x = (
      (scaleX > 0 ? r.left - origin.left : r.right - origin.right) / scaleX
    ).toFixed(2);
    const y = (
      (scaleY > 0 ? r.top - origin.top : r.bottom - origin.bottom) / scaleY
    ).toFixed(2);
    const width = (r.width / Math.abs(scaleX)).toFixed(2);
    const height = (r.height / Math.abs(scaleY)).toFixed(2);
    path += `M${x} ${y}h${width}v${height}h-${width}z`;
  }
  return path ? `path("${path}")` : emptyClip;
}

defineMacro({
  name: 'type',
  block: true,
  interpolate: true,
  parameters: [DELAY_PARAMETER],
  render({ children = [] }, ctx) {
    const { useState, useEffect, useLayoutEffect, useRef, useCallback } =
      ctx.hooks;
    const speed = ctx.args.delay ?? 0;
    const containerRef = useRef<HTMLSpanElement>(null);
    const innerRef = useRef<HTMLSpanElement>(null);
    const [clip, setClip] = useState<string | undefined>();
    // DOM ranges and observations use UTF-16 offsets. Each tick advances
    // to the end of one grapheme, even when it spans multiple text nodes.
    const [boundaries, setBoundaries] = useState<number[] | null>(null);
    const totalChars = boundaries?.length ?? 0;
    const [visibleChars, setVisibleChars] = useState(0);
    const visibleOffset = boundaries?.[visibleChars - 1] ?? 0;
    const visibleCharsRef = useRef(0);
    visibleCharsRef.current = visibleChars;
    // Empty text can still become reactive text later, which restarts typing.
    const done = boundaries !== null && visibleChars >= totalChars;
    const revealRef = useRef<number | undefined>(undefined);
    revealRef.current = done ? undefined : visibleOffset;
    const heldControls = useRef(new Map<Element, () => void>()).current;
    const measured = useRef<ReturnType<typeof typeText> | undefined>(undefined);
    const measureClip = useCallback(() => {
      const root = containerRef.current;
      const inner = innerRef.current;
      const offset = revealRef.current;
      setClip(
        root && inner && offset !== undefined && measured.current
          ? revealedPath(root, inner, offset, measured.current)
          : undefined,
      );
    }, []);
    useLayoutEffect(() => {
      const inner = innerRef.current;
      const container = containerRef.current;
      if (!inner || !container) return;
      const graphemes = (segmenter ??= new Intl.Segmenter(undefined, {
        granularity: 'grapheme',
      }));
      const options: MutationObserverInit = {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'href',
          'tabindex',
          'contenteditable',
          'controls',
          'disabled',
          'type',
          'inert',
          'slot',
          'name',
          'hidden',
          'class',
          'style',
          'open',
        ],
      };
      // Nested content can change independently of the typewriter, including
      // controls that a web component inserts in its own tree after mount.
      let observed = new Set<ShadowRoot>();
      const sync = () => {
        const previous = measured.current;
        const roots = new Set<ShadowRoot>();
        const next = typeText(inner, new WeakMap(), (root) => roots.add(root));
        if (
          observed.size !== roots.size ||
          [...roots].some((root) => !observed.has(root))
        ) {
          // Release roots that left the rendered tree, along with their listeners.
          observer.disconnect();
          observer.observe(inner, options);
          for (const root of observed)
            if (!roots.has(root)) root.removeEventListener('slotchange', sync);
          for (const root of roots) {
            observer.observe(root, options);
            if (!observed.has(root)) root.addEventListener('slotchange', sync);
          }
          observed = roots;
        }
        measured.current = next;
        if (next.text !== previous?.text) {
          setBoundaries(
            Array.from(
              graphemes.segment(next.text),
              ({ index, segment }) => index + segment.length,
            ),
          );
        } else {
          measureClip();
        }
        updateInert(inner, heldControls, revealRef.current, next);
      };
      const observer = new MutationObserver(sync);
      observer.observe(inner, options);
      // Ancestor attributes can change which text participates in the reveal
      // even after all currently visible text has finished typing.
      const ancestorObserver = new MutationObserver(sync);
      for (
        let ancestor = composedParent(container);
        ancestor;
        ancestor = composedParent(ancestor)
      ) {
        ancestorObserver.observe(ancestor, { attributes: true });
      }
      window.addEventListener('resize', sync);
      const stopWatching = watchShadowAttachments((host) => {
        for (let ancestor: Element | null = host; ancestor;) {
          if (ancestor === inner) {
            sync();
            break;
          }
          ancestor = composedParent(ancestor);
        }
      });
      sync();
      return () => {
        stopWatching();
        window.removeEventListener('resize', sync);
        observer.disconnect();
        ancestorObserver.disconnect();
        for (const root of observed)
          root.removeEventListener('slotchange', sync);
        updateInert(inner, heldControls, undefined);
      };
    }, [heldControls, measureClip]);

    // Typewriter interval
    useEffect(() => {
      if (totalChars === 0) return;
      if (visibleCharsRef.current >= totalChars) return;

      const timer = setInterval(() => {
        setVisibleChars((c) => {
          if (c >= totalChars) {
            clearInterval(timer);
            return c;
          }
          return c + 1;
        });
      }, speed);

      return () => clearInterval(timer);
    }, [totalChars, speed]);

    useLayoutEffect(() => {
      const inner = innerRef.current;
      if (inner)
        updateInert(inner, heldControls, revealRef.current, measured.current);
    }, [done, visibleOffset, heldControls]);

    useLayoutEffect(measureClip, [visibleOffset, boundaries, done]);

    useLayoutEffect(() => {
      const root = containerRef.current;
      if (!root || done) return;
      const observer =
        typeof ResizeObserver === 'function'
          ? new ResizeObserver(measureClip)
          : undefined;
      observer?.observe(root);
      // An inline span has no observable size. Watch the box that wraps it.
      for (
        let parent = composedParent(root);
        observer && parent;
        parent = composedParent(parent)
      ) {
        if (['inline', 'contents'].includes(getComputedStyle(parent).display))
          continue;
        observer.observe(parent);
        break;
      }
      return () => observer?.disconnect();
    }, [done, measureClip]);

    const cls = [
      'macro-type',
      done ? 'macro-type-done' : '',
      ctx.className || '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <span
        id={ctx.id}
        class={cls}
        ref={containerRef}
      >
        <span
          ref={innerRef}
          class="macro-type-inner"
          data-type-revealed={done ? undefined : visibleOffset}
          style={{
            display: 'inline',
            // Hide the initial paint without changing computed text visibility.
            opacity: boundaries === null ? 0 : undefined,
            clipPath: clip,
          }}
        >
          {ctx.renderNodes(children, { inline: true })}
        </span>
        {!done && totalChars > 0 && <span class="macro-type-cursor" />}
      </span>
    );
  },
});
