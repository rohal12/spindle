/**
 * The code and the markup-holding text in a passage's tokens, for the
 * story-start check (markup/validate.ts): every piece of code a passage
 * runs is parsed when the story starts, and each syntax error is reported
 * with its line and column in the passage.
 *
 * Code is found where passages run it:
 * - `{$…}` expressions, and `{do}` bodies (statements);
 * - the conditions of `{if}`, `{elseif}` and `{case}`;
 * - macro arguments whose declared parameter type is `expression`,
 *   `statements` or `passage`, built-in and custom macros alike, and the
 *   `string` and `text` arguments that hold code (ParameterDef.holds: the
 *   condition and `run` action of `{watch}`);
 * - the `{$…}` references in attributes holding code (`onclick`).
 *
 * Text that may hold markup is found in the `string` and `text` arguments
 * that hold markup (labels such as `{button}`'s) and HTML attribute values;
 * the check reads its markup in turn.
 *
 * Passage names written out are found in links (`[[Go->Hall]]`), in
 * `passage` arguments that are one quoted string (`{goto "Hall"}`), in the
 * `string` and `text` arguments that hold a passage name (the `goto` and
 * `dialog` actions of `{watch}`) and in the body of `{dialog}`; the check
 * looks each one up.
 *
 * The arguments of macros that declare no parameters may be anything:
 * they are not checked.
 */
import type { HtmlToken, LinkToken, MacroToken, Token } from './markup/tokens';
import {
  pairMarkup,
  BRANCH_PARENT,
  type PairMarkupOptions,
} from './markup/pair';
import { isCodeAttribute, splitSigilTemplate } from './markup/code-attributes';
import { analyzeMarkup, MarkupError, mapOffsets } from './markup/parse';
import {
  CodeSyntaxError,
  parseCode,
  stringLiteralValue,
  type JsGoal,
} from './js-lexer';
import type { ParsedCode } from './js-lexer';
import {
  branchParentLookup,
  branchParents,
  type ParameterDef,
  type StringHolds,
} from './registry';
import {
  MacroArgumentError,
  parseMacroArgs,
  passageTarget,
  type ArgSpans,
  type PassageTarget,
} from './components/macros/macro-args';
import { subMacroParameters } from './components/macros/option-utils';
import {
  readPassageBody,
  readWholeQuoted,
  splitArgSpans,
} from './components/macros/arg-utils';
import { effectiveNamedDefinitions, NameMap } from './utils/macro-names';
import { hasOwn } from './utils/namespace';
import { isBuiltinBlockMacro, isRawMacro } from './markup/ast';
import { sourcePositions } from './markup/line-column';
import { MarkupExpansionBudget } from './markup/expansion-budget';
import { widgetInvocation } from './widgets/widget-invocation';

/** While a pass runs: the code it parsed so far, by goal and source. */
let parses: Map<string, ParsedCode | CodeSyntaxError> | null = null;

/**
 * Run `fn` with a cache of parsed code, so that a pass parses each piece of
 * code once however often it meets it.
 */
export function withParseCache<T>(fn: () => T): T {
  const outer = parses;
  parses = new Map();
  try {
    return fn();
  } finally {
    parses = outer;
  }
}

/** `parseCode`, with the error it throws for code that is not well-formed. */
export function parseOrError(
  code: string,
  goal: JsGoal,
): ParsedCode | CodeSyntaxError {
  const key = goal[0] + code;
  let result = parses?.get(key);
  if (result) return result;
  try {
    result = parseCode(code, goal);
  } catch (error) {
    if (!(error instanceof CodeSyntaxError)) throw error;
    result = error;
  }
  parses?.set(key, result);
  return result;
}

/**
 * What every piece says of where it is: it is at `offset` in the markup (all
 * offsets are UTF-16 code units into the source given). A piece in the markup
 * of a text (a label, an attribute value) is `nested`, with `where` the
 * description of that text, as in TextPiece.
 */
export interface PieceBase {
  offset: number;
  nested?: true;
  where?: string;
  /**
   * For the code or text of a quoted string with escapes (a `\"`), whose
   * characters are not where `offset` plus their index says: the offset of
   * each character in the source, and of the end of the text, so that
   * `sourceOffsets[i]` is where character `i` of `code`, `text` or a passage
   * `name` is. The final entry maps the end boundary. Absent
   * when `offset + i` is (see {@link pieceOffset}).
   */
  sourceOffsets?: readonly number[];
}

/** Where boundary `index` of a piece's code, text or name is in the source. */
export function pieceOffset(piece: PieceBase, index: number): number {
  return piece.sourceOffsets?.[index] ?? piece.offset + index;
}

