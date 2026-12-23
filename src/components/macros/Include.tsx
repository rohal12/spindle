import { createContext } from 'preact';
import { DisplayOnlyContext } from '../../display-only';
import { useStoryStore } from '../../store';
import { LateMountContext, useStoryFields } from '../../hooks/use-story-fields';
import { parseMarkup } from '../../markup/parse';
import { parseGeneration } from '../../markup/parse-generation';
import { NobrContext } from '../../markup/render';
import { defineMacro } from '../../define-macro';
import { evaluatePassageName } from './macro-args';
import { INCLUDE_PARAMETERS } from './include-args';
import { MacroError } from './MacroError';

const IncludeDepth = createContext(0);
const MAX_INCLUDE_DEPTH = 32;

defineMacro({
  name: 'include',
  interpolate: true,
  merged: true,
  parameters: INCLUDE_PARAMETERS,
  render(_props, ctx) {
    const displayOnly = ctx.hooks.useContext(DisplayOnlyContext);
    const depth = ctx.hooks.useContext(IncludeDepth);
    // Mounting in a passage that was left: it must not count (see
    // LateMountContext)
    const tooLate = ctx.hooks.useContext(LateMountContext)?.() ?? false;
    const { storyData } = useStoryFields('storyData');

    const { inline } = ctx.args;
    let passageName = '';
    let failure: { error: unknown } | undefined;
    try {
      passageName = evaluatePassageName(
        ctx.args.passage,
        ctx.evaluate!,
        useStoryStore.getState(),
      );
      if (depth >= MAX_INCLUDE_DEPTH) {
        failure = {
          error: new Error(
            `Cannot include "${passageName}": depth limit (${MAX_INCLUDE_DEPTH})`,
          ),
        };
      }
    } catch (error) {
      failure = { error };
    }

    const passage = failure ? undefined : storyData?.passages.get(passageName);
    // Parse once per included passage: the renderer keys children by AST
    // node identity, so a fresh AST is what remounts the content when the
    // included passage changes, while re-renders of the same passage keep
    // its macros mounted (#175).
    const ast = ctx.hooks.useMemo(
      () => (passage ? parseMarkup(passage.content) : null),
      [passage, passage?.content, parseGeneration()],
    );

    // Count the inclusion when its content mounts or the passage changes,
    // not on every render (an unrelated variable update re-renders it)
    // (tooLate is read when the effect runs for the content that mounted)
    const included = !!passage;
    ctx.hooks.useEffect(() => {
      if (included && !displayOnly && !tooLate) {
        useStoryStore.getState().trackRender(passageName);
      }
    }, [included, passageName, displayOnly]);

    if (!storyData) return null;
    if (failure) {
      return (
        <MacroError
          macro="include"
          error={failure.error}
        />
      );
    }
    if (!passage || !ast) return null;

    const nobr = passage.tags.includes('nobr');
    const content = inline
      ? ctx.wrap(ctx.renderInlineNodes(ast))
      : ctx.renderNodes(ast, {
          ...(nobr && { nobr }),
          wrap: !!(ctx.id || ctx.className),
        });

    return (
      <IncludeDepth.Provider value={depth + 1}>
        {nobr ? (
          <NobrContext.Provider value={true}>{content}</NobrContext.Provider>
        ) : (
          content
        )}
      </IncludeDepth.Provider>
    );
  },
});
