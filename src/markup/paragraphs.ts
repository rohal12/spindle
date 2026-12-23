/**
 * Where macros stand in Markdown paragraphs. A macro body is rendered apart
 * from the text around it, so whether the body or the text around it makes
 * the `<p>` has to be settled before either renders: a macro in a sentence is
 * part of the sentence's paragraph, one that stands alone makes its own
 * paragraphs (#982).
 *
 * The answer depends on the markup alone, never on story state: a tree whose
 * shape followed a variable would remount macros and run `{set}` again.
 */
import type { ASTNode, HtmlNode, MacroNode } from './ast';
import { passageTarget } from '../components/macros/macro-args';
import { splitIncludeFlag } from '../components/macros/include-args';
import { widgetChildrenOf, type WidgetChildren } from '../interpolation';
import { getMacro, getMacroParameters } from '../registry';
import { useStoryStore } from '../store';
import { getWidget } from '../widgets/widget-registry';
import { markdownEvents } from './markdown';
import { parseMarkup } from './parse';

/** Two line endings (LF, CRLF or CR) with only whitespace between them. */
export const BLANK_LINE_RE = /(?:\r\n|\r(?!\n)|\n)\s*[\r\n]/;
const LINE_ENDING_RE = /[\r\n]/;
const STARTS_LINE_RE = /^[ \t]*[\r\n]/;

/** Whether a node shows nothing as text: whitespace, or a closed HTML comment. */
export function isBlankText(n: ASTNode): boolean {
  return n.type === 'text' && (n.comment === true || n.value.trim() === '');
}

/** Built-in macros that show nothing: they only act. */
const SETUP_MACROS = new Set([
  'set',
  'unset',
  'do',
  'computed',
  'widget',
  'watch',
  'unwatch',
  'goto',
  'stop',
]);

/** Built-in macros that show their body (or a passage) with no element of their own. */
const CONTENT_MACROS = new Set([
  'if',
  'switch',
  'for',
  'timed',
  'repeat',
  'include',
]);

const BLOCK_MACROS = new Set(['meter', 'save-manager', 'settings-controls']);

function isBuiltin(node: MacroNode): boolean {
  return (
    !getWidget(node.name) && getMacroParameters.source(node.name) === 'builtin'
  );
}

export function isSetupMacro(node: MacroNode): boolean {
  return SETUP_MACROS.has(node.name.toLowerCase()) && isBuiltin(node);
}

/** The passage an `{include}` names literally, if it exists. */
function includedPassage(node: MacroNode) {
  try {
    const target = passageTarget(splitIncludeFlag(node.rawArgs).passage ?? '');
    if (target.kind !== 'name') return undefined;
    return useStoryStore.getState().storyData?.passages.get(target.name);
  } catch {
    // Let the include report its own argument error at render.
    return undefined;
  }
}

/** The content a macro shows as far as the markup tells: its bodies. */
export function macroBodies(node: MacroNode): ASTNode[][] {
  const widget = getWidget(node.name);
  if (widget) return [widget.body];
  if (node.name.toLowerCase() === 'include' && isBuiltin(node)) {
    const passage = includedPassage(node);
    try {
      return passage ? [parseMarkup(passage.content)] : [];
    } catch {
      return []; // reported by the include
    }
  }
  const branches = node.branches?.map((branch) => branch.children) ?? [];
  return node.children.length > 0 ? [node.children, ...branches] : branches;
}

/** Literal block elements must stay outside generated Markdown paragraphs. */
const BLOCK_ELEMENTS = new Set(
  (
    'address article aside blockquote details dialog div dl dt dd fieldset ' +
    'figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li ' +
    'main menu nav ol p pre search section table ul'
  ).split(' '),
);

/** Transparent HTML containers can wrap either phrasing or block content. */
const TRANSPARENT_ELEMENTS = new Set(
  'a audio canvas del ins map noscript object slot video'.split(' '),
);
const blockHtml = new WeakMap<HtmlNode, boolean>();

function isBlockHtml(node: ASTNode): boolean {
  if (node.type !== 'html') return false;
  let block = blockHtml.get(node);
  if (block === undefined) {
    const tag = node.tag.toLowerCase();
    block =
      BLOCK_ELEMENTS.has(tag) ||
      (TRANSPARENT_ELEMENTS.has(tag) && node.children.some(isBlockHtml));
    blockHtml.set(node, block);
  }
  return block;
}