/** How much of a piece's own text or code there is (not its source extent). */
function extentOf(piece: Piece): number {
  return piece.kind === 'code'
    ? piece.code.length
    : piece.kind === 'text'
      ? piece.text.length
      : piece.kind === 'passage'
        ? piece.name.length
        : piece.length;
}

/** A piece found in a markup that is written out, for an error to point at. */
interface LabeledPiece extends PieceBase {
  /** The markup it is in, for the error: `{print $a +}`, `[[Go->Hall]]`. */
  label: string;
}

/** A piece of code in markup, at `offset` in it. */
export interface CodePiece extends LabeledPiece {
  kind: 'code';
  code: string;
  goal: JsGoal;
  /**
   * Whether it names a passage: a `passage` argument that is an
   * expression (one that is a string literal is a PassagePiece).
   */
  passage?: boolean;
  /** Whether it is the code in a quoted string, as in `{watch}`. */
  inString?: boolean;
  /** The macro it is the argument of, for a `passage` argument. */
  macro?: string;
}

/** A piece that takes `length` of the markup, as written, for macro `macro`. */
interface MacroPiece extends LabeledPiece {
  length: number;
  macro: string;
}

/**
 * A passage name written out in markup, at `offset` in it: `length` of the
 * markup is the name as written (quotes included), and `macro` the macro it
 * is the argument of; `link` for `[[…]]` links.
 */
export interface PassagePiece extends MacroPiece {
  kind: 'passage';
  name: string;
  /**
   * Decoded name boundaries in the original source, including the end before
   * closing quotes. Quotes/escapes do not change the whole-argument offset
   * and length. Both UTF-16 units of a code-point escape map to its start.
   */
  sourceOffsets?: readonly number[];
  /** A known navigation target, rather than included/dialog content. */
  navigation?: true;
}

/**
 * Macro arguments that don't have their parameters' forms: `length` of the
 * markup is the arguments, of `macro`.
 */
export interface ArgumentErrorPiece extends MacroPiece {
  kind: 'argument-error';
  message: string;
}

/** Text in markup that may hold markup of its own, at `offset` in it. */
export interface TextPiece extends PieceBase {
  kind: 'text';
  text: string;
  /** Where it is, for the error: `In the label of {button}: `. */
  where: string;
  /**
   * The tokens of the markup in it, with offsets in the source given (none
   * for a text with no `{`, which has no markup in it).
   */
  tokens: Token[];
  /**
   * Its malformed markup, in the order a parser reading from left to right
   * meets it, with offsets in the source given.
   */
  errors: MarkupError[];
}

/** Macros whose whole argument text is one expression: branch conditions. */
const CONDITION_MACROS = new Set(['if', 'elseif', 'case']);

/** Block macros whose body is the name of a passage. */
const PASSAGE_BODIES = new Set(['dialog']);

/** What a passage runs and names, and where (see passagePieces). */
export type Piece = CodePiece | TextPiece | PassagePiece | ArgumentErrorPiece;

/**
 * A parameter of a widget, by position: what its argument holds when it
 * declares it (`@target:passage`).
 */
export interface WidgetParameter {
  name: string;
  holds?: StringHolds;
}

/**
 * The parameters of a widget given its `@` parameters and what they declare
 * to hold, or none when it declares nothing (a call is then not read by
 * parameter).
 */
export function widgetParameters(
  params: readonly string[],
  holds: Readonly<Record<string, StringHolds>> = {},
): WidgetParameter[] | undefined {
  ({ params, holds = {} } = widgetInvocation({ params, holds }));
  if (!params.some((param) => hasOwn(holds, param))) return undefined;
  return params.map((name) => ({
    name,
    ...(hasOwn(holds, name) ? { holds: holds[name]! } : {}),
  }));
}

/** The declared parameters of a macro, if it has any. */
export interface ParametersOf {
  (macro: string): readonly ParameterDef[] | undefined;
  /**
   * The parameters of the widget `name`, or an empty array if it declares
   * no holds. Its presence identifies a widget even without holds, so a
   * shadowed macro's metadata cannot apply. Arguments are separated by
   * commas or spaces (see splitArgs), not by parseMacroArgs.
   */
  widget?(name: string): readonly WidgetParameter[] | undefined;
  /** Effective registration origin; absent metadata retains builtin defaults. */
  source?(name: string): 'builtin' | 'user' | undefined;
  /** Pair branch arguments against the same effective definitions. */
  pairing?: PairMarkupOptions;
}

