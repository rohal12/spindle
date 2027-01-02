import safeParse from 'postcss-safe-parser';
import { isBlockMacro } from '../markup/ast';
import { decodeAttributeText } from '../markup/html-references';
import { cssUnescape } from '../utils/css-unescape';
import { isJavaScriptType } from '../utils/script-type';
import { analyzeMarkup, tokenizeMarkupTolerant } from '../markup/parse';
import type { PairedNode } from '../markup/pair';
import type { HtmlToken, MacroToken } from '../markup/tokens';
import { segmentRegions } from './segment';
import { markdownLines } from './markdown-lines';
import { sourceLines } from './source-lines';
import {
  formatJS,
  formatCSS,
  formatHTML as formatHTMLPrettier,
  type PrettierLike,
} from './prettier';
import {
  multilineJsLiterals,
  replaceSpindleTokens,
  restoreHtmlTokens,
  replaceSvgBlocks,
  placeholdersIntact,
  sameSpindleTokens,
  SPINDLE_PLACEHOLDERS,
  SVG_PLACEHOLDERS,
  scanSpindleMarkup,
} from './placeholders';

export type { PrettierLike };

export interface PassageFormatOptions {
  /** The passage's kind (default: 'normal'). A script or stylesheet passage is formatted whole as JavaScript or CSS. */
  kind?: 'normal' | 'script' | 'stylesheet';
  /**
   * Prettier (`prettier` or `prettier/standalone` with the babel, estree,
   * postcss and html plugins), for the code, styles and HTML in the passage.
   * Without it, or where it throws, that text stays as written.
   */
  prettier?: PrettierLike;
  /**
   * The options Prettier is given (default: `{ tabWidth: 2 }`). They replace
   * the default; the formatter sets `parser` (and HTML whitespace handling)
   * itself. Standalone Prettier needs its `plugins` in every call: wrap
   * `prettier` to add them rather than passing them here.
   */
  prettierOptions?: object;
  /** Returns true if the named macro is a block/container macro (default: the built-in block macros and the names the passage closes with `{/name}`). Replaces that default whole; use `blockMacros` to add to it. */
  isBlock?: (name: string) => boolean;
  /** Names of block macros to add to the default `isBlock` (ignored when `isBlock` is given), such as the ones the story or a Twine editor knows. */
  blockMacros?: Iterable<string>;
  /** Returns true for sub-macros that dedent to parent level (default: else, elseif, next, case, default). */
  isDedentingSubMacro?: (name: string) => boolean;
  /** If set, wrap prose lines exceeding this character count. */
  maxLineLength?: number;
  /** Indent each block macro level with one tab or 1–256 spaces (default: 2). */
  indent?: 'tab' | number;
}

// Editor settings can supply arbitrary numbers. Bound the generated padding.
const MAX_INDENT_WIDTH = 256;

/** Default dedenting sub-macros. */
const DEFAULT_DEDENTING = new Set([
  'else',
  'elseif',
  'next',
  'case',
  'default',
]);

/** The names of the macros the passage closes with `{/name}`: block macros it defines itself. */
export function closedMacroNames(text: string): Set<string> {
  const found = new Set<string>();
  for (const t of tokenizeMarkupTolerant(text).tokens) {
    if (t.type === 'macro' && t.isClose) found.add(t.name.toLowerCase());
  }
  return found;
}

/** The built-in block macros (and the block widgets the runtime has defined) plus those the passage closes. */
function defaultIsBlock(
  text: string,
  extra: Iterable<string> = [],
): (name: string) => boolean {
  const closed = closedMacroNames(text);
  for (const name of extra) closed.add(name.toLowerCase());
  return (name) => isBlockMacro(name) || closed.has(name.toLowerCase());
}

/**
 * Format the text of one passage.
 *
 * Rules:
 *  1. Indent content inside block macros by the requested amount (default: 2 spaces)
 *  2. Dedenting sub-macros (else, elseif, next, case, default) snap to parent indent level
 *  3. Remove trailing whitespace from each line, keeping Markdown hard breaks
 *     (two trailing spaces) and list/code-fence indentation in prose
 *  4. Format `<script>` and HTML blocks, and the whole body of a script or
 *     stylesheet passage, with Prettier (when given)
 *  5. Make the result end with a single newline, in the line-ending style of
 *     the text
 */
export async function formatPassage(
  body: string,
  options: PassageFormatOptions = {},
): Promise<string> {
  // Format the text after any leading byte order marks and keep the prefix.
  let start = 0;
  while (body.charCodeAt(start) === 0xfeff) start++;
  const text = body.slice(start);
  // Format with LF endings, then give the output the text's own style
  const eol = dominantEol(text);
  const output = await formatLf(text.replace(/\r\n/g, '\n'), options);
  if (output === undefined) return body;
  return (
    body.slice(0, start) +
    (eol === '\r\n' ? output.replace(/\n/g, '\r\n') : output)
  );
}