/**
 * How a node takes part in a paragraph:
 * - `silent`: shows nothing;
 * - `content`: shows a body and nothing around it, so the body can make the
 *   paragraphs in its place (`{if}`, `{include}`, `{@children}`);
 * - `widget`: the same, for a widget;
 * - `wrapper`: shows a body, perhaps in an element (custom macros, `{span}`,
 *   a macro with CSS selectors);
 * - `nobr`: shows a body without paragraphs;
 * - `block`: produces its own block element;
 * - `phrasing`: anything else, which is part of a sentence.
 */
export type ParagraphRole =
  'silent' | 'content' | 'widget' | 'wrapper' | 'nobr' | 'block' | 'phrasing';

export function paragraphRole(node: ASTNode): ParagraphRole {
  if (isBlankText(node)) return 'silent';
  if (node.type === 'variable') {
    return node.scope === 'local' && node.name === 'children'
      ? 'content'
      : 'phrasing';
  }
  if (node.type !== 'macro') return 'phrasing';
  const selectors =
    node.className ||
    node.id ||
    node.branches?.some((branch) => branch.className || branch.id);
  if (getWidget(node.name)) return selectors ? 'wrapper' : 'widget';
  if (!isBuiltin(node)) return getMacro(node.name) ? 'wrapper' : 'phrasing';
  const name = node.name.toLowerCase();
  if (SETUP_MACROS.has(name)) return 'silent';
  if (name === 'nobr') return 'nobr';
  if (name === 'span') return 'wrapper';
  if (BLOCK_MACROS.has(name)) return 'block';
  if (!CONTENT_MACROS.has(name)) return 'phrasing';
  return selectors || (name === 'include' && includesInline(node))
    ? 'wrapper'
    : 'content';
}

function includesInline(node: MacroNode): boolean {
  try {
    return splitIncludeFlag(node.rawArgs).inline;
  } catch {
    return false; // reported by the include
  }
}

/** The target an include will evaluate in its render scope. */
function isComputedInclude(node: MacroNode): boolean {
  if (
    node.name.toLowerCase() !== 'include' ||
    !isBuiltin(node) ||
    node.className ||
    node.id
  )
    return false;
  try {
    const { inline, passage } = splitIncludeFlag(node.rawArgs);
    return !inline && !!passage && passageTarget(passage).kind === 'expression';
  } catch {
    // The include reports its own argument error.
  }
  return false;
}

export function hasDynamicParagraphRole(
  node: ParagraphPart,
  slot: Slot,
): boolean {
  return (
    !!node &&
    typeof node !== 'string' &&
    (someShown(
      [node],
      slot,
      (part) => part.type === 'macro' && isComputedInclude(part),
    ) ||
      (node.type === 'macro' &&
        !getWidget(node.name) &&
        getMacroParameters.source(node.name) === 'user' &&
        macroBodies(node).some(hasMarkdownBlocks)))
  );
}

type Slot = WidgetChildren | null | undefined;

/**
 * Whether `test` holds for a node of `nodes` or of a body they show. HTML
 * elements are not entered: they make their own paragraphs. `slot` is what
 * `{@children}` stands for. Each body is searched once, so widgets that call
 * themselves end.
 */
function someShown(
  nodes: ASTNode[],
  slot: Slot,
  test: (node: ASTNode, nobr: boolean) => boolean,
  nobr = false,
  seen = new Set<ASTNode[]>(),
  testSlot?: (nodes: ASTNode[]) => boolean,
): boolean {
  if (seen.has(nodes)) return false;
  seen.add(nodes);
  return nodes.some((node) => {
    if (test(node, nobr)) return true;
    const role = paragraphRole(node);
    if (role === 'silent' || role === 'phrasing' || role === 'block')
      return false;
    if (node.type !== 'macro') {
      return (
        !!slot &&
        ((!nobr && testSlot?.(slot.nodes)) ||
          someShown(slot.nodes, slot.outer, test, nobr, seen, testSlot))
      );
    }
    const inner = getWidget(node.name)
      ? widgetChildrenOf(node.children, slot)
      : slot;
    const plain =
      nobr ||
      role === 'nobr' ||
      (node.name.toLowerCase() === 'include' &&
        isBuiltin(node) &&
        (includesInline(node) ||
          includedPassage(node)?.tags.includes('nobr') === true));
    return macroBodies(node).some((body) =>
      someShown(body, inner, test, plain, seen, testSlot),
    );
  });
}