/** A consumed branch uses its parent's argument contract, not standalone metadata. */
export function macroArgumentLookup(
  tokens: readonly Token[],
  parametersOf: ParametersOf,
): (token: MacroToken) => 'condition' | 'branch' | 'invocation' {
  let owners: Map<MacroToken, string> | undefined;
  const parentsOf = parametersOf.pairing?.branchParents ?? branchParents;
  return (token) => {
    const name = token.name.toLowerCase();
    if (parentsOf(name).length > 0 && !owners) {
      owners = new Map();
      const pending = [...pairMarkup(tokens, parametersOf.pairing).nodes];
      while (pending.length) {
        const node = pending.pop()!;
        if (!node.body) continue;
        for (const branch of node.body.branches) {
          if (node.token.type === 'macro')
            owners.set(branch.tag, node.token.name.toLowerCase());
          for (const child of branch.children) pending.push(child);
        }
        for (const child of node.body.children) pending.push(child);
      }
    }
    const owner = owners?.get(token);
    if (owner !== undefined)
      return CONDITION_MACROS.has(name) &&
        owner === BRANCH_PARENT[name] &&
        usesBuiltinSemantics(owner, parametersOf)
        ? 'condition'
        : 'branch';
    return CONDITION_MACROS.has(name) &&
      usesBuiltinSemantics(name, parametersOf)
      ? 'condition'
      : 'invocation';
  };
}

/** Whether builtin-only interpretation still belongs to this implementation. */
export function usesBuiltinSemantics(
  name: string,
  parametersOf: ParametersOf,
): boolean {
  return (
    parametersOf.widget?.(name) === undefined &&
    parametersOf.source?.(name) !== 'user'
  );
}

/** A raw body is executable only while the builtin implementation owns it. */
export function executesRawBody(
  name: string,
  parametersOf: ParametersOf,
): boolean {
  return isRawMacro(name, false) && usesBuiltinSemantics(name, parametersOf);
}

/** What the argument check needs to know of a macro (see MacroMetadata). */
export interface MacroParameters {
  name: string;
  block?: boolean;
  subMacros?: readonly string[];
  source?: 'builtin' | 'user';
  parameters?: readonly ParameterDef[];
  interpolate?: boolean;
  /** For a widget: its `@` parameters and what some declare to hold. */
  widget?: {
    params: readonly string[];
    holds?: Readonly<Record<string, StringHolds>>;
  };
}

/**
 * `params` with each `string` and `text` parameter (options too) saying
 * what it holds: what it declares, else `holds`.
 */
function withHolds(
  params: readonly ParameterDef[],
  holds: StringHolds,
): readonly ParameterDef[] {
  return params.map((param) => {
    if (param.parameters) {
      return { ...param, parameters: withHolds(param.parameters, holds) };
    }
    const isString = param.type === 'string' || param.type === 'text';
    return isString && !param.holds ? { ...param, holds } : param;
  });
}

/**
 * The declared parameters of `macros`, by name in any case, and of the
 * built-in sub-macros (`{option}`): what the story-start check, reference
 * collection and tooling read arguments by. Each `string` and `text`
 * parameter says what it holds: what it declares, else `markup` for a macro
 * with `interpolate` (which can resolve markup) and `text` for any other.
 * A widget among `macros` says what its parameters hold (see ParametersOf).
 */
export function parameterLookup(
  macros: Iterable<MacroParameters>,
): ParametersOf {
  const list = [...macros];
  const parameters = new NameMap<readonly ParameterDef[]>();
  const widgets = new NameMap<readonly WidgetParameter[]>();
  const sources = new NameMap<'builtin' | 'user'>();
  for (const {
    name,
    parameters: params,
    interpolate,
    widget,
    source,
  } of list) {
    sources.set(name, source ?? 'user');
    if (params)
      parameters.set(name, withHolds(params, holdsByDefault(interpolate)));
    else parameters.delete(name);
    if (widget)
      widgets.set(name, widgetParameters(widget.params, widget.holds) ?? []);
  }
  const lookup: ParametersOf = (name) => {
    if (widgets.has(name)) return undefined;
    let params = parameters.get(name);
    if (!params && sources.get(name) !== 'user') {
      const sub = subMacroParameters(name);
      if (sub) parameters.set(name, (params = withHolds(sub, 'text')));
    }
    return params;
  };
  if (widgets.size > 0) lookup.widget = (name) => widgets.get(name);
  lookup.source = (name) => sources.get(name);
  const definitions = new NameMap(
    effectiveNamedDefinitions([
      ...list.filter((macro) => !macro.widget),
      ...list.filter((macro) => macro.widget),
    ]).map((macro) => [macro.name, macro]),
  );
  lookup.pairing = {
    isStandalone: (name) => definitions.has(name),
    isBlock: (name) =>
      definitions.get(name)?.block ?? isBuiltinBlockMacro(name),
    isRaw: (name) => isRawMacro(name, widgets.has(name)),
    branchParents: branchParentLookup(
      [...definitions.values()].map((macro) => ({
        ...macro,
        subMacros: [...(macro.subMacros ?? [])],
      })),
    ),
  };
  return lookup;
}

