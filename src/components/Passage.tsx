import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'preact/hooks';
import { parseMarkup } from '../markup/parse';
import { parseGeneration } from '../markup/parse-generation';
import type { ASTNode } from '../markup/ast';
import {
  renderNodes,
  FlowContext,
  NobrContext,
  ViewScopeContext,
  InterfaceContext,
  useViewScope,
} from '../markup/render';
import {
  LateMountContext,
  OutgoingContext,
  useStoryFields,
} from '../hooks/use-story-fields';
import { usePassageRenderOptions } from '../hooks/use-render-options';
import type { Passage as PassageData } from '../parser';
import { sourceLocationOf } from '../utils/source-location';
import { emitFromRender } from '../event-emitter';
import { duringEntryRender } from '../triggers';
import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import {
  claimPassageLifecycle,
  EntryRenderContext,
  markPassageRendered,
} from '../passage-render-state';
import { errorMessage } from '../utils/error-message';

/**
 * Parsed AST per passage. The renderer keys children by AST node identity,
 * so re-rendering a passage (e.g. PassageReady on every PassageDisplay
 * render) must reuse its AST — a fresh parse would remount every macro in
 * it and re-run its {set}/{do} side effects (#175).
 */
const astCache = new WeakMap<
  PassageData,
  { content: string; generation: number; ast: ASTNode[] }
>();

function parsePassage(passage: PassageData): ASTNode[] {
  const cached = astCache.get(passage);
  const generation = parseGeneration();
  if (
    cached &&
    cached.content === passage.content &&
    cached.generation === generation
  )
    return cached.ast;
  const ast = parseMarkup(passage.content);
  astCache.set(passage, { content: passage.content, generation, ast });
  return ast;
}

/** Render a passage's text. Call it while rendering: it reads contexts. */
export function renderPassageContent(passage: PassageData) {
  const options = usePassageRenderOptions(passage.tags.includes('nobr'));
  const ast = parsePassage(passage);
  return renderNodes(ast, options);
}

/**
 * A passage's rendered content, drawn again only when the passage or its
 * text changes (the props are compared shallowly, so a parent re-rendering
 * with the same passage skips it).
 *
 * It is a component and not a vnode kept by `useMemo`. A kept vnode that is
 * placed again carries Preact's links (its parent, its rendered children) to
 * the tree it was first placed in. A navigation's tree reaches the kept vnode
 * of the passage on its way out, so every tree held the one before it and
 * none was ever freed. The `content` prop is only here so that an edit of
 * the passage text in place draws it again.
 */
const PassageBody = memo(function PassageBody({
  passage,
}: {
  passage: PassageData;
  content: string;
}) {
  try {
    return <>{renderPassageContent(passage)}</>;
  } catch (err) {
    return (
      <div class="error">
        Error parsing passage &ldquo;{passage.name}&rdquo;
        {sourceLocationOf(passage)}: {errorMessage(err)}
      </div>
    );
  }
});

/**
 * A special passage shown with every passage (PassageHeader, PassageFooter,
 * PassageDone), in its wrapper; nothing if it has no content. One that fails
 * to render is logged and left out, so it can't take the passage down with
 * it. Memoized like PassageBody.
 */
const SpecialPassage = memo(function SpecialPassage({
  passage,
  kind,
}: {
  passage: PassageData;
  content: string;
  kind: 'header' | 'footer' | 'done';
}) {
  let content: ComponentChildren;
  try {
    content = renderPassageContent(passage);
  } catch (err) {
    console.error(`spindle: Error in ${passage.name}:`, err);
    return null;
  }
  if (!content) return null;
  if (kind === 'done') {
    return (
      <EntryRenderBoundary>
        <div hidden>{content}</div>
      </EntryRenderBoundary>
    );
  }
  return <div class={`passage-${kind}`}>{content}</div>;
});

export interface PassageProps {
  passage: PassageData;
  dataTransition?: string;
  /** The navigation this passage displays; omitted for placeholders. */
  navigationId?: number;
}

const CODE_PASSAGES = new Set([
  'PassageReady',
  'PassageHeader',
  'PassageFooter',
  'PassageDone',
]);

/** PassageDone mounts after the main passage committed, but replays on load. */
function EntryRenderBoundary({ children }: { children: ComponentChildren }) {
  const phase = useRef({ pending: true });
  useLayoutEffect(() => {
    phase.current.pending = false;
  }, []);
  return (
    <EntryRenderContext.Provider value={phase.current}>
      {children}
    </EntryRenderContext.Provider>
  );
}

export function Passage({
  passage,
  dataTransition,
  navigationId,
}: PassageProps) {
  const { storyData } = useStoryFields('storyData');
  const isCodePassage = CODE_PASSAGES.has(passage.name);
  const [doneReady, setDoneReady] = useState(false);

  // Code passages are shown without the special passages
  const special = (name: string) =>
    isCodePassage ? undefined : storyData?.passages.get(name);
  const specialPassage = (name: string, kind: 'header' | 'footer' | 'done') => {
    const found = special(name);
    return found ? (
      <SpecialPassage
        passage={found}
        content={found.content}
        kind={kind}
      />
    ) : null;
  };
  const donePassage = special('PassageDone');

  // Defer PassageDone to after DOM commit
  useEffect(() => {
    if (
      donePassage &&
      navigationId !== undefined &&
      claimPassageLifecycle('done', navigationId)
    ) {
      setDoneReady(true);
    }
  }, [passage.name, navigationId]);

  // Signal that this passage's DOM is committed (after descendants' layout
  // effects, before paint). Runs once per mount: PassageDisplay keys the
  // Passage so every navigation that shows a passage mounts a new one.
  const elRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = elRef.current;
    if (!element) return;
    const emit = () => emitFromRender('passagerender', passage.name, element);
    const remove = markPassageRendered(navigationId, element);
    if (navigationId === undefined) emit();
    else duringEntryRender(emit);
    return remove;
  }, [passage.name, navigationId]);

  // The macros that mount after this passage was left must not run (see
  // LateMountContext). Those of its first render are not late: that render
  // may itself navigate away, and the macros after the navigation still run.
  const hasLeft = useContext(OutgoingContext);
  const committed = useRef(false);
  useLayoutEffect(() => {
    committed.current = true;
  }, []);
  const lateMount = useCallback(
    () => committed.current && !!hasLeft?.(),
    [hasLeft],
  );

  const nobr = passage.tags.includes('nobr');
  const viewScope = useViewScope();

  const inner = (
    <InterfaceContext.Provider value={false}>
      <ViewScopeContext.Provider value={viewScope}>
        <LateMountContext.Provider value={lateMount}>
          <div
            ref={elRef}
            class="passage"
            data-passage={passage.name}
            data-tags={passage.tags.join(' ')}
            data-transition={dataTransition}
          >
            <FlowContext.Provider value="prose">
              {specialPassage('PassageHeader', 'header')}
              <PassageBody
                passage={passage}
                content={passage.content}
              />
              {specialPassage('PassageFooter', 'footer')}
              {doneReady && specialPassage('PassageDone', 'done')}
            </FlowContext.Provider>
          </div>
        </LateMountContext.Provider>
      </ViewScopeContext.Provider>
    </InterfaceContext.Provider>
  );

  return nobr ? (
    <NobrContext.Provider value={true}>{inner}</NobrContext.Provider>
  ) : (
    inner
  );
}