/**
 * The text's line-ending style: whichever of CRLF and LF is more common,
 * the first one found when equally common. (Spindle's compiler normalizes
 * CRLF to LF, so the choice never changes what a story does.)
 */
function dominantEol(text: string): '\n' | '\r\n' {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  if (crlf !== lf) return crlf > lf ? '\r\n' : '\n';
  return text.indexOf('\r\n') !== -1 &&
    text.indexOf('\r\n') < text.indexOf('\n')
    ? '\r\n'
    : '\n';
}

/** `text` with every `from` replaced by `to`, literally. */
function replaceAll(text: string, from: string, to: string): string {
  return text.split(from).join(to);
}

/**
 * Newline stand-in inside multiline Spindle tokens. A private-use character
 * absent from the document: not whitespace, so no line-based step touches it.
 */
function* newlineSentinels(text: string): Generator<string, void> {
  const characters = new Set(text.match(/[\uE000-\uF8FF]/g));
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const ch = String.fromCharCode(code);
    if (!characters.has(ch)) yield ch;
  }
}

/**
 * Join each multiline token (macro, interpolation or link, as the Spindle
 * runtime tokenizes it) onto its line with `sentinel` for its newlines. The
 * line-based formatting steps then see one line and cannot re-indent, wrap,
 * trim, segment or re-flow the runtime payload inside it.
 *
 * The body of a `{do}` macro is JavaScript, executed as written: a template
 * literal (or a string continued with a backslash) that spans lines is a
 * value, so its line breaks and the whitespace after them must survive
 * formatting. Those literals are joined too.
 */
function protectMultilineTokens(body: string, sentinel: string): string {
  const { tokens, doBlocks } = scanSpindleMarkup(body);
  const spans: [number, number][] = [];
  for (const m of tokens) {
    if (m.token.includes('\n')) spans.push([m.start, m.end]);
  }
  for (const block of doBlocks) {
    for (const [a, b] of multilineJsLiterals(
      body.slice(block.bodyStart, block.bodyEnd),
    )) {
      spans.push([block.bodyStart + a, block.bodyStart + b]);
    }
  }
  return joinSpans(body, spans, sentinel);
}

/**
 * The JavaScript `code` with the line breaks of its multiline string and
 * template literals replaced by `sentinel`: re-indenting its lines then
 * leaves the literals' values as written.
 */
function joinJsLiterals(code: string, sentinel: string): string {
  return joinSpans(code, multilineJsLiterals(code), sentinel);
}

/** `text` with the line breaks inside each of `spans` replaced by `sentinel`. */
function joinSpans(
  text: string,
  spans: [number, number][],
  sentinel: string,
): string {
  let out = '';
  let last = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    out += text.slice(last, a) + replaceAll(text.slice(a, b), '\n', sentinel);
    last = b;
  }
  return out + text.slice(last);
}

/** Collapse the trailing blank lines without probing every whitespace suffix. */
function trimBlankLines(text: string): string {
  let end = text.length;
  let newline = false;
  while (end > 0 && /[ \t\n]/.test(text[end - 1]!)) {
    newline ||= text[end - 1] === '\n';
    end--;
  }
  return newline ? text.slice(0, end) + '\n' : text;
}

