/**
 * Passage markup parser: the Peggy grammar (spindle.peggy) with Spindle's
 * hooks plugged in. It builds the AST directly and reports malformed markup
 * as a MarkupError carrying its line and column.
 */
import { parse as pegParse } from './spindle.peggy';
import {
  buildAst,
  isBlockMacro,
  isRawMacro,
  isStandaloneMacro,
  type ASTNode,
} from './ast';
import {
  pairMarkup,
  type PairedNode,
  type PairingError,
  type PairingErrorCode,
} from './pair';
import type { Selectors, Token } from './tokens';
import { isCodeAttribute } from './code-attributes';
import { defaultCodeEnd, indexCodeEnds, type CodeEnd } from './code-end';
import { lineColumn, sourcePositions } from './line-column';
import { upperBound } from '../utils/sorted';
import { parsedCodeEnd } from '../js-lexer';

export { lineColumn };

/** What the grammar leaves to code. */
export interface MarkupHooks extends CodeEnd {
  /** Whether a macro takes a body closed by `{/name}`. */
  isBlock(name: string): boolean;
  branchParents?(name: string): readonly string[];
  isStandalone?(name: string): boolean;
  /** Whether a macro's body is JavaScript, kept verbatim (`{do}`). */
  isRaw(name: string): boolean;
  /** Whether an attribute's value is code (`onclick`), not markup. */
  isCodeAttribute(name: string): boolean;
}

const defaultHooks: MarkupHooks = {
  ...defaultCodeEnd,
  isBlock: isBlockMacro,
  isStandalone: isStandaloneMacro,
  isRaw: isRawMacro,
  isCodeAttribute,
};

/** The kinds of malformed markup (see MarkupError.code). */
export type MarkupErrorCode =
  | PairingErrorCode
  | 'syntax'
  | 'unclosed-link'
  | 'unclosed-expression'
  | 'unclosed-macro'
  | 'invalid-closer'
  | 'closer-with-selectors'
  | 'closer-with-arguments'
  | 'unclosed-tag'
  | 'unexpected-character'
  | 'unclosed-attribute';

/** Malformed markup, with where it starts (1-based line and column). */
export class MarkupError extends Error {
  constructor(
    /** What is wrong, without the position. */
    readonly reason: string,
    /** Where it is, from the start of the markup (0-based). */
    readonly offset: number,
    readonly line: number,
    readonly column: number,
    /** The kind of error, which stays the same where the wording changes. */
    readonly code: MarkupErrorCode = 'syntax',
    /** Where the offending text ends (0-based, exclusive). */
    readonly end: number = offset,
    /**
     * The names involved, by `code`: `name` for an unclosed, mismatched or
     * stray tag (and `closer`, `parent`, `inside` where there are several).
     */
    readonly data: Readonly<Record<string, string>> = {},
  ) {
    super(`${reason} (line ${line}, column ${column})`);
    this.name = 'MarkupError';
  }
}

export interface ParseMarkupOptions {
  /**
   * Text mode, for markup that becomes a string (HTML attribute values,
   * macro labels): only `{…}` markup and brace escapes are recognized, while
   * `[[` and `<` are text. With no markdown to pair up the backslashes of a
   * run before a brace, they are paired up here: `\\{` is one backslash
   * before a live brace, `\\\{` one before a literal one.
   */
  text?: boolean;
  /** Replace some hooks, e.g. which macros take a body. */
  hooks?: Partial<MarkupHooks>;
}

function run(
  source: string,
  startRule: 'Tokens' | 'SelectorsPrefix',
  options: ParseMarkupOptions,
  completion = false,
  findDelimiter = indexDelimiters(source),
): unknown {
  const hooks = { ...defaultHooks, ...options.hooks };
  if (!options.hooks?.closeBrace) {
    const codeEnd = indexCodeEnds(source);
    hooks.closeBrace = (_input, codeStart, lenientStart) =>
      codeEnd(lenientStart, codeStart);
  }
  try {
    return pegParse(source, {
      startRule,
      text: options.text === true,
      hooks,
      completion,
      findDelimiter,
      isLocalExpression: (start: number) =>
        parsedCodeEnd(source, start, 'expression') >= 0,
    });
  } catch (err) {
    const { location, code } = err as {
      location?: { start: { offset: number }; end: { offset: number } };
      code?: MarkupErrorCode;
    };
    if (err instanceof Error && err.name === 'SyntaxError' && location) {
      const { offset } = location.start;
      const { line, column } = lineColumn(source, offset);
      throw new MarkupError(
        err.message,
        offset,
        line,
        column,
        code,
        location.end.offset,
      );
    }
    throw err;
  }
}