/** What a `string` or `text` argument holds when its parameter doesn't say. */
const holdsByDefault = (interpolate: boolean | undefined): StringHolds =>
  interpolate ? 'markup' : 'text';

/** Whether a parameter in `params` (options too) holds code in a string. */
export function holdsCode(params: readonly ParameterDef[]): boolean {
  return params.some(
    (p) =>
      p.holds === 'expression' ||
      p.holds === 'statements' ||
      (!!p.parameters && holdsCode(p.parameters)),
  );
}

/** The goal of the code an argument of this type holds, if it is code. */
function codeGoal(param: ParameterDef): JsGoal | undefined {
  if (param.type === 'expression' || param.type === 'passage') {
    return 'expression';
  }
  if (param.type === 'statements') return 'statements';
  return undefined;
}

/**
 * What a `string` or `text` argument holds: what its parameter says (see
 * parameterLookup), else markup, which is checked.
 */
function stringHolds(param: ParameterDef): StringHolds | undefined {
  if (param.type !== 'string' && param.type !== 'text') return undefined;
  return param.holds ?? 'markup';
}

/** Read the two literal arguments supplied by a bracket link. */
export function* bracketLinkPieces(
  src: string,
  token: LinkToken,
  parametersOf: ParametersOf,
): Generator<Piece> {
  const label = src.slice(token.start, token.end);
  const widget = parametersOf.widget?.('link');
  if (widget) {
    if (widget.length === 0) return;
    const params: ParameterDef[] = [];
    const values: Record<string, unknown> = {};
    const spans: ArgSpans = new Map();
    const args = [
      {
        value: token.display,
        start: token.displayStart,
        end: token.displayEnd,
      },
      { value: token.target, start: token.targetStart, end: token.targetEnd },
    ];
    args.forEach(({ value, start, end }, index) => {
      const def = widget[index];
      if (!def?.holds) return;
      // A link without a separator supplies the same source span twice.
      if (
        index === 1 &&
        start === token.displayStart &&
        def.holds === widget[0]?.holds
      )
        return;
      const param: ParameterDef = {
        name: def.name,
        type: 'string',
        holds: def.holds,
      };
      params.push(param);
      values[param.name] = value;
      spans.set(param, [start - token.start, end - token.start]);
    });
    yield* valuePieces(
      label,
      token.start,
      params,
      values,
      spans,
      'link',
      label,
      'literal',
    );
    return;
  }
  yield {
    kind: 'passage',
    name: token.target,
    offset: token.targetStart,
    length: token.targetEnd - token.targetStart,
    macro: 'link',
    ...(usesBuiltinSemantics('link', parametersOf) && {
      navigation: true as const,
    }),
    label,
  };
  // The label is markup too (the link renders as `{link}`)
  if (token.display.includes('{')) {
    yield textPiece(
      token.display,
      token.displayStart,
      'In the label of a link: ',
    );
  }
}

/**
 * The code and the markup-holding text in `tokens`, the tokens of `src`.
 * `parametersOf` gives the declared parameters of a macro, if it has any.
 */