const MARKDOWN_BLOCKS = new Set([
  'atxHeading',
  'setextHeading',
  'listOrdered',
  'listUnordered',
  'blockQuote',
  'thematicBreak',
  'codeFenced',
  'table',
]);
const markdownBlocks = new WeakMap<ASTNode[], boolean>();

export function hasMarkdownBlocks(nodes: ASTNode[]): boolean {
  let blocks = markdownBlocks.get(nodes);
  if (blocks === undefined) {
    // Use the same Markdown grammar and opaque inline placeholders as render.
    const markdown = nodes
      .map((part) =>
        part.type === 'text' ? part.value : '<span data-tw=0:0></span>',
      )
      .join('');
    blocks = markdownEvents(markdown).some(
      ([event, token]) => event === 'enter' && MARKDOWN_BLOCKS.has(token.type),
    );
    markdownBlocks.set(nodes, blocks);
  }
  return blocks;
}

function hasMacroMarkdownBlocks(node: ASTNode): boolean {
  if (node.type !== 'macro') return false;
  const name = node.name.toLowerCase();
  return (
    (!!getWidget(node.name) ||
      (isBuiltin(node) &&
        CONTENT_MACROS.has(name) &&
        !(name === 'include' && includesInline(node)))) &&
    macroBodies(node).some(hasMarkdownBlocks)
  );
}

/** Whether nodes show blocks or, outside nobr, several paragraphs. */
export function showsBlocks(
  nodes: ASTNode[],
  slot?: Slot,
  nobr = false,
): boolean {
  return someShown(
    nodes,
    slot,
    (node, plain) =>
      isBlockHtml(node) ||
      paragraphRole(node) === 'block' ||
      (!plain &&
        (hasMacroMarkdownBlocks(node) ||
          (node.type === 'text' &&
            !node.comment &&
            BLANK_LINE_RE.test(node.value)))),
    nobr,
    undefined,
    hasMarkdownBlocks,
  );
}

/** Whether nodes show text written in the markup, outside HTML elements. */
export function showsText(nodes: ASTNode[], slot?: Slot): boolean {
  return someShown(
    nodes,
    slot,
    (node) => node.type === 'text' && !isBlankText(node),
  );
}

/** Whether the tags of a macro stand on other lines than its body. */
function hasBodyLines(node: MacroNode): boolean {
  const bodies = macroBodies(node);
  const first = bodies[0]?.[0];
  const last = bodies[bodies.length - 1]?.slice(-1)[0];
  return (
    first?.type === 'text' &&
    STARTS_LINE_RE.test(first.value) &&
    last?.type === 'text' &&
    endsAtLineStart(last.value)
  );
}

/** Whether only spaces and tabs follow the last line ending of `text`. */
function endsAtLineStart(text: string): boolean {
  let i = text.length;
  while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t')) i--;
  return i > 0 && LINE_ENDING_RE.test(text[i - 1]!);
}

/** Whether nothing shown shares the line with `nodes[at]`, on one side. */
function lineIsClear(nodes: ASTNode[], at: number, step: 1 | -1): boolean {
  for (let i = at + step; i >= 0 && i < nodes.length; i += step) {
    const node = nodes[i]!;
    if (node.type === 'text' && !node.comment) {
      if (
        step === 1
          ? STARTS_LINE_RE.test(node.value)
          : endsAtLineStart(node.value)
      )
        return true;
    }
    if (paragraphRole(node) !== 'silent') return false;
  }
  return true;
}

/**
 * Whether `nodes[at]` splits the paragraph it is written in, as a block
 * element does: it shows blocks or several paragraphs, or it stands on lines
 * of its own as a built-in macro with its body on the lines between its tags,
 * or as an `{include}` of a passage only known at run time. An `{include}` of
 * a known passage goes by its content instead: wrapping a long line, as the
 * formatter does, can leave it alone on the next.
 */