/** Literal delimiter searches shared by suffix and prefix recovery attempts. */
function indexDelimiters(source: string) {
  const positions = new Map<string, number[]>();
  return (delimiter: string, from: number, end = source.length): number => {
    let offsets = positions.get(delimiter);
    if (!offsets) {
      offsets = [];
      for (
        let at = source.indexOf(delimiter);
        at >= 0;
        at = source.indexOf(delimiter, at + 1)
      ) {
        offsets.push(at);
      }
      positions.set(delimiter, offsets);
    }
    const at = offsets[upperBound(offsets, from - 1)];
    return at !== undefined && at + delimiter.length <= end ? at : -1;
  };
}

/** What tolerant parsing makes of markup (see analyzeMarkup). */
export interface MarkupAnalysis {
  tokens: Token[];
  /** The tokens paired into elements (see pair.ts). */
  nodes: PairedNode[];
  /**
   * Every problem, in the order a parser reading from left to right notices
   * them: the first is the one parseMarkup throws.
   */
  errors: MarkupError[];
}

/**
 * Read markup that may be malformed: its tokens, their pairing and every
 * error (malformed tags, and closers and branches that pair with nothing),
 * with offsets in `source`. Markup inside a malformed tag is not read as such,
 * so it has no errors of its own.
 */
export function analyzeMarkup(
  source: string,
  options: ParseMarkupOptions = {},
): MarkupAnalysis {
  const { tokens, errors, damage } = scanMarkupTolerant(source, options);
  const hooks = { ...defaultHooks, ...options.hooks };
  const paired = pairMarkup(tokens, {
    isBlock: hooks.isBlock,
    isRaw: hooks.isRaw,
    branchParents: hooks.branchParents,
    isStandalone: hooks.isStandalone,
    source,
  });
  if (errors.length === 0 && paired.errors.length === 0) {
    return { tokens, nodes: paired.nodes, errors };
  }
  // A malformed tag is noticed where it starts, an unpaired tag where its
  // problem shows (see PairingError.noticedAt). Within a malformed tag the
  // markup is no markup: what the recovery pairs there is dropped.
  // Damage starts increase during recovery, but intervals can overlap. A
  // prefix maximum keeps even nested damage searchable in logarithmic time.
  const damageEnds: number[] = [];
  for (const e of errors) {
    damageEnds.push(
      Math.max(damageEnds[damageEnds.length - 1] ?? -1, e.offset),
    );
  }
  const inDamage = (start: number) => {
    const index = upperBound(damage, start) - 1;
    return index >= 0 && start <= damageEnds[index]!;
  };
  const noticed: [number, MarkupError][] = errors.map((e, i) => [
    damage[i]! + 0.5,
    e,
  ]);
  const position = paired.errors.length ? sourcePositions(source) : undefined;
  for (const error of paired.errors) {
    if (!inDamage(error.start)) {
      noticed.push([error.noticedAt, pairingError(position!, error)]);
    }
  }
  // Array.prototype.sort is stable: equal ones stay in the order found
  noticed.sort((a, b) => a[0] - b[0]);
  return { tokens, nodes: paired.nodes, errors: noticed.map(([, e]) => e) };
}

/**
 * Parse markup into its AST: macros with their bodies and branches, HTML
 * elements with their children. Throws a MarkupError for malformed markup:
 * the first problem a parser reading from left to right meets.
 */
export function parseMarkup(
  source: string,
  options: ParseMarkupOptions = {},
): ASTNode[] {
  const { nodes, errors } = analyzeMarkup(source, options);
  if (errors.length > 0) throw errors[0];
  return buildAst(nodes);
}

/** A pairing problem as the MarkupError it is for `source`. */
function pairingError(
  position: ReturnType<typeof sourcePositions>,
  error: PairingError,
): MarkupError {
  const { line, column } = position(error.start);
  return new MarkupError(
    error.message,
    error.start,
    line,
    column,
    error.code,
    error.end,
    error.data,
  );
}

/**
 * The flat tokens of markup, without nesting, so unclosed or mismatched
 * macros and elements are no error here. Throws a MarkupError for a
 * malformed tag, such as an unclosed `{`, `[[` or attribute value.
 */
export function tokenizeMarkup(
  source: string,
  options: ParseMarkupOptions = {},
): Token[] {
  return run(source, 'Tokens', options) as Token[];
}

/**
 * The `.class#id` selectors that start `source` at `at`, with the index just
 * past them and the one space that may follow (`end`; `at` if there are
 * none). A selector name may hold `{$name}` interpolations, as in markup.
 */
export function parseSelectors(
  source: string,
  at = 0,
): Selectors & { end: number } {
  const found = run(source.slice(at), 'SelectorsPrefix', {}) as Selectors & {
    end: number;
  };
  return { ...found, end: at + found.end };
}

/** The tokens of markup that may be malformed, and its errors. */
export interface TolerantTokens {
  tokens: Token[];
  /** One for each malformed tag, in source order, with offsets in the source. */
  errors: MarkupError[];
}