export function* codeAndText(
  src: string,
  tokens: readonly Token[],
  parametersOf: ParametersOf,
): Generator<Piece> {
  const argumentRole = macroArgumentLookup(tokens, parametersOf);
  // Only a plain-text body is read here: raw JavaScript in {do}, or a
  // passage name in {dialog}. Start at the opener and stop at any markup,
  // including a nested opener, rather than rescanning the token prefix.
  const closeOfTextBody = (t: number, name: string): number => {
    for (let k = t + 1; k < tokens.length; k++) {
      const c = tokens[k]!;
      if (c.type === 'text') continue;
      return c.type === 'macro' && c.isClose && c.name.toLowerCase() === name
        ? k
        : -1;
    }
    return -1;
  };
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t]!;
    if (token.type === 'link') {
      yield* bracketLinkPieces(src, token, parametersOf);
    } else if (token.type === 'expression') {
      yield {
        kind: 'code',
        code: token.expression,
        offset: token.expressionStart,
        goal: 'expression',
        label: `{${token.expression}}`,
      };
    } else if (token.type === 'html') {
      for (const { name, value, at } of attributeValues(src, token)) {
        if (!isCodeAttribute(name)) {
          yield textPiece(
            value,
            at,
            `In the ${name} attribute of <${token.tag}>: `,
          );
          continue;
        }
        for (const { expr, at: k } of sigilExpressions(value)) {
          yield {
            kind: 'code',
            code: expr,
            offset: at + k,
            goal: 'expression',
            label: `{${expr}} in the ${name} attribute of <${token.tag}>`,
          };
        }
      }
    } else if (token.type === 'macro' && !token.isClose) {
      const name = token.name.toLowerCase();
      const role = argumentRole(token);
      if (role === 'branch') continue;
      const widget = parametersOf.widget?.(name);
      if (executesRawBody(name, parametersOf)) {
        const close = closeOfTextBody(t, name);
        if (close < 0) continue;
        const body = src.slice(token.end, tokens[close]!.start);
        yield {
          kind: 'code',
          code: body,
          offset: token.end,
          goal: 'statements',
          label: '{do}',
        };
        t = close;
        continue;
      }
      const args = token.rawArgs;
      if (
        PASSAGE_BODIES.has(name) &&
        usesBuiltinSemantics(name, parametersOf)
      ) {
        // The body names the passage when it is only text
        const close = closeOfTextBody(t, name);
        if (close > t + 1) {
          const text = src.slice(token.end, tokens[close]!.start);
          const written = text.trim();
          const at = token.end + text.indexOf(written);
          const nameValue = readPassageBody(written);
          const sourceOffsets =
            readWholeQuoted(written) !== null
              ? escapeOffsets(
                  written.slice(1, -1),
                  at + 1,
                  nameValue,
                  'quotes',
                  true,
                )
              : undefined;
          yield {
            kind: 'passage',
            name: nameValue,
            offset: at,
            length: written.length,
            macro: name,
            label: src.slice(token.start, token.end),
            ...(sourceOffsets && { sourceOffsets }),
          };
        }
      }
      if (!args) continue;
      const label = `{${token.name} ${args}}`;
      const argsAt = token.argsStart;
      if (role === 'condition') {
        yield {
          kind: 'code',
          code: args,
          offset: argsAt,
          goal: 'expression',
          label,
        };
        continue;
      }
      const params = parametersOf(name);
      if (params) {
        const navigation = usesBuiltinSemantics(name, parametersOf)
          ? name === 'goto' || name === 'link'
            ? ['passage']
            : name === 'watch'
              ? ['goto']
              : []
          : [];
        yield* argPieces(args, argsAt, params, token.name, label, navigation);
      }
      if (widget) yield* widgetPieces(args, argsAt, widget, token.name, label);
    }
  }
}

/** What reading the pieces of a passage depends on. */
export interface PieceOptions {
  /**
   * Whether a macro takes a body, for the markup in labels and attribute
   * values (default: the registered block macros).
   */
  isBlock?(name: string): boolean;
}

/**
 * `codeAndText`, with the markup in the texts read too: a text piece (a label,
 * an attribute value) with a `{` in it carries its tokens and errors, and is
 * followed by the pieces of that markup, `nested`, in the offsets of the whole
 * `src`. In source order, a nested piece after the text it is in.
 */
export function* passagePiecesOf(
  src: string,
  tokens: readonly Token[],
  parametersOf: ParametersOf,
  options: PieceOptions = {},
): Generator<Piece> {
  let position: ReturnType<typeof sourcePositions> | undefined;
  const locate = (offset: number) =>
    (position ??= sourcePositions(src))(offset);
  yield* expand(
    src,
    src,
    tokens,
    parametersOf,
    options,
    (i) => i,
    undefined,
    locate,
    new MarkupExpansionBudget(src.length),
  );
}

/**
 * The pieces of `tokens`, the tokens of `src`, which is the text described by
 * `where` (none for `root`, the markup of the whole passage), and whose
 * offsets `toRoot` turns into offsets in `root`.
 */