async function formatLf(
  text: string,
  options: PassageFormatOptions,
): Promise<string | undefined> {
  const { prettier, prettierOptions } = options;
  // Trailing blank lines are not part of the passage's text
  let body = text;

  if (options.kind === 'script' || options.kind === 'stylesheet') {
    const format = options.kind === 'script' ? formatJS : formatCSS;
    const code = body.trim();
    const formatted = await format(code, prettier, prettierOptions);
    return (formatted ?? code).trim() + '\n';
  }

  const isBlock = options.isBlock ?? defaultIsBlock(body, options.blockMacros);
  const { tokens, errors } = analyzeMarkup(body, { hooks: { isBlock } });
  // Pairing retains a tolerant tree beyond the runtime's nesting limit.
  // Leave unsupported passages intact before any recursive formatter walks.
  if (errors.some((error) => error.code === 'nesting-limit')) {
    return text;
  }
  // A passage stylesheet can preserve whitespace anywhere in the passage.
  // Selectors can depend on the runtime DOM and the property is inherited.
  let cssStart: number | undefined;
  for (const token of tokens) {
    if (token.type !== 'html' || token.tag.toLowerCase() !== 'style') continue;
    if (!token.isClose && !token.isSelfClose) {
      cssStart = token.end;
    } else if (token.isClose && cssStart !== undefined) {
      if (cssControlsWhitespace(body.slice(cssStart, token.start))) return text;
      cssStart = undefined;
    }
  }
  if (cssStart !== undefined && cssControlsWhitespace(body.slice(cssStart)))
    return text;
  const isDedenting =
    options.isDedentingSubMacro ??
    ((name: string) => DEFAULT_DEDENTING.has(name.toLowerCase()));
  const width = options.indent;
  const indent =
    width === 'tab'
      ? '\t'
      : ' '.repeat(
          typeof width === 'number' &&
            Number.isInteger(width) &&
            width >= 1 &&
            width <= MAX_INDENT_WIDTH
            ? width
            : 2,
        );
  const sentinels = newlineSentinels(body);
  const sentinel = sentinels.next().value;
  // Hide literal lines before any token joining, HTML segmentation or prose
  // formatting. Restore whole lines, including their original indentation.
  // Region newline decoding must not consume literal-line placeholders.
  const literalSentinel = sentinels.next().value;
  if (sentinel === undefined || literalSentinel === undefined) return;
  const literalLines = new Map<string, string>();
  const literalMarkers = new Set<string>();
  const protectLine = (line: string) => {
    const marker = `${literalSentinel}L${literalLines.size}${literalSentinel}`;
    literalLines.set(marker, line);
    literalMarkers.add(marker);
    return (line.match(/^[ \t]*/)?.[0] ?? '') + marker;
  };
  const literalMarkdown = markdownLines(
    body,
    isBlock,
    new Set(['codeFenced', 'codeText']),
    undefined,
    true,
  );
  const literalHtml = whitespaceSensitiveLines(body, isBlock);
  body = trimBlankLines(
    body
      .split('\n')
      .map((line, index) =>
        literalMarkdown.has(index) || literalHtml.has(index)
          ? protectLine(line)
          : line,
      )
      .join('\n'),
  );
  const lines: string[] = [];
  /** Indices in lines whose trailing two spaces are a hard line break. */
  const hardBreakLines = new Set<number>();
  const preservedLines = new Set<number>();

  // Segment into regions. Multiline tokens are joined onto
  // one line first, so their inner lines are never taken for markup.
  const protectedBody = protectMultilineTokens(body, sentinel);
  const regions = segmentRegions(protectedBody);
  const regionLines = new Set<number>();
  let lineNumber = 0;
  for (const region of regions) {
    if (region.type !== 'spindle') {
      for (let i = 0; i < region.lines.length; i++)
        regionLines.add(lineNumber + i);
    }
    lineNumber += region.lines.length;
  }
  // A region within a Markdown list shares its indentation with the item
  // and subsequent markers. Keep those lists together as authored.
  const mixedListLines =
    regionLines.size &&
    /(?:^|[\n>])[ \t]*(?:[-+*]|\d{1,9}[.)])(?=[ \t\n]|$)/.test(protectedBody)
      ? markdownLines(protectedBody, isBlock, LIST_CONTAINERS, regionLines)
      : new Set<number>();
  // Compute macro indentation over the passage. A separate formatting
  // region occupies its opening line in the surrounding macro body, while
  // its own formatter controls the indentation of the remaining lines.
  const markupLines = protectedBody
    .split('\n')
    .map((line, i) =>
      !regionLines.has(i) &&
      mixedListLines.has(i) &&
      line.trim() &&
      !literalMarkers.has(line.trim())
        ? protectLine(line)
        : line,
    );
  const macrosOnLine = macroTokensByLine(markupLines);
  let regionStart = 0;
  for (const region of regions) {
    const end = regionStart + region.lines.length;
    if (region.type !== 'spindle') {
      for (let i = regionStart; i < end; i++) {
        // A macro can cross the HTML boundary, including a closer after the
        // last tag. Keep those tokens in the passage-wide indentation pass.
        if (region.type !== 'html') macrosOnLine[i] = [];
        if (i !== regionStart && !macrosOnLine[i]!.length) markupLines[i] = '';
      }
    }
    regionStart = end;
  }
  const indentedLines = indentMacros(
    markupLines,
    macrosOnLine,
    isBlock,
    isDedenting,
    indent,
    literalMarkers,
  );
  lineNumber = 0;
  let authoredBreaks: Set<number> | undefined;
  let originalLineAt: ReturnType<typeof sourceLines> | undefined;
  let offset = 0;

  for (const [index, region] of regions.entries()) {
    const startLine = lineNumber;
    lineNumber += region.lines.length;
    for (const line of region.lines) offset += line.length + 1;
    if (region.type !== 'spindle') {
      // Their text is verbatim, JS or HTML (protected by placeholders): undo the joining
      region.lines = region.lines.map((l) => replaceAll(l, sentinel, '\n'));
      if (region.lines.some((_, i) => mixedListLines.has(startLine + i))) {
        for (const line of region.lines) {
          preservedLines.add(lines.length);
          lines.push(line);
        }
        continue;
      }
    }

    if (region.type === 'script') {
      // Same-line <script>…</script> — leave as written
      if (region.lines.length === 1) {
        for (const line of region.lines) lines.push(line);
        continue;
      }
      // Inline <script> — format JS content between tags
      const innerCode = region.lines.slice(1, -1).join('\n');
      const formatted = await formatJS(
        innerCode.trim(),
        prettier,
        prettierOptions,
      );
      // Without Prettier, where it fails, or where it changed a Spindle
      // token (`{$a}` is an object literal to it), the region stays as written
      if (formatted === undefined || !sameSpindleTokens(innerCode, formatted)) {
        for (const line of region.lines) lines.push(line);
        continue;
      }
      lines.push(region.lines[0]!);
      if (formatted.trim()) {
        // A literal's line breaks are its value: indent only the lines of code
        for (const fLine of joinJsLiterals(formatted.trim(), sentinel).split(
          '\n',
        )) {
          lines.push('  ' + fLine);
        }
      }
      lines.push(region.lines[region.lines.length - 1]!);
      continue;
    }

    if (region.type === 'svg') {
      // SVG block — leave untouched (Prettier would break rendering)
      for (const line of region.lines) lines.push(line);
      continue;
    }

    if (region.type === 'html') {
      const htmlText = region.lines.join('\n');
      const closingLine = lineNumber - 1;
      // Prettier can move an inline macro closer to its own line, where
      // Spindle would indent it differently on the next formatting pass.
      const closesAfterTag = macrosOnLine[closingLine]!.some(
        (macro) =>
          macro.isClose &&
          markupLines[closingLine]!.slice(0, macro.start)
            .trimEnd()
            .endsWith('>'),
      );
      // Whitespace that renders as written: the runtime keeps a line break
      // Prettier puts after `<pre>` (a browser's parser drops it), and
      // Prettier cannot see a `white-space` style. Leave such HTML as written.
      if (
        closesAfterTag ||
        WHITESPACE_AS_WRITTEN.test(htmlText) ||
        region.lines.some((line) => literalLines.has(line.trim())) ||
        hasMarkdownBoundaries(htmlText, isBlock)
      ) {
        for (let i = 0; i < region.lines.length; i++)
          preservedLines.add(lines.length + i);
        for (const line of region.lines) lines.push(line);
        continue;
      }
      // HTML block — placeholder substitution + Prettier
      const { text: svgPlaceholdered, tokens: svgTokens } =
        replaceSvgBlocks(htmlText);
      // A later whole-line Spindle token may hide an SVG marker. Check
      // before that pass so a literal marker cannot stand in for it.
      if (!placeholdersIntact(svgPlaceholdered, svgTokens, SVG_PLACEHOLDERS)) {
        for (const line of region.lines) lines.push(line);
        continue;
      }
      const { text: placeholdered, tokens } =
        replaceSpindleTokens(svgPlaceholdered);
      const formatted = await formatHTMLPrettier(
        placeholdered,
        prettier,
        prettierOptions,
      );
      // Without Prettier, where it fails, or where it lost or moved a
      // placeholder (it formats a `<style>` body as CSS, where `<!--SP:0-->`
      // is no comment), the region stays as written
      if (
        formatted === undefined ||
        !placeholdersIntact(formatted, tokens, SPINDLE_PLACEHOLDERS) ||
        !placeholdersIntact(formatted, svgTokens, SVG_PLACEHOLDERS)
      ) {
        for (const line of region.lines) lines.push(line);
        continue;
      }
      // A token's line breaks are its payload: keep them out of the line steps below
      const prefix = indentedLines[startLine]!.match(/^[ \t]*/)?.[0] ?? '';
      const restored = restoreHtmlTokens(
        formatted
          .trim()
          .split('\n')
          .map((line) => (line ? prefix + line : line))
          .join('\n'),
        tokens.map((t) => replaceAll(t, '\n', sentinel)),
        svgTokens,
      );
      for (const line of restored.split('\n')) lines.push(line);
      continue;
    }

    // Spindle/markdown region — apply macro indentation
    // The next line may be in a separate formatting region while still
    // belonging to the same Markdown paragraph.
    let indented = indentedLines.slice(startLine, lineNumber);
    if (regions[index + 1] && indented[indented.length - 1]?.endsWith('  ')) {
      authoredBreaks ??= markdownLines(
        text,
        isBlock,
        new Set(['hardBreakTrailing']),
      );
      originalLineAt ??= sourceLines(replaceAll(protectedBody, sentinel, '\n'));
      if (!authoredBreaks.has(originalLineAt(offset - 1)))
        indented[indented.length - 1] = trimLineEnd(
          indented[indented.length - 1]!,
        );
    }
    if (options.maxLineLength) {
      indented = wrapLines(
        indented,
        options.maxLineLength,
        literalLines,
        isBlock,
      );
    }
    for (const line of indented) {
      if (line.endsWith('  ')) hardBreakLines.add(lines.length);
      lines.push(line);
    }
  }
  // Strip trailing whitespace (except Markdown hard breaks, already
  // normalized by indentMacros) and ensure single trailing newline
  let output = lines
    .map((line, i) =>
      hardBreakLines.has(i) || preservedLines.has(i) ? line : trimLineEnd(line),
    )
    .join('\n');
  let end = output.length;
  while (end > 0 && output[end - 1] === '\n') end--;
  output = output.slice(0, end) + '\n';

  return replaceAll(
    output
      .split('\n')
      .map((line) => literalLines.get(line.trim()) ?? line)
      .join('\n'),
    sentinel,
    '\n',
  );
}