export function splitsParagraph(
  nodes: ASTNode[],
  at: number,
  slot: Slot,
): boolean {
  const node = nodes[at]!;
  if (node.type === 'html') return isBlockHtml(node);
  const role = paragraphRole(node);
  if (role === 'silent' || role === 'phrasing') return false;
  if (
    role === 'content' &&
    node.type === 'macro' &&
    (node.name.toLowerCase() === 'include'
      ? !includedPassage(node)
      : hasBodyLines(node)) &&
    lineIsClear(nodes, at, -1) &&
    lineIsClear(nodes, at, 1)
  ) {
    return true;
  }
  return showsBlocks([node], slot);
}

/** What stands in a paragraph: a node, literal text, or other output (null). */
export type ParagraphPart = ASTNode | string | null;

/**
 * Who makes the `<p>` of a paragraph made of `parts`:
 * - `none`: nobody, it shows nothing;
 * - `bodies`: the bodies of its macros, which stand alone;
 * - `paragraph`: the paragraph itself, with its macros as part of a sentence.
 */
export function paragraphOwner(
  parts: ParagraphPart[],
): 'none' | 'bodies' | 'paragraph' {
  let shown = 0;
  let newLine = true;
  let shared = false;
  let widgets = false;
  for (const part of parts) {
    if (typeof part === 'string') {
      // Not trim(): a no-break space is text in markdown
      if (/[^ \t\r\n]/.test(part)) return 'paragraph';
      newLine ||= LINE_ENDING_RE.test(part);
      continue;
    }
    const role = part ? paragraphRole(part) : 'phrasing';
    if (role === 'silent') continue;
    if (role !== 'content' && role !== 'widget') return 'paragraph';
    // `{for @x of $list}{@x} {/for}`: the iterations share one line
    if (
      part!.type === 'macro' &&
      part!.name === 'for' &&
      role === 'content' &&
      !hasBodyLines(part!) &&
      !showsText(part!.children) &&
      !showsBlocks(part!.children)
    )
      return 'paragraph';
    shown++;
    widgets ||= role === 'widget';
    shared ||= !newLine;
    newLine = false;
  }
  if (shown === 0) return 'none';
  return shown > 1 && (shared || widgets) ? 'paragraph' : 'bodies';
}

/**
 * Whether nodes without text of their own still read as text: a macro whose
 * body holds text shares its line with something that is part of a sentence
 * (`{$name} {if $on}waves{/if}`), or, among the `prose` of a passage, a
 * widget is given text to show in an inline element
 * (`{say "ann"}"Hello."{/say}`).
 */
export function readsAsText(
  nodes: ASTNode[],
  slot: Slot,
  prose: boolean,
): boolean {
  const isText = (node: ASTNode) => showsText([node], slot);
  let previous: ASTNode | undefined;
  for (const node of nodes) {
    if (isBlankText(node)) {
      if (node.type === 'text' && LINE_ENDING_RE.test(node.value))
        previous = undefined;
      continue;
    }
    const role = paragraphRole(node);
    if (role === 'silent') continue;
    if (role === 'nobr' || splitsParagraph([node], 0, slot)) {
      previous = undefined;
      continue;
    }
    if (
      prose &&
      role === 'widget' &&
      node.type === 'macro' &&
      showsText(node.children, slot) &&
      !isText(node)
    )
      return true;
    if (previous) {
      const pair = [previous, node];
      const inSentence = pair.some((n) => {
        const r = paragraphRole(n);
        return (
          r === 'phrasing' ||
          (r === 'widget' && !isText(n)) ||
          (prose && r === 'wrapper')
        );
      });
      if (inSentence && pair.some(isText)) return true;
    }
    previous = node;
  }
  return false;
}

/**
 * Whether a paragraph made of `parts` may turn out to show nothing: all of it
 * is values and macros whose output only rendering tells.
 */
export function mayShowNothing(parts: ParagraphPart[]): boolean {
  return parts.every((part) => {
    if (typeof part === 'string') return !/[^ \t\r\n]/.test(part);
    if (!part) return false;
    if (part.type === 'variable' || part.type === 'expression') {
      return !part.className && !part.id;
    }
    return (
      paragraphRole(part) !== 'phrasing' ||
      (part.type === 'macro' && part.name === 'print')
    );
  });
}