function* expand(
  root: string,
  src: string,
  tokens: readonly Token[],
  parametersOf: ParametersOf,
  options: PieceOptions,
  toRoot: (offset: number) => number,
  where: string | undefined,
  locate: ReturnType<typeof sourcePositions>,
  budget: MarkupExpansionBudget,
): Generator<Piece> {
  for (const flat of codeAndText(src, tokens, parametersOf)) {
    const piece = where ? nestedPiece(flat, toRoot, where) : flat;
    if (flat.kind !== 'text' || !flat.text.includes('{')) {
      yield piece;
      continue;
    }
    // The text may not be where its length says: a string with escapes
    // nestedPiece flattened the offsets into the root source. Avoid composing
    // a recursive mapping closure for every enclosing label.
    const toText = (i: number) => pieceOffset(piece, i);
    if (!budget.enter(flat.text.length)) {
      const at = toText(0);
      const { line, column } = locate(at);
      yield {
        ...(piece as TextPiece),
        errors: [
          new MarkupError(
            'Markup in labels and attributes exceeds the nesting or work limit',
            at,
            line,
            column,
            'nesting-limit',
            toText(flat.text.length),
            { limit: String(MarkupExpansionBudget.maxDepth) },
          ),
        ],
      };
      continue;
    }
    try {
      const inner = analyzeMarkup(flat.text, {
        text: true,
        hooks: {
          ...parametersOf.pairing,
          ...(options.isBlock && { isBlock: options.isBlock }),
          isRaw: (name) =>
            isRawMacro(name, parametersOf.widget?.(name) !== undefined),
        },
      });
      yield {
        ...(piece as TextPiece),
        tokens: inner.tokens.map((t) => mapOffsets(t, toText)),
        errors: inner.errors.map((e) => {
          const { line, column } = locate(toText(e.offset));
          return new MarkupError(
            e.reason,
            toText(e.offset),
            line,
            column,
            e.code,
            toText(e.end),
            e.data,
          );
        }),
      };
      yield* expand(
        root,
        flat.text,
        inner.tokens,
        parametersOf,
        options,
        toText,
        flat.where,
        locate,
        budget,
      );
    } finally {
      budget.leave();
    }
  }
}

/** `piece`, of a text in another, with its offsets turned by `toRoot`. */
function nestedPiece(
  piece: Piece,
  toRoot: (offset: number) => number,
  where: string,
): Piece {
  const offset = toRoot(piece.offset);
  const nested = { offset, nested: true as const, where };
  if (piece.kind === 'argument-error') {
    const length = toRoot(piece.offset + piece.length) - offset;
    return { ...piece, ...nested, length };
  }
  const extent = extentOf(piece);
  const sourceOffsets = piece.sourceOffsets
    ? piece.sourceOffsets.map(toRoot)
    : toRoot(piece.offset + extent) - offset !== extent
      ? Array.from({ length: extent + 1 }, (_, i) => toRoot(piece.offset + i))
      : undefined;
  const mapped = sourceOffsets
    ? { ...piece, ...nested, sourceOffsets }
    : { ...piece, ...nested };
  return mapped.kind === 'passage'
    ? {
        ...mapped,
        length: toRoot(piece.offset + mapped.length) - offset,
      }
    : mapped;
}

/** How the string of an argument is unescaped, which its escapes depend on. */
type Escapes =
  /** A macro's text: a backslash before a quote or a backslash is dropped. */
  | 'quotes'
  /** A widget's argument: a JavaScript string literal, with all its escapes. */
  | 'javascript'
  /** Bracket link arguments already contain their literal value. */
  | 'literal';

/** An escape sequence of a JavaScript string literal (with its backslash). */
const JS_ESCAPE_RE =
  /\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-3][0-7]{0,2}|[4-7][0-7]?|\r\n|[^])/y;

/**
 * The escape written at `raw[i]` (a backslash): how long it is as written and
 * what it stands for, or none when it is not one under these `escapes`.
 */