function cssControlsWhitespace(css: string): boolean {
  let preservesWhitespace = false;
  safeParse(css).walkDecls((declaration) => {
    preservesWhitespace = /^white-space(?:-collapse)?$/i.test(
      cssUnescape(declaration.prop),
    );
    return preservesWhitespace ? false : undefined;
  });
  return preservesWhitespace;
}

function styleMayControlWhitespace(value: string): boolean {
  if (value.includes('{')) {
    const { tokens } = tokenizeMarkupTolerant(value, { text: true });
    if (tokens.some((token) => token.type !== 'text')) return true;
  }
  return cssControlsWhitespace(decodeAttributeText(value));
}

/** HTML and foreign elements whose text can inherit significant whitespace. */
const whitespaceSensitiveTags = ['pre', 'textarea', 'xmp', 'svg', 'math'];
const WHITESPACE_AS_WRITTEN = new RegExp(
  String.raw`<(?:${whitespaceSensitiveTags.join('|')})(?=[\s/>])|white-space(?:-collapse)?\s*:`,
  'i',
);

/** Data scripts have opaque bodies, even inside a larger HTML region. */
function isDataScript(token: HtmlToken): boolean {
  if (token.tag.toLowerCase() !== 'script') return false;
  const type = Object.entries(token.attributes)
    .find(([name]) => name.toLowerCase() === 'type')?.[1]
    .trim();
  return type !== undefined && !isJavaScriptType(type);
}