/**
 * `tokenizeMarkup` for half-typed markup: the tokens it can read, and every
 * error, instead of throwing at the first. At a malformed tag, the tokens
 * before it are kept, its first character is read as text and tokenizing
 * resumes after it, so what follows is read as if the tag had not been
 * started. Tokens and errors have offsets in `source`; for well-formed
 * markup the tokens are those of `tokenizeMarkup` and there are no errors.
 */
export function tokenizeMarkupTolerant(
  source: string,
  options: ParseMarkupOptions = {},
): TolerantTokens {
  const { tokens, errors } = scanMarkupTolerant(source, options);
  return { tokens, errors };
}

/**
 * The tokens of tolerant tokenizing, the errors, and where the damage of
 * each error starts (`damage[i]` for `errors[i]`): the tag that is
 * malformed, which an error inside it (an attribute value) is after.
 */
export function scanMarkupTolerant(
  source: string,
  options: ParseMarkupOptions = {},
  completion = false,
): TolerantTokens & { damage: number[] } {
  const tokens: Token[] = [];
  const errors: MarkupError[] = [];
  const damage: number[] = [];
  let position: ReturnType<typeof sourcePositions> | undefined;
  // Share the index across recovery attempts, whose inputs are suffixes or
  // truncated prefixes. Re-indexing each attempt would itself be quadratic.
  const codeEnd = indexCodeEnds(source);
  const findDelimiter = indexDelimiters(source);
  const customCloseBrace = options.hooks?.closeBrace;
  const lastBrace = source.lastIndexOf('}');
  /** `text` shifted by `base`, tokenized: the tokens or the error. */
  const attempt = (text: string, base: number): Token[] | MarkupError => {
    const hooks: Partial<MarkupHooks> = {
      ...options.hooks,
      closeBrace: (input, codeStart, lenientStart) => {
        if (base + Math.min(codeStart, lenientStart) > lastBrace) return -1;
        if (customCloseBrace)
          return customCloseBrace(input, codeStart, lenientStart);
        const end = codeEnd(
          base + lenientStart,
          base + codeStart,
          base + text.length,
        );
        return end < 0 ? -1 : end - base;
      },
    };
    try {
      return (
        run(
          text,
          'Tokens',
          { ...options, hooks },
          completion,
          (delimiter, from) => {
            const at = findDelimiter(
              delimiter,
              base + from,
              base + text.length,
            );
            return at < 0 ? -1 : at - base;
          },
        ) as Token[]
      ).map((token) => shiftOffsets(token, base));
    } catch (error) {
      if (!(error instanceof MarkupError)) throw error;
      return error;
    }
  };
  let base = 0;
  while (base <= source.length) {
    const rest = source.slice(base);
    const result = attempt(rest, base);
    if (Array.isArray(result)) {
      for (const token of result) tokens.push(token);
      break;
    }
    const at = base + result.offset;
    position ??= sourcePositions(source);
    const { line, column } = position(at);
    errors.push(
      new MarkupError(
        result.reason,
        at,
        line,
        column,
        result.code,
        base + result.end,
      ),
    );
    // The longest prefix that tokenizes: the error may be inside a tag
    // (an attribute value) of which the prefix is itself malformed
    let cut = result.offset;
    let prefix = attempt(rest.slice(0, cut), base);
    while (!Array.isArray(prefix)) {
      cut = prefix.offset;
      prefix = attempt(rest.slice(0, cut), base);
    }
    for (const token of prefix) tokens.push(token);
    damage.push(base + cut);
    // The character that started the damage is text
    if (cut < rest.length) {
      const start = base + cut;
      tokens.push({
        type: 'text',
        value: rest[cut]!,
        start,
        end: start + 1,
      });
    }
    base += cut + 1;
  }
  return { tokens, errors, damage };
}

/** Runtime grammar with unfinished EOF tokens, for cursor contexts only. */
export function completionTokens(
  source: string,
  options: ParseMarkupOptions = {},
): Token[] {
  return scanMarkupTolerant(source, options, true).tokens;
}

/** The offset fields of a token (and of an attribute): `start`, `nameEnd`… */
const OFFSET_FIELD = /^(start|end|[A-Za-z]*(Start|End))$/;

/** `token` (or an attribute of it) with each of its offsets turned by `map`. */
export function mapOffsets<T extends object>(
  token: T,
  map: (offset: number) => number,
): T {
  const moved: Record<string, unknown> = {
    ...(token as Record<string, unknown>),
  };
  for (const [key, value] of Object.entries(moved)) {
    if (typeof value === 'number' && OFFSET_FIELD.test(key)) {
      moved[key] = map(value);
    } else if (key === 'attributeSpans') {
      moved[key] = (value as object[]).map((span) => mapOffsets(span, map));
    }
  }
  return moved as T;
}

/** `token` (or an attribute of it) with its offsets moved `by` on. */
export function shiftOffsets<T extends object>(token: T, by: number): T {
  return by === 0 ? token : mapOffsets(token, (offset) => offset + by);
}