function escapeAt(
  raw: string,
  i: number,
  escapes: Escapes,
): { length: number; text: string } | undefined {
  if (escapes === 'quotes') {
    const next = raw.charAt(i + 1);
    return /["'\\]/.test(next) ? { length: 2, text: next } : undefined;
  }
  JS_ESCAPE_RE.lastIndex = i;
  const written = JS_ESCAPE_RE.exec(raw)?.[0];
  const text = written && stringLiteralValue(`"${written}"`);
  return typeof text === 'string'
    ? { length: written!.length, text }
    : undefined;
}

/**
 * Where each character of `value`, the unescaped text of a quoted string
 * written as `raw` from `at` on (its escapes are those of `escapes`), is in
 * the source, and where the text ends. A character that an escape stands for
 * is where the escape begins. None when the text is where its length says, or
 * is not that string. With `includeLinear`, return the map even without
 * escapes (a passage piece's offset includes the opening quote).
 */
export function escapeOffsets(
  raw: string,
  at: number,
  value: string,
  escapes: Escapes,
  includeLinear = false,
): number[] | undefined {
  if (escapes === 'literal') return undefined;
  const offsets: number[] = [];
  let escaped = false;
  let i = 0;
  while (offsets.length < value.length) {
    if (i >= raw.length) return undefined;
    const escape = raw[i] === '\\' ? escapeAt(raw, i, escapes) : undefined;
    if (!escape) {
      offsets.push(at + i++);
      continue;
    }
    // What the escape stands for is what the text has there
    if (!value.startsWith(escape.text, offsets.length)) return undefined;
    for (let k = 0; k < escape.text.length; k++) offsets.push(at + i);
    escaped = true;
    i += escape.length;
  }
  // A trailing line continuation emits no character but still moves the
  // decoded string's end boundary to the closing quote.
  while (raw[i] === '\\') {
    const escape = escapeAt(raw, i, escapes);
    if (!escape || escape.text.length !== 0) break;
    escaped = true;
    i += escape.length;
  }
  offsets.push(at + i);
  return escaped || includeLinear ? offsets : undefined;
}

/** The code and text in the arguments `args` (at `offset`) of `macro`. */
export function* argPieces(
  args: string,
  offset: number,
  params: readonly ParameterDef[],
  macro: string,
  label: string,
  navigation: readonly string[] = [],
): Generator<Piece> {
  let values: Record<string, unknown>;
  const spans: ArgSpans = new Map();
  try {
    values = parseMacroArgs(args, params, spans) as Record<string, unknown>;
  } catch (error) {
    if (!(error instanceof MacroArgumentError)) throw error;
    yield {
      kind: 'argument-error',
      message: error.message,
      offset,
      length: args.length,
      label,
      macro: macro.toLowerCase(),
    };
    return;
  }
  yield* valuePieces(
    args,
    offset,
    params,
    values,
    spans,
    macro,
    label,
    'quotes',
    navigation,
  );
}

/**
 * The code and text in the arguments `args` (at `offset`) of the widget
 * `macro`, the ones whose parameter declares what it holds. Such an argument
 * is checked when it is one quoted string, as a `string` parameter with that
 * `holds` of a macro is; any other expression is its value at run time.
 */
export function* widgetPieces(
  args: string,
  offset: number,
  params: readonly WidgetParameter[],
  macro: string,
  label: string,
): Generator<Piece> {
  const written = splitArgSpans(args);
  const declared: ParameterDef[] = [];
  const values: Record<string, unknown> = {};
  const spans: ArgSpans = new Map();
  params.forEach(({ name, holds }, i) => {
    const span = written[i];
    const value = span && stringLiteralValue(args.slice(...span));
    if (!holds || value == null) return;
    const param: ParameterDef = { name, type: 'string', holds };
    declared.push(param);
    values[name] = value;
    spans.set(param, span!);
  });
  yield* valuePieces(
    args,
    offset,
    declared,
    values,
    spans,
    macro,
    label,
    'javascript',
  );
}

/**
 * The pieces of the `params` of `macro` with the `values` read from `args`
 * (at `offset`), whose `spans` tell where each was written and whose strings
 * are unescaped as `escapes` says.
 */
function* valuePieces(
  args: string,
  offset: number,
  params: readonly ParameterDef[],
  values: Record<string, unknown>,
  spans: ArgSpans,
  macro: string,
  label: string,
  escapes: Escapes,
  navigation: readonly string[] = [],
): Generator<Piece> {
  const name = macro.toLowerCase();
  /** The pieces of the parameters `list`, with their values in `from`. */
  function* visit(
    list: readonly ParameterDef[],
    from: Record<string, unknown>,
  ): Generator<Piece> {
    for (const param of list) {
      const value = from[param.name];
      if (param.type === 'options' && param.parameters) {
        yield* visit(
          param.parameters,
          (value ?? {}) as Record<string, unknown>,
        );
        continue;
      }
      const span = spans.get(param);
      if (typeof value !== 'string' || !value.trim() || !span) continue;
      const [start, end] = span;
      const written = args.slice(start, end);
      /** The name as written (quotes included), at the argument. */
      const passage = (
        passageName: string,
        at: number,
        mode: Escapes = escapes,
      ): PassagePiece => ({
        kind: 'passage',
        name: passageName,
        offset: offset + start,
        length: end - start,
        macro: name,
        label,
        sourceOffsets: escapeOffsets(
          args.slice(at - offset),
          at,
          passageName,
          mode,
          true,
        ),
        ...(navigation.includes(param.name) && { navigation: true as const }),
      });
      const goal = codeGoal(param);
      if (param.type === 'passage') {
        // A name written out, else an expression naming one
        const target = passageTarget(value);
        if (target.kind === 'name') {
          yield passage(target.name, offset + start + 1, 'javascript');
          continue;
        }
      }
      if (goal) {
        const piece: CodePiece = {
          kind: 'code',
          code: value,
          offset: offset + start,
          goal,
          label,
        };
        if (param.type === 'passage') {
          piece.passage = true;
          piece.macro = name;
        }
        yield piece;
        continue;
      }
      // The value of a string is inside its quotes
      const at =
        offset + start + (value !== written && /^["']/.test(written) ? 1 : 0);
      const holds = stringHolds(param);
      const sourceOffsets = escapeOffsets(
        args.slice(at - offset),
        at,
        value,
        escapes,
      );
      if (holds === 'expression' || holds === 'statements') {
        const piece: CodePiece = {
          kind: 'code',
          code: value,
          offset: at,
          goal: holds,
          label,
          inString: true,
        };
        if (sourceOffsets) piece.sourceOffsets = sourceOffsets;
        yield piece;
      } else if (holds === 'passage') {
        yield passage(value, at);
      } else if (holds === 'markup') {
        const piece = textPiece(
          value,
          at,
          `In the ${param.name} of {${macro}}: `,
        );
        if (sourceOffsets) piece.sourceOffsets = sourceOffsets;
        yield piece;
      }
    }
  }
  // Options are visited in metadata order, which is not the order written
  yield* [...visit(params, values)].sort((a, b) => a.offset - b.offset);
}

/** A text that may hold markup, at `offset`; read when it is expanded. */
const textPiece = (text: string, offset: number, where: string): TextPiece => ({
  kind: 'text',
  text,
  offset,
  where,
  tokens: [],
  errors: [],
});

/**
 * The attributes of an HTML tag by the values as written, with where each
 * value is: the first of equal names, which is the one in effect. A token
 * with no spans (made from an AST) has them found in `src`, in order.
 */
export function attributeValues(
  src: string,
  token: HtmlToken,
): { name: string; value: string; at: number }[] {
  if (token.attributeSpans.length === 0) {
    let cursor = token.start;
    return Object.entries(token.attributes).map(([name, value]) => {
      const at = locate(src, value, cursor);
      cursor = at + value.length;
      return { name, value, at };
    });
  }
  const seen = new Set<string>();
  const values = [];
  for (const span of token.attributeSpans) {
    const lower = span.name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (span.valueStart === undefined) continue;
    values.push({
      name: span.name,
      value: src.slice(span.valueStart, span.valueEnd),
      at: span.valueStart,
    });
  }
  return values;
}

/**
 * The `{$…}` expressions in the value of a code attribute (`onclick`, see
 * isCodeAttribute), with where each is in the value. The parts of the value
 * are written out as they are (splitSigilTemplate decodes nothing), so each
 * starts where the one before it ends: an expression is not found by its
 * text, which a string of the code may repeat.
 */
export function sigilExpressions(
  value: string,
): { expr: string; at: number }[] {
  const found = [];
  let from = 0;
  for (const part of splitSigilTemplate(value)) {
    if ('expr' in part) {
      // Inside its braces
      found.push({ expr: part.expr, at: from + 1 });
      from += part.expr.length + 2;
    } else {
      from += ('text' in part ? part.text : part.verbatim).length;
    }
  }
  return found;
}

/**
 * Index of `part` in `text` from `from` on, else anywhere, else `from`: the
 * place to report an error in `part` at.
 */
export function locate(text: string, part: string, from: number): number {
  const at = text.indexOf(part, from);
  if (at >= 0) return at;
  const anywhere = text.indexOf(part);
  return anywhere >= 0 ? anywhere : from;
}

/** A passage a piece of markup names, and where. */
export interface PassageReference {
  /** The macro it is the argument of; `link` for `[[…]]` links. */
  macro: string;
  /** The name written out, or the expression whose value is the name. */
  target: PassageTarget;
  /** Where the name is written, as it is written (quotes included). */
  start: number;
  end: number;
}

/**
 * The passages the markup `src` (with the `tokens` it tokenizes to) names:
 * `[[…]]` links, the passage argument of `{goto}`, `{include}` and `{link}`
 * (and of macros that declare one), the `goto` and `dialog` actions of
 * `{watch}` (and the `string` and `text` arguments of macros that declare
 * they hold one) and the body of `{dialog}`, in source order, also in the
 * labels and attribute values that hold markup. A name written out is a
 * literal; the others are expressions, which name a passage when they run.
 */
export function collectPassageReferences(
  src: string,
  tokens: readonly Token[],
  parametersOf: ParametersOf,
): PassageReference[] {
  return referencesOf(passagePiecesOf(src, tokens, parametersOf));
}

/** The passage references among `pieces` (see collectPassageReferences). */
export function referencesOf(pieces: Iterable<Piece>): PassageReference[] {
  const refs: PassageReference[] = [];
  for (const piece of pieces) {
    if (piece.kind === 'passage') {
      refs.push({
        macro: piece.macro,
        target: { kind: 'name', name: piece.name },
        start: piece.offset,
        end: piece.offset + piece.length,
      });
    } else if (piece.kind === 'code' && piece.passage) {
      refs.push({
        macro: piece.macro!,
        target: { kind: 'expression', expression: piece.code },
        start: piece.offset,
        end: piece.offset + piece.code.length,
      });
    }
  }
  return refs;
}