/** The line-based JS formatter needs the full body on its own lines. */
function scriptSharesDelimiterLine(
  source: string,
  open: HtmlToken,
  close?: PairedNode['token'],
): boolean {
  if (!close) return true;
  const body = source.slice(open.end, close.start);
  return (
    source.slice(open.start, open.end).includes('\n') ||
    source.slice(close.start, close.end).includes('\n') ||
    !/^[ \t]*\n/.test(body) ||
    !/\n[ \t]*$/.test(body)
  );
}

/** HTML whitespace formatting must not collapse the Markdown in its bodies. */
const HTML_MARKDOWN_BOUNDARIES = new Set([
  'hardBreakTrailing',
  'hardBreakEscape',
  'atxHeading',
  'setextHeading',
  'listOrdered',
  'listUnordered',
  'blockQuote',
  'thematicBreak',
  'definition',
  'table',
  'codeFenced',
  'codeText',
]);

function hasMarkdownBoundaries(
  source: string,
  isBlock: (name: string) => boolean,
): boolean {
  const { tokens } = analyzeMarkup(source, { hooks: { isBlock } });
  let possibleBoundary = false;
  for (const token of tokens) {
    if (token.type !== 'text') continue;
    if (/\n[ \t]*\n/.test(token.value)) return true;
    // Non-text nodes become inline spans in Markdown. Without punctuation
    // for a block construct or a hard break, their surrounding text cannot
    // create a boundary. Avoid parsing thousands of placeholder-only bodies.
    if (/[\\#*+\d=>[`~|-]|[ \t]\n/.test(token.value)) possibleBoundary = true;
  }
  return (
    possibleBoundary &&
    markdownLines(source, isBlock, HTML_MARKDOWN_BOUNDARIES).size > 0
  );
}

/** Preserve whole literal elements, including openers beside nested tags. */
function whitespaceSensitiveLines(
  source: string,
  isBlock: (name: string) => boolean,
): Set<number> {
  const lines = new Set<number>();
  if (
    !WHITESPACE_AS_WRITTEN.test(source) &&
    !/<script[\s>]|\sstyle\s*=/i.test(source)
  )
    return lines;
  const lineAt = sourceLines(source);
  const { nodes } = analyzeMarkup(source, { hooks: { isBlock } });
  function visit(nodes: PairedNode[]): void {
    for (const node of nodes) {
      const { token, body } = node;
      if (
        token.type === 'html' &&
        ((token.tag.toLowerCase() === 'script' &&
          (isDataScript(token) ||
            scriptSharesDelimiterLine(source, token, body?.close))) ||
          whitespaceSensitiveTags.includes(token.tag.toLowerCase()) ||
          Object.entries(token.attributes).some(
            ([name, value]) =>
              name.toLowerCase() === 'style' &&
              styleMayControlWhitespace(value),
          ))
      ) {
        const first = lineAt(node.start);
        const last = lineAt(node.end - 1);
        for (let line = first; line <= last; line++) lines.add(line);
      } else if (body) {
        visit(body.children);
        for (const branch of body.branches) visit(branch.children);
      }
    }
  }
  visit(nodes);
  return lines;
}

/** A Markdown list item line (`- a`, `* a`, `+ a`, `1. a`, `1) a`). */
const LIST_ITEM_REGEX = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/;
const LIST_ITEM_PREFIX = new Set(['listItemPrefix']);
const LIST_CONTAINERS = new Set(['listOrdered', 'listUnordered']);
const QUOTE_PREFIX = /^(?:>[ \t]*)+/;

/** A fenced code block delimiter. */
const CODE_FENCE_REGEX = /^(?:`{3,}|~{3,})/;

/** A block macro body, whose children render as a separate Markdown document. */
interface MacroBody {
  /** Index of the line that opened this body; -1 for the region root. */
  openLine: number;
  /** Smallest original indentation column among the body's lines. */
  minCol: number;
  /** True if leading indentation may be Markdown syntax (lists, code fences). */
  keepRelative: boolean;
  /** Literal lines retain the indentation of their owning Markdown document. */
  keepOriginal?: boolean;
}

/**
 * Re-indent macro bodies by nesting depth.
 *
 * Each body is re-based so its least-indented line sits one indent inside the
 * line that opened it. When the body contains Markdown whose meaning depends
 * on indentation (list items and their continuations, fenced code), every
 * line keeps its indentation relative to that base (top-level lines keep
 * their original indentation); otherwise all lines snap to the base, since
 * leading whitespace in Spindle's Markdown (indented code blocks are
 * disabled) is insignificant. Closing tags and dedenting sub-macros align
 * with their opening tag.
 *
 * Trailing whitespace is stripped, except that two or more trailing spaces
 * before a non-blank line (a Markdown hard line break) become exactly two.
 */
function indentMacros(
  lines: string[],
  macrosOnLine: MacroToken[][],
  isBlock: (name: string) => boolean,
  isDedenting: (name: string) => boolean,
  indent: string,
  literalMarkers: ReadonlySet<string>,
): string[] {
  // Pass 1: assign each line to the body (Markdown document) it belongs to.
  const bodies: MacroBody[] = [
    { openLine: -1, minCol: Infinity, keepRelative: false },
  ];
  const stack: number[] = [0];
  /** Per line: owning body, or the body it closes (`closes`), and its column. */
  const info: ({
    body: number;
    closes?: number;
    col: number;
    text: string;
  } | null)[] = [];

  const openBody = (line: number) => {
    bodies.push({ openLine: line, minCol: Infinity, keepRelative: false });
    stack.push(bodies.length - 1);
  };
  const currentBody = () => stack[stack.length - 1]!;
  const closeBody = (): number | undefined =>
    stack.length > 1 ? stack.pop() : undefined;
  const addLine = (col: number, text: string) => {
    const body = bodies[currentBody()]!;
    body.minCol = Math.min(body.minCol, col);
    if (
      LIST_ITEM_REGEX.test(text) ||
      QUOTE_PREFIX.test(text) ||
      CODE_FENCE_REGEX.test(text)
    )
      body.keepRelative = true;
    if (literalMarkers.has(text)) body.keepOriginal = true;
    info.push({ body: currentBody(), col, text });
  };

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    const lead = lineText.match(/^[ \t]*/)?.[0].length ?? 0;
    const trimmed = trimLineEnd(lineText, lead);

    if (trimmed === '') {
      info.push(null);
      continue;
    }
    const col = indentColumn(lineText);

    // The macro the line starts with, and the closers that follow it
    const macros = macrosOnLine[i]!;
    const [first, ...rest] = macros;
    const startsWithMacro = first !== undefined && first.start === lead;

    // Dedenting sub-macro: closes the previous branch, opens the next one
    if (startsWithMacro && !first.isClose && isDedenting(first.name)) {
      const closed = closeBody();
      if (closed === undefined) addLine(col, trimmed);
      else
        info.push({
          body: currentBody(),
          closes: closed,
          col,
          text: trimmed,
        });
      openBody(i);
      continue;
    }

    // Closing tag
    const closed = startsWithMacro && first.isClose ? closeBody() : undefined;
    if (closed === undefined) addLine(col, trimmed);
    else
      info.push({
        body: currentBody(),
        closes: closed,
        col,
        text: trimmed,
      });

    // Opening container tag
    if (startsWithMacro && !first.isClose && isBlock(first.name)) {
      openBody(i);
    }

    // Closing tags that appear later on the same line (not at the start,
    // which is already handled by the close-at-start check above).
    for (const macro of startsWithMacro ? rest : macros) {
      if (macro.isClose && macro.start > lead) closeBody();
    }
  }

  // Pass 2: compute output indentation.
  const prefixes: string[] = [];
  const result: string[] = [];
  let listItems: Set<number> | undefined;
  for (let i = 0; i < info.length; i++) {
    const line = info[i];
    if (!line) {
      prefixes.push('');
      result.push('');
      continue;
    }
    let prefix: string;
    if (line.closes !== undefined) {
      prefix = prefixes[bodies[line.closes]!.openLine]!;
    } else {
      // The region root keeps its original indentation when it matters
      const body = bodies[line.body]!;
      const isRoot = body.openLine === -1;
      const relative = body.keepRelative
        ? line.col - (isRoot ? 0 : body.minCol)
        : 0;
      prefix = body.keepOriginal
        ? ' '.repeat(line.col)
        : (isRoot ? '' : prefixes[body.openLine]! + indent) +
          ' '.repeat(relative);
    }
    prefixes.push(prefix);
    const hardBreak = lines[i]!.endsWith('  ') && info[i + 1] ? '  ' : '';
    let text = line.text;
    let quote = QUOTE_PREFIX.exec(text)?.[0] ?? '';
    const formattedCol = indentColumn(prefix);
    if (formattedCol % 4 !== line.col % 4 && quote.includes('\t')) {
      let column = line.col;
      const expanded = quote.replace(/>([ \t]*)/g, (_, padding: string) => {
        const start = column + 1;
        column = indentColumn(padding, start);
        return '>' + ' '.repeat(column - start);
      });
      text = expanded + text.slice(quote.length);
      quote = expanded;
    }
    const listItem = LIST_ITEM_REGEX.exec(text.slice(quote.length));
    if (listItem?.[2]?.includes('\t') && formattedCol % 4 !== line.col % 4) {
      // Tab stops after a list marker affect the indentation required of its
      // continuations. Keep the original padding width if the line moved.
      const marker = listItem[1]!;
      const originalStart = line.col + quote.length + marker.length;
      const formattedStart = formattedCol + quote.length + marker.length;
      const paddingWidth =
        indentColumn(listItem[2], originalStart) - originalStart;
      if (
        indentColumn(listItem[2], formattedStart) - formattedStart !==
          paddingWidth &&
        (listItems ??= markdownLines(
          lines.join('\n'),
          isBlock,
          LIST_ITEM_PREFIX,
        )).has(i)
      ) {
        text =
          quote +
          marker +
          ' '.repeat(paddingWidth) +
          text.slice(quote.length + listItem[0].length);
      }
    }
    result.push(prefix + text + hardBreak);
  }

  return result;
}

/**
 * The macro tags on each of `lines`, as Spindle tokenizes the lines together
 * (`start` is the offset in the line). A tag spans one line here: the
 * multiline ones were joined onto their line.
 */
function macroTokensByLine(lines: string[]): MacroToken[][] {
  const byLine: MacroToken[][] = lines.map(() => []);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  let line = 0;
  for (const token of tokenizeMarkupTolerant(lines.join('\n')).tokens) {
    if (token.type !== 'macro') continue;
    while (line + 1 < lines.length && starts[line + 1]! <= token.start) line++;
    const lineStart = starts[line]!;
    byLine[line]!.push({
      ...token,
      start: token.start - lineStart,
      end: token.end - lineStart,
    });
  }
  return byLine;
}

/** Column of the first non-whitespace character, expanding tabs to 4-column stops. */
function indentColumn(line: string, col = 0): number {
  for (const ch of line) {
    if (ch === ' ') col++;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

function trimLineEnd(line: string, start = 0): string {
  let end = line.length;
  while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t'))
    end--;
  return line.slice(start, end);
}

// ---------------------------------------------------------------------------
// Line wrapping
// ---------------------------------------------------------------------------

/** Constructs whose line breaks or continuation prefixes carry Markdown syntax. */
const NO_WRAP = new Set([
  'atxHeading',
  'setextHeading',
  'table',
  'listOrdered',
  'listUnordered',
  'blockQuote',
  'definition',
  'thematicBreak',
  'htmlFlow',
  'codeText',
  'codeFenced',
  'link',
  'image',
]);
const WRAP_BOUNDARIES = new Set([...NO_WRAP, 'hardBreakEscape']);

/**
 * Wrap lines that exceed maxLen at word boundaries.
 * Preserves leading indentation. Skips pure macro lines and choice/link
 * lines, where wrapping would break syntax.
 */
function wrapLines(
  lines: string[],
  maxLen: number,
  literalLines: ReadonlyMap<string, string>,
  isBlock: (name: string) => boolean,
): string[] {
  const result: string[] = [];
  const verbatim = verbatimLines(lines);
  const structured = markdownLines(lines.join('\n'), isBlock, NO_WRAP);

  for (const [index, line] of lines.entries()) {
    const indent = line.match(/^[ \t]*/)?.[0] ?? '';
    // Line breaks can change the meaning of code and raw HTML content.
    if (
      line.length - indent.length + indentColumn(indent) <= maxLen ||
      verbatim.has(index) ||
      structured.has(index) ||
      literalLines.has(line.trim())
    ) {
      result.push(line);
      continue;
    }

    const trimmed = trimLineEnd(line, indent.length);

    // Don't wrap empty lines, or lines that are purely structural (macros,
    // links, choices)
    if (
      trimmed === '' ||
      /^\{[\/#.]/.test(trimmed) || // closing/opening-only macro lines
      /^\[\[/.test(trimmed) || // links
      /^\{choice\b/.test(trimmed) || // choice macros
      /^\{choices\b/.test(trimmed)
    ) {
      result.push(line);
      continue;
    }

    const wrapped = wordWrap(trimmed, maxLen, indent);
    const wrappedText = wrapped.join('\n');
    // A wrap can turn inline punctuation into block syntax or make a literal
    // backslash escape the new line. Keep the source line in those cases.
    // Also keep single-line HTML out of the multiline Prettier path on reruns.
    if (
      wrapped.length > 1 &&
      (markdownLines(wrappedText, isBlock, WRAP_BOUNDARIES).size ||
        (/<[a-z]/i.test(trimmed) &&
          segmentRegions(wrappedText).some((region) => region.type === 'html')))
    ) {
      result.push(line);
      continue;
    }
    // Keep a Markdown hard break on the last wrapped line
    if (line.endsWith('  ')) wrapped[wrapped.length - 1] += '  ';
    for (const line of wrapped) result.push(line);
  }

  return result;
}

/** Keep line breaks out of code, stylesheet content and multiline tags. */
function verbatimLines(lines: string[]): Set<number> {
  const found = new Set<number>();
  const text = lines.join('\n');
  const lineAt = sourceLines(text);
  const { doBlocks, tags } = scanSpindleMarkup(text);
  for (const block of doBlocks) {
    const first = lineAt(block.bodyStart);
    const last = lineAt(block.bodyEnd);
    for (let i = first; i <= last; i++) found.add(i);
  }
  let styleStart: number | undefined;
  for (const tag of tags) {
    const first = lineAt(tag.start);
    const last = lineAt(tag.end - 1);
    if (tag.tag.toLowerCase() === 'style' && !tag.isSelfClose) {
      if (tag.isClose) {
        for (let i = styleStart ?? first; i <= last; i++) found.add(i);
        styleStart = undefined;
      } else {
        styleStart = first;
      }
    }
    if (first !== last) {
      // Continuation lines cannot be tokenized as HTML on their own.
      for (let i = first; i <= last; i++) found.add(i);
    }
  }
  if (styleStart !== undefined)
    for (let i = styleStart; i < lines.length; i++) found.add(i);
  return found;
}

/**
 * Wrap a single trimmed line at word boundaries, never inside a macro, an
 * interpolation or a link (as Spindle tokenizes the line).
 * Returns an array of lines with the given indent prefix applied.
 */
function wordWrap(text: string, maxLen: number, indent: string): string[] {
  const lines: string[] = [];
  /** Whether the character is inside a token whose text must stay as written. */
  const inToken = new Array<boolean>(text.length).fill(false);
  for (const token of tokenizeMarkupTolerant(text).tokens) {
    if (token.type === 'text') continue;
    inToken.fill(true, token.start, token.end);
  }
  const room = maxLen - indentColumn(indent);
  // With no room after the prefix, keep the line instead of searching before pos.
  if (room <= 0) return [indent + text];
  let pos = 0;

  while (pos < text.length) {
    if (text.length - pos <= room) {
      lines.push(indent + text.slice(pos));
      break;
    }

    // Find the last space at or before the limit that isn't inside a token
    let breakIdx = -1;
    for (let i = pos + 1; i < text.length && i - pos <= room; i++) {
      if (text[i] === ' ' && !inToken[i]) breakIdx = i;
    }

    // If no break point found before the limit, look for the next space after
    if (breakIdx === -1) {
      for (let i = pos + room + 1; i < text.length; i++) {
        if (text[i] === ' ' && !inToken[i]) {
          breakIdx = i;
          break;
        }
      }
    }

    // No break point at all — emit the whole thing
    if (breakIdx === -1) {
      lines.push(indent + text.slice(pos));
      break;
    }

    let separatorStart = breakIdx;
    while (
      separatorStart > pos &&
      text[separatorStart - 1] === ' ' &&
      !inToken[separatorStart - 1]
    )
      separatorStart--;
    lines.push(indent + text.slice(pos, separatorStart));
    pos = breakIdx + 1;
    while (text[pos] === ' ' && !inToken[pos]) pos++;
  }

  return lines;
}
