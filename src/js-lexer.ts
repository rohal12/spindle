/**
 * The JavaScript in story markup, read with acorn.
 *
 * acorn reads the code: where string, template and regex literals and
 * comments begin and end, whether `/` opens a regex, and (`parseCode`) the
 * syntax tree. A plugin (`SigilParser`) teaches its tokenizer the two sigils
 * that are no JavaScript: `@name` (locals) anywhere, and `%name`
 * (transients) where an operand is expected, the same place acorn reads `/`
 * as a regex; `%` elsewhere is the modulo operator. `$name` and `_name` are
 * identifiers already; the syntax tree tells references from property names
 * and declarations.
 *
 * - `parseCode`: the references and string text of well-formed code, or a
 *   `CodeSyntaxError` that says what is wrong and where. The expression
 *   engine (`expression.ts`) rewrites the references it finds, and the
 *   story-start check (`markup/validate.ts`) reports the errors.
 * - `findCodeEnd`: where the code in a `{…}` ends, for the markup grammar
 *   (`markup/code-end.ts`). -1 when acorn can't read it: the grammar then
 *   scans it leniently, as prose-like macro arguments (`{link Don't go}`)
 *   need.
 * - `lexJs`: a lenient token walk for the macro argument splitters
 *   (`components/macros/arg-utils.ts`), which also read text that is no
 *   JavaScript.
 *
 * Restrictions (docs/variables.md "Code in passages"): sigil variables can't
 * be declared (`let _x`, `(_a) => …`) or be property names (`a.@x`), and
 * code must be valid modern JavaScript (a non-strict script).
 */
import type { Span } from './markup/tokens';
import type { FieldSchema } from './story-variables';
import {
  Parser,
  tokTypes as tt,
  getLineInfo,
  type Options,
  type TokenType,
} from 'acorn';

/** The sigil of a variable reference: story, temporary, local, transient. */
export type Sigil = '$' | '_' | '@' | '%';

export interface JsLexHandlers {
  /**
   * One character of code, outside literals and comments. `nesting` is the
   * number of template-literal `${…}` interpolations around it (0 at top
   * level).
   */
  code?(ch: string, index: number, nesting: number): void;
  /**
   * Literal text passed through verbatim: a string or regex literal, a
   * comment, or a piece of a template literal (its backticks, text and the
   * `${` / `}` around interpolations, whose code is reported through
   * `code`).
   */
  literal?(text: string, index: number, nesting: number): void;
  /**
   * A sigil variable reference — `$name`, `_name`, `@name` or `%name` —
   * covering the sigil and `name`, which is the name JavaScript reads (one
   * written with an escape, `$fo\u006f`, is `foo`). It is written from
   * `index` up to `end` (the sigil and the name as written).
   */
  variable?(
    sigil: Sigil,
    name: string,
    index: number,
    nesting: number,
    end: number,
  ): void;
}

/**
 * What the source is: one expression (a macro argument, an `evaluate`d
 * expression) or a list of statements (the body of `execute`).
 */
export type JsGoal = 'expression' | 'statements';

/** Code runs through `new Function`: a non-strict script body. */
const OPTIONS: Options = {
  ecmaVersion: 'latest',
  sourceType: 'script',
  allowReturnOutsideFunction: true,
};

/** `@name`: a local; the name is the whole identifier after the `@`. */
const AT_NAME_RE = /\w+(?![\p{ID_Continue}$\u200c\u200d])/uy;
/** `%name`: a transient; `%3` is never one. */
const TRANS_NAME_RE = /[A-Za-z_]\w*(?![\p{ID_Continue}$\u200c\u200d])/uy;
/** A `$`/`_` identifier that is a variable reference: `$a`, not `$a$b`. */
const SIGIL_IDENT_RE = /^[$_]\w+$/;
const LINE_BREAK_RE = /[\n\r\u2028\u2029]/;

/** acorn's tokenizer state, which its typings leave out. */
interface ParserState {
  input: string;
  pos: number;
  type: TokenType;
  value: unknown;
  start: number;
  end: number;
  exprAllowed: boolean;
  operandHere: boolean;
  lastTokEnd: number;
  context: unknown[];
  nextToken(): void;
  finishToken(type: TokenType, value?: unknown): void;
  parseExpression(): AnyNode;
}

type Base = new (options: Options, input: string, start?: number) => Parser;

/** What follows a member name, but never `function` or `class` keywords. */
const NOT_A_BODY_RE = /\s*(?:[;},:)]|=(?![=>]))/y;

/** Does what follows `pos` show the keyword before it is a name? */
function notABody(src: string, pos: number): boolean {
  NOT_A_BODY_RE.lastIndex = pos;
  return NOT_A_BODY_RE.test(src);
}

/** Tokens that may end an operand, and so a statement before a line break. */
const OPERAND_ENDS: ReadonlySet<TokenType> = new Set([
  tt.name,
  tt.num,
  tt.string,
  tt.regexp,
  tt.backQuote,
  tt.bracketR,
  tt.braceR,
  tt.parenR,
  tt.incDec,
  tt._this,
  tt._null,
  tt._true,
  tt._false,
]);

/**
 * acorn with the `@name` and `%name` sigils, and three fixes to its guess
 * whether a `{` opens a block or an object literal, which decides whether a
 * `/` after its `}` opens a regex and a `%` a transient: after the `:` of a
 * conditional it opens an object literal (`a ? b : {} / 2`), not a block as
 * after a label, and a `function` or `class` there is an expression; after a block's `}` it opens another block (`{}{} %n = 1`),
 * and so it does on a new line after a statement (`p⏎{} %n = 1`).
 */
const SigilParser = class extends (Parser as unknown as Base) {
  /** Whether an operand could start before the last token, and this one. */
  operandBeforeLast = true;
  operandHere = true;
  /** Whether a line break came before the last token, and this one. */
  breakBeforeLast = false;
  breakHere = false;
  /** Conditional `?`s awaiting their `:`, by context depth. */
  ternaries: number[] = [];
  /** The last `:` ended a conditional's `?`. */
  colonEndsTernary = false;
  /** The last `}` closed a block. */
  closedBlock = false;
  /**
   * The value of the token before the one being finished, but for a member
   * name (`a.static`).
   */
  prevValue: unknown;
  /** The type of the token before the last one. */
  typeBeforeLast: TokenType = tt.eof;
  /** Look ahead after a `%name` starting a line (off in look-aheads). */
  lookahead = true;
  /** Computed-target bracket ends, or -1 for an unfinished group. */
  targetBrackets = new Map<number, number>();
  readToken(code: number): void {
    const self = this as unknown as ParserState;
    // acorn updates it only when parsing; its guesses read it when
    // tokenizing too (`return {` on one line opens an object literal)
    self.lastTokEnd = self.end;
    this.operandBeforeLast = this.operandHere;
    this.operandHere = self.exprAllowed;
    this.breakBeforeLast = this.breakHere;
    this.breakHere = LINE_BREAK_RE.test(self.input.slice(self.end, self.pos));
    if (code === 64 || code === 37) {
      const at = self.pos;
      const re = code === 64 ? AT_NAME_RE : TRANS_NAME_RE;
      re.lastIndex = at + 1;
      const name = re.exec(self.input)?.[0];
      if (name) {
        const end = at + 1 + name.length;
        // acorn reads `/` after a prefix `++` as division; `%` there is
        // still a sigil (`++%n`), but after a postfix one modulo (`n++ % 2`)
        const afterPrefix =
          self.type === tt.incDec &&
          (this.operandBeforeLast || this.breakBeforeLast);
        if (
          code === 64 ||
          self.exprAllowed ||
          afterPrefix ||
          (this.lookahead &&
            transientAssignment(self, end, this.targetBrackets))
        ) {
          self.pos = end;
          self.finishToken(tt.name, self.input.charAt(at) + name);
          return;
        }
      }
    }
    // @ts-expect-error acorn internals
    super.readToken(code);
  }

  finishToken(type: TokenType, value?: unknown): void {
    const { context } = this as unknown as ParserState;
    const depth = context.length;
    if (type === tt.braceR) {
      const closed = context[depth - 1] as { token: string; isExpr: boolean };
      this.closedBlock = closed.token === '{' && !closed.isExpr;
    } else if (type === tt.question) {
      this.ternaries[depth] = (this.ternaries[depth] ?? 0) + 1;
    } else if (type === tt.colon) {
      const open = this.ternaries[depth] ?? 0;
      this.colonEndsTernary = open > 0;
      if (open > 0) this.ternaries[depth] = open - 1;
    }
    // A keyword after `.` or `?.` is a property name (`a?.typeof`,
    // `p.in⏎function f() {}`): read it as a name, so what follows it reads
    // as after an operand, a function after it as a declaration
    // and so is a `function` or `class` that no body follows: a class field
    // or an object key (`class D { function; }`, `{ class: 1 }`)
    const self = this as unknown as ParserState;
    const prevType = self.type;
    const beforePreviousValue = this.prevValue;
    // The word before, unless it is a member name (`a.static`, `a?.let`),
    // which no contextual keyword is
    this.prevValue = isMemberDot(this.typeBeforeLast) ? undefined : self.value;
    const property =
      (type.keyword !== undefined && isMemberDot(prevType)) ||
      ((type === tt._function || type === tt._class) &&
        notABody(self.input, self.pos));
    // acorn takes a `function` or `class` for a statement's (whose `}` a
    // regex may follow) after the `:` of a conditional, and `async function`
    // always. Both are expressions where an operand is (`a ? b : class {} / 2`,
    // `x = async function () {} / 2`), including after contextual operators
    // such as `of` and `await`: read them as after what comes before.
    if (!property && (type === tt._function || type === tt._class)) {
      const afterAsync =
        type === tt._function &&
        prevType === tt.name &&
        this.prevValue === 'async' &&
        !this.breakHere;
      const before = afterAsync ? this.typeBeforeLast : prevType;
      // `yield` ends at a line break; the following declaration then
      // closes a statement, so a `%name` after it starts a new expression.
      // For `async function`, retain the operand context from before
      // `async`: parseIdent has already consumed it as an identifier.
      const contextualOperand =
        before === tt.name &&
        (afterAsync ? this.operandBeforeLast : self.exprAllowed) &&
        ((afterAsync ? beforePreviousValue : this.prevValue) !== 'yield' ||
          !(afterAsync ? this.breakBeforeLast : this.breakHere));
      self.type =
        (before === tt.colon && this.colonEndsTernary) || contextualOperand
          ? tt.parenL
          : before;
    }
    this.typeBeforeLast = prevType;
    // @ts-expect-error acorn internals
    super.finishToken(property ? tt.name : type, value);
    // acorn takes a name for a contextual keyword wherever it reads (`of`
    // of a for-of loop, `yield` in a generator), after which an operand
    // comes. A member name (`a?.of`, which acorn checks only after `.`) and
    // a variable named `of` (`const of of list`) are operands.
    if (
      type === tt.name &&
      (isMemberDot(prevType) ||
        (value === 'of' &&
          (prevType === tt._const ||
            prevType === tt._var ||
            this.prevValue === 'let')))
    ) {
      self.exprAllowed = false;
    }
  }

  parseIdent(liberal?: boolean): AnyNode {
    // The parser knows this token is an identifier, even when the
    // tokenizer guessed `of` was a for-of separator. Set its context
    // before consuming it, so the following `%` reads as modulo.
    (this as unknown as ParserState).exprAllowed = false;
    // @ts-expect-error acorn internals
    return super.parseIdent(liberal);
  }

  parseForIn(node: AnyNode, init: AnyNode): AnyNode {
    // Conversely, this `of` really is a separator. In `const of of
    // %list`, the preceding identifier can mislead the token-only guess.
    (this as unknown as ParserState).exprAllowed = true;
    // @ts-expect-error acorn internals
    return super.parseForIn(node, init);
  }

  parseAwait(forInit?: boolean): AnyNode {
    // `await` is also tokenized as a name; here the parser knows an
    // operand follows, including a transient such as `await %result`.
    (this as unknown as ParserState).exprAllowed = true;
    // @ts-expect-error acorn internals
    return super.parseAwait(forInit);
  }

  braceIsBlock(prevType: TokenType): boolean {
    if (prevType === tt.colon && this.colonEndsTernary) return false;
    if (prevType === tt.braceR && this.closedBlock) return true;
    // acorn lets an expression follow `do`, but a `{` there is its body
    if (prevType === tt._do) return true;
    // A class's static initialization block: `static { … }`
    if (prevType === tt.name && this.prevValue === 'static') return true;
    // A statement ended by a line break (`p⏎{ }`): a block starts
    if (this.breakHere && OPERAND_ENDS.has(prevType)) {
      const { context } = this as unknown as ParserState;
      const parent = context[context.length - 1] as {
        token: string;
        isExpr: boolean;
      };
      if (parent.token === '{' && !parent.isExpr) return true;
    }
    // @ts-expect-error acorn internals
    return super.braceIsBlock(prevType);
  }
};

/**
 * Is the `%name` ending at `end`, at the start of a line after an operand,
 * assigned to (`$x = 5⏎%a[i].b = 1`, not the `5 % a` of `$x = 5⏎%a`)?
 * Its target may go on with `.name` and `[…]`.
 */
function transientAssignment(
  p: ParserState,
  end: number,
  brackets: Map<number, number>,
): boolean {
  if (!LINE_BREAK_RE.test(p.input.slice(p.end, p.pos))) return false;
  const q = tokenizerAt(p.input, end, 'statements', { afterOperand: true });
  (q as unknown as { lookahead: boolean }).lookahead = false;
  const open: { type: TokenType; start: number }[] = [];
  const unfinished = () => {
    for (const group of open)
      if (group.type === tt.bracketL) brackets.set(group.start, -1);
    return false;
  };
  try {
    for (;;) {
      q.nextToken();
      const t = q.type;
      if (t === tt.eof) return unfinished();
      if (t === tt.bracketL) {
        const close = brackets.get(q.start);
        if (close === -1) return unfinished();
        if (close !== undefined) {
          // Balanced contents leave the surrounding tokenizer context intact.
          // Read the closing ] normally to restore the operand state, without
          // rescanning targets nested in an earlier lookahead's suffix.
          q.pos = close;
          q.nextToken();
          continue;
        }
      }
      if (open.length > 0) {
        if (OPENERS.has(t)) open.push({ type: t, start: q.start });
        else if (CLOSERS.has(t)) {
          const group = open[open.length - 1]!;
          if (CLOSER[group.type.label] !== t.label) return unfinished();
          open.pop();
          if (group.type === tt.bracketL) brackets.set(group.start, q.start);
        }
      } else if (t === tt.bracketL) {
        open.push({ type: t, start: q.start });
      } else if (t === tt.dot) {
        q.nextToken();
        if (q.type !== tt.name && !q.type.keyword) return false;
      } else {
        return t === tt.eq || t === tt.assign;
      }
    }
  } catch {
    return unfinished();
  }
}

/** Is `type` the `.` or `?.` of a member access? */
function isMemberDot(type: TokenType): boolean {
  return type === tt.dot || type === tt.questionDot;
}

const OPENERS = new Set([tt.parenL, tt.bracketL, tt.braceL, tt.dollarBraceL]);
const CLOSERS = new Set([tt.parenR, tt.bracketR, tt.braceR]);

/**
 * A tokenizer (and parser) for `src` from `start` on. In an expression, the
 * first token reads as after a `(`: a `{` opens an object literal, and a
 * `function` or `class` is an expression, which an operator may follow.
 * After an operand, a `/` divides.
 */
function tokenizerAt(
  src: string,
  start: number,
  goal: JsGoal,
  { onComment, afterOperand = false }: TokenizerOptions = {},
): ParserState {
  // Consumers use absolute offsets, never Acorn's token/node locations.
  // Its error locations are computed separately from the source. Supplying
  // a local starting location avoids its backwards newline-prefix search
  // for every expression on a long passage line.
  const options = {
    ...OPTIONS,
    startLocation: { line: 1, column: 0 },
    onComment,
  };
  const p = new SigilParser(options, src, start) as unknown as ParserState;
  if (goal === 'expression') p.type = tt.parenL;
  if (afterOperand) p.exprAllowed = false;
  return p;
}

interface TokenizerOptions {
  onComment?: Options['onComment'];
  afterOperand?: boolean;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The bracket left open where a syntax error is. */
export interface OpenBracket {
  /** `(`, `[`, `{` or `${`. */
  open: string;
  closer: string;
  /** Its index in the source. */
  pos: number;
}

/**
 * A syntax error in story code: `reason` at index `pos` of `source`, and the
 * bracket left open there when that is the likely cause. Its message reads
 * `Unexpected end of code at column 16: ($gold + $count▶ (missing ")" for
 * the "(" at column 1)`.
 */
export class CodeSyntaxError extends SyntaxError {
  constructor(
    readonly reason: string,
    readonly source: string,
    readonly pos: number,
    readonly bracket?: OpenBracket,
  ) {
    super(
      `${reason} ${where(source, pos)}` +
        bracketHint(bracket, (at) => columnOf(source, at)),
    );
    this.name = 'SyntaxError';
  }

  /**
   * What is wrong, for the code found at `offset` in `text` (a passage):
   * `Unexpected "{" (missing ")" for the "(" at line 2, column 4)`. The
   * error itself is at `offset + pos` there.
   */
  reasonIn(text: string, offset: number): string {
    return (
      this.reason +
      bracketHint(this.bracket, (pos) => {
        const { line, column } = getLineInfo(text, offset + pos);
        return `at line ${line}, column ${column + 1}`;
      })
    );
  }
}

function bracketHint(
  b: OpenBracket | undefined,
  at: (pos: number) => string,
): string {
  return b ? ` (missing "${b.closer}" for the "${b.open}" ${at(b.pos)})` : '';
}

/** `at column 4`, or `at line 2, column 4` in code over several lines. */
function columnOf(src: string, pos: number): string {
  const { line, column } = getLineInfo(src, pos);
  return LINE_BREAK_RE.test(src)
    ? `at line ${line}, column ${column + 1}`
    : `at column ${column + 1}`;
}

/** `at column 9: $name = ▶"Bob`: the place, and its line marked there. */
function where(src: string, pos: number): string {
  const { column } = getLineInfo(src, pos);
  const lineStart = pos - column;
  const after = src.slice(lineStart).search(LINE_BREAK_RE);
  const lineEnd = after < 0 ? src.length : lineStart + after;
  const from = Math.max(lineStart, pos - 30);
  const to = Math.min(lineEnd, pos + 30);
  const excerpt =
    (from > lineStart ? '…' : '') +
    src.slice(from, pos) +
    '▶' +
    src.slice(pos, to) +
    (to < lineEnd ? '…' : '');
  return `${columnOf(src, pos)}: ${excerpt.trim()}`;
}

/** The last element of `list`. */
const last = <T>(list: readonly T[]): T | undefined => list[list.length - 1];

const CLOSER: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '${': '}',
};

/**
 * Turn an acorn error into a `CodeSyntaxError`: name the token it stopped
 * at, and the bracket left open when that is the likely cause.
 */
function syntaxError(src: string, error: unknown): CodeSyntaxError {
  if (!(error instanceof SyntaxError) || !('pos' in error)) throw error;
  const pos = (error as SyntaxError & { pos: number }).pos;
  let reason = error.message.replace(/ \(\d+:\d+\)$/, '');
  const { open, token } = bracketsBefore(src, pos);
  const atEnd = pos >= src.length || token === '';
  let unclosed = false;
  if (reason === 'Unexpected token') {
    reason = atEnd ? 'Unexpected end of code' : `Unexpected "${token}"`;
    unclosed =
      !!open &&
      CLOSER[open.text] !== token &&
      (atEnd || [')', ']', '}', ';', '{'].includes(token));
  } else if (reason.startsWith('Unterminated template')) {
    // A backtick in an interpolation opens a template of its own: the `}`
    // ending the interpolation is missing (`${$name`)
    unclosed = open?.text === '${';
  }
  const bracket =
    unclosed && open
      ? { open: open.text, closer: CLOSER[open.text]!, pos: open.pos }
      : undefined;
  return new CodeSyntaxError(reason, src, pos, bracket);
}

/** The innermost bracket open at `pos`, and the token there. */
function bracketsBefore(
  src: string,
  pos: number,
): { open?: { text: string; pos: number }; token: string } {
  const stack: { text: string; pos: number }[] = [];
  for (const tok of tokens(src, 0, 'statements')) {
    if ('error' in tok) break;
    if (tok.start >= pos || tok.type === tt.eof) {
      return { open: last(stack), token: src.slice(tok.start, tok.end) };
    }
    const text = src.slice(tok.start, tok.end);
    if (text in CLOSER) stack.push({ text, pos: tok.start });
    else if (stack.length && CLOSER[last(stack)!.text] === text) stack.pop();
  }
  return { open: last(stack), token: src.charAt(pos) };
}

// ---------------------------------------------------------------------------
// Parsing: references, string text, errors
// ---------------------------------------------------------------------------

export interface VariableRef extends Span {
  sigil: Sigil;
  /** The name after the sigil. */
  name: string;
  /** A shorthand property (`{ $gold }`): its key is to be written out. */
  shorthand: boolean;
  /** Whether evaluating this occurrence reads the binding. */
  read: boolean;
  /** Whether this occurrence assigns or deletes the binding itself (not a member). */
  write: boolean;
}

export interface ParsedCode {
  /** The variable references, in source order. */
  refs: VariableRef[];
  /** The raw text of string literals and template literal pieces. */
  strings: string[];
}

/** A binding write (empty path), or a member write, with the entire target span. */
export interface CodeMutation extends Span {
  /** Null for an indirect target; null path segments are computed keys. */
  target: { sigil: Sigil; name: string; path: (string | null)[] } | null;
  /** Compound assignments and updates read the target as well as writing it. */
  read: boolean;
}

/** A reason declaration-time shapes alone cannot justify a missing-member advisory. */
export interface CodeShapeUncertainty extends Span {
  reason:
    | 'computed-write'
    | 'indirect-write'
    | 'prototype-write'
    | 'call'
    | 'escape'
    | 'dynamic-scope';
}

export interface CodeEffects {
  mutations: CodeMutation[];
  uncertain: CodeShapeUncertainty[];
}

function orderedEffects(effects: CodeEffects): CodeEffects {
  effects.mutations.sort((a, b) => a.start - b.start);
  effects.uncertain.sort((a, b) => a.start - b.start);
  return effects;
}

/**
 * Conservative shape effects, using the same grammar and target roles as
 * parseCode. Includes nested functions and unreachable branches; does not
 * attempt alias, call, control-flow or execution-order analysis.
 */
export function analyzeCodeEffects(
  src: string,
  goal: JsGoal = 'expression',
): CodeEffects {
  const effects: CodeEffects = { mutations: [], uncertain: [] };
  parseWithAst(src, goal, effects);
  return orderedEffects(effects);
}

/** One code piece; results retain this order and offsets into its code. */
export interface CodeEffectsSource {
  code: string;
  goal: JsGoal;
  /** Explicit widget-local context; omitted sources retain context-free behavior. */
  scope?: CodeEffectsScope;
}

/** Complete facts for a known local scope. Missing local names remain unknown. */
export interface CodeEffectsScope {
  /** Shared by pieces that execute in the same widget definition. */
  id: string;
  /** Only proven primitive parameters belong here; undefined means unknown. */
  locals: ReadonlyMap<string, FieldSchema | undefined>;
}

/** Complete static declarations for each supplied namespace. Missing maps
 * are unknown; missing names in a supplied map are initially unset.
 * Use parseDeclarations' schemas; undefined entries are unknown defaults.
 */
export type CodeShapeBindings = Partial<
  Record<Sigil, ReadonlyMap<string, FieldSchema | undefined>>
>;

/** Whole-story effects with narrowly proven harmless uncertainties removed.
 * Supply all executable code and complete static declaration maps. Unknown
 * effects still invalidate shape conclusions globally. No code is executed.
 */
export function analyzeCodeEffectsBatch(
  sources: readonly CodeEffectsSource[],
  bindings: CodeShapeBindings,
): CodeEffects[] {
  const parsed = sources.map(({ code, goal }) => {
    const effects: CodeEffects = { mutations: [], uncertain: [] };
    return { ...parseWithAst(code, goal, effects), effects };
  });
  const changed = new Set<string>();
  const bindingKey = (sigil: Sigil, name: string, index: number) =>
    sigil === '@' && sources[index]!.scope
      ? JSON.stringify([sources[index]!.scope!.id, name])
      : sigil + name;
  const unscopedLocals = new Set<string>();
  for (const [index, { effects }] of parsed.entries()) {
    for (const { target } of effects.mutations) {
      if (!target) continue;
      changed.add(bindingKey(target.sigil, target.name, index));
      if (target.sigil === '@' && !sources[index]!.scope)
        unscopedLocals.add(target.name);
    }
  }
  return parsed.map(({ ast }, i) => {
    const src = sources[i]!.code;
    const registration = harmlessMacroEffects(ast);
    const stableBinding = (node: AnyNode) => {
      if (node.type !== 'Identifier') return null;
      const ref = sigilOf(node, src);
      if (!ref || changed.has(bindingKey(ref[0], ref[1], i))) return null;
      if (ref[0] === '@' && sources[i]!.scope) {
        if (unscopedLocals.has(ref[1])) return null;
        return { type: sources[i]!.scope!.locals.get(ref[1])?.type };
      }
      const declarations = bindings[ref[0]];
      if (!declarations) return null;
      return {
        type: declarations.has(ref[1])
          ? declarations.get(ref[1])?.type
          : 'unset',
      };
    };
    const primitive = (node: AnyNode): boolean => {
      if (node.type === 'Literal')
        return (
          node.value === null ||
          ['string', 'number', 'boolean', 'bigint'].includes(typeof node.value)
        );
      const binding = stableBinding(node);
      return (
        !!binding &&
        ['string', 'number', 'boolean', 'null', 'unset'].includes(
          binding.type ?? '',
        )
      );
    };
    const harmlessCall = (node: AnyNode): boolean => {
      if (node.type !== 'CallExpression') return false;
      const callee = node.callee as AnyNode;
      if (callee.type !== 'MemberExpression') return false;
      const { root, path } = mutationTarget(callee, src);
      return (
        !!root &&
        path.length === 1 &&
        ['includes', 'indexOf', 'lastIndexOf'].includes(path[0] ?? '') &&
        stableBinding(callee.object as AnyNode)?.type === 'array' &&
        (node.arguments as AnyNode[]).every(primitive)
      );
    };
    const effects: CodeEffects = { mutations: [], uncertain: [] };
    // A safe call's callee is consumed, even when its result is assigned.
    const consumed = new Set<AnyNode>();
    walk(
      ast,
      src,
      { refs: [], strings: [] },
      false,
      false,
      'read',
      effects,
      (node, reason) => {
        if (
          (reason === 'call' || reason === 'escape') &&
          registration.has(node)
        )
          return true;
        if (reason === 'call' && harmlessCall(node)) {
          consumed.add(node.callee as AnyNode);
          return true;
        }
        return reason === 'escape' && (primitive(node) || consumed.has(node));
      },
    );
    return orderedEffects(effects);
  });
}

/** Prove a narrow registration subset without hiding arbitrary callback code. */
function harmlessMacroEffects(ast: AnyNode): Set<AnyNode> {
  const proven = new Set<AnyNode>();
  const record = (node: AnyNode | undefined) => {
    if (node?.type !== 'ObjectExpression') return;
    const fields = new Map<string, AnyNode>();
    for (const property of node.properties as AnyNode[]) {
      if (
        property.type !== 'Property' ||
        property.computed ||
        property.kind !== 'init'
      )
        return;
      const key = property.key as AnyNode;
      const name = key.type === 'Identifier' ? key.name : key.value;
      if (typeof name !== 'string' || name === '__proto__' || fields.has(name))
        return;
      fields.set(name, property.value as AnyNode);
    }
    return fields;
  };
  const literal = (node: AnyNode) =>
    node.type === 'Literal' &&
    (node.value === null ||
      ['string', 'number', 'boolean'].includes(typeof node.value));
  const data = (node: AnyNode, depth = 0): boolean => {
    if (depth > 32) return false;
    if (literal(node)) return true;
    if (node.type === 'ArrayExpression')
      return (node.elements as (AnyNode | null)[]).every(
        (value) => value !== null && data(value, depth + 1),
      );
    const fields = record(node);
    return (
      !!fields && [...fields.values()].every((value) => data(value, depth + 1))
    );
  };
  const member = (node: AnyNode, object: string, property: string): boolean =>
    node.type === 'MemberExpression' &&
    !node.computed &&
    !node.optional &&
    (node.object as AnyNode).type === 'Identifier' &&
    (node.object as AnyNode).name === object &&
    (node.property as AnyNode).name === property;
  const check = (statement: AnyNode, loopName?: string) => {
    if (statement.type !== 'ExpressionStatement') return;
    const call = statement.expression as AnyNode;
    if (call.type !== 'CallExpression' || call.optional) return;
    const callee = call.callee as AnyNode;
    if (!member(callee, 'Story', 'defineMacro')) return;
    const args = call.arguments as AnyNode[];
    if (args.length !== 1) return;
    const fields = record(args[0]);
    const name = fields?.get('name');
    if (
      !fields ||
      !name ||
      (!(name.type === 'Literal' && typeof name.value === 'string') &&
        !(loopName && name.type === 'Identifier' && name.name === loopName))
    )
      return;
    const parameters = fields.get('parameters');
    if (parameters && parameters.type !== 'ArrayExpression') return;
    const primitiveArgs = new Set<string>();
    for (const parameter of (parameters?.elements ?? []) as AnyNode[]) {
      const definition = record(parameter);
      const paramName = definition?.get('name');
      const type = definition?.get('type');
      if (
        !definition ||
        !paramName ||
        paramName.type !== 'Literal' ||
        typeof paramName.value !== 'string' ||
        paramName.value === '__proto__' ||
        type?.type !== 'Literal' ||
        !['string', 'text', 'number', 'delay', 'flag', 'separator'].includes(
          type.value as string,
        ) ||
        primitiveArgs.has(paramName.value) ||
        !data(parameter)
      )
        return;
      primitiveArgs.add(paramName.value);
    }
    const reads = new Set<AnyNode>();
    const callback = (fn: AnyNode): boolean => {
      if (
        !['FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type) ||
        fn.async ||
        fn.generator
      )
        return false;
      const params = fn.params as AnyNode[];
      if (params.some((param) => param.type !== 'Identifier')) return false;
      const context = params[1]?.name;
      let value = fn.body as AnyNode;
      if (value.type === 'BlockStatement') {
        const body = value.body as AnyNode[];
        if (
          body.length !== 1 ||
          body[0]?.type !== 'ReturnStatement' ||
          !body[0].argument
        )
          return false;
        value = body[0].argument as AnyNode;
      }
      const pending = [value];
      while (pending.length) {
        const node = pending.pop()!;
        if (literal(node)) continue;
        if (
          node.type === 'BinaryExpression' ||
          node.type === 'LogicalExpression'
        ) {
          // Every operand must be primitive, so coercion cannot invoke author code.
          if (['in', 'instanceof'].includes(node.operator as string))
            return false;
          pending.push(node.left as AnyNode, node.right as AnyNode);
        } else if (
          node.type === 'MemberExpression' &&
          !node.computed &&
          !node.optional
        ) {
          const object = node.object as AnyNode;
          if (
            !context ||
            !primitiveArgs.has((node.property as AnyNode).name as string) ||
            !member(object, context as string, 'args')
          )
            return false;
          reads.add(node);
        } else return false;
      }
      return true;
    };
    if (!fields.has('render')) return;
    for (const [key, value] of fields) {
      if (key === 'name') continue;
      if (key === 'render' || key === 'text') {
        if (!callback(value)) return;
      } else if (!data(value)) return;
    }
    proven.add(call);
    for (const read of reads) proven.add(read);
  };
  // Restrict proof to global registrations. A callback's Story parameter or
  // a shadowed loop binding must not be confused with the runtime API.
  for (const statement of (ast.type === 'Program'
    ? ast.body
    : []) as AnyNode[]) {
    check(statement);
    if (statement.type !== 'ForOfStatement' || statement.await) continue;
    const left = statement.left as AnyNode;
    const right = statement.right as AnyNode;
    if (
      left.type !== 'VariableDeclaration' ||
      left.kind !== 'const' ||
      right.type !== 'ArrayExpression' ||
      !(right.elements as (AnyNode | null)[]).every(
        (node) => node?.type === 'Literal' && typeof node.value === 'string',
      )
    )
      continue;
    const declarations = left.declarations as AnyNode[];
    const id = declarations[0]?.id as AnyNode | undefined;
    if (declarations.length !== 1 || id?.type !== 'Identifier') continue;
    const body = statement.body as AnyNode;
    const statements =
      body.type === 'BlockStatement' ? (body.body as AnyNode[]) : [body];
    if (statements.length === 1) check(statements[0]!, id.name as string);
  }
  return proven;
}

/**
 * Parse `src` as `goal`, and find its variable references and string text.
 * Throws a `CodeSyntaxError` for code that is not well-formed, and for a
 * sigil variable declared (`let _x`) or used as a property name (`a.@x`).
 */
export function parseCode(
  src: string,
  goal: JsGoal = 'expression',
): ParsedCode {
  return parseWithAst(src, goal).out;
}

/** What parseCode finds in `src`, and the syntax tree it is in. */
function parseWithAst(
  src: string,
  goal: JsGoal,
  effects?: CodeEffects,
): { out: ParsedCode; ast: AnyNode } {
  const ast = parseAst(src, goal);
  const out: ParsedCode = { refs: [], strings: [] };
  walk(ast, src, out, false, false, 'read', effects);
  out.refs.sort((a, b) => a.start - b.start);
  return { out, ast };
}

/** The variable at the root of a reference path, and whether it has members. */
export interface ReferencePath {
  sigil: Sigil;
  name: string;
  /** The path goes on past the variable (`$a.b`, `$a["b"]`, `$a[i]`). */
  nested: boolean;
}

/**
 * Read `src` as a reference path: a variable with any number of `.name` and
 * `[expression]` members after it (`$data["field"]`, `@list[_i].x`), and
 * nothing else. Returns null for any other code (`$a + 1`, `$a.b()`, `$a,
 * $b`, `$a = 1`), and throws a `CodeSyntaxError` for code that is not
 * well-formed.
 */
export function parseReferencePath(src: string): ReferencePath | null {
  const { ast } = parseWithAst(src, 'expression');
  // `$a?.b` is a chain expression around the members
  let node: AnyNode =
    ast.type === 'ChainExpression' ? (ast.expression as AnyNode) : ast;
  let nested = false;
  while (node.type === 'MemberExpression') {
    node = node.object as AnyNode;
    nested = true;
  }
  if (node.type !== 'Identifier') return null;
  const sigil = sigilOf(node, src);
  // Parentheses around the variable or a member (`($a).b`) are not part of
  // a path as written
  if (!sigil || node.start !== 0) return null;
  return { sigil: sigil[0], name: sigil[1], nested };
}

/** Decode one dot-member identifier, including keywords and Unicode names. */
export function parseMemberIdentifier(src: string): string | null {
  const { ast } = parseWithAst(`x.${src}`, 'expression');
  if (ast.type !== 'MemberExpression' || ast.computed) return null;
  const object = ast.object as AnyNode;
  const property = ast.property as AnyNode;
  if (
    object.type !== 'Identifier' ||
    object.start !== 0 ||
    object.end !== 1 ||
    property.type !== 'Identifier' ||
    property.start !== 2 ||
    property.end !== src.length + 2
  )
    return null;
  return property.name as string;
}

/** Read the contiguous dot members after a variable, keeping decoded names. */
export function readMemberPath(
  src: string,
  end: number,
): { path: string[]; end: number } {
  const path: string[] = [];
  const p = tokenizerAt(src, end, 'expression', { afterOperand: true });
  try {
    for (;;) {
      p.nextToken();
      if (p.type !== tt.dot || p.start !== end) break;
      const dotEnd = p.end;
      p.nextToken();
      if (p.start !== dotEnd || (p.type !== tt.name && !p.type.keyword)) break;
      // Field schemas cover the runtime's word-character path names.
      if (!/^\w+$/.test(String(p.value))) break;
      path.push(String(p.value));
      end = p.end;
    }
  } catch (error) {
    // Reference collection also reads incomplete authoring input.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { path, end };
}

/** Parse `src` as `goal`, using the parser's context for `%name`. */
function parseAst(src: string, goal: JsGoal): AnyNode {
  try {
    const p = tokenizerAt(src, 0, goal) as ParserState & {
      parse(): AnyNode;
    };
    if (goal === 'statements') return p.parse();
    // As acorn's parseExpressionAt, and then the code must end
    p.nextToken();
    const ast = p.parseExpression();
    if (p.type !== tt.eof) {
      throw Object.assign(new SyntaxError('Unexpected token'), {
        pos: p.start,
      });
    }
    return ast;
  } catch (error) {
    throw syntaxError(src, error);
  }
}

interface AnyNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as AnyNode).type === 'string';

const NAMESPACE_NAME: Record<Sigil, string> = {
  $: 'story',
  _: 'temporary',
  '@': 'local',
  '%': 'transient',
};

/** The sigil and name of a sigil identifier, as written. */
function sigilOf(node: AnyNode, src: string): [Sigil, string] | null {
  const name = node.name as string;
  const c = src.charAt(node.start);
  if (c !== name.charAt(0)) return null; // written with an escape
  if (c === '@' || c === '%') return [c, name.slice(1)];
  if ((c === '$' || c === '_') && SIGIL_IDENT_RE.test(name)) {
    return [c, name.slice(1)];
  }
  return null;
}

/** A property or member name: never a reference, and never `@x`/`%x`. */
function propertyName(node: unknown, src: string): void {
  if (!isNode(node) || node.type !== 'Identifier') return;
  const c = src.charAt(node.start);
  if (c === '@' || c === '%') {
    throw new CodeSyntaxError(
      `"${node.name as string}" can't be a property name`,
      src,
      node.start,
    );
  }
}

/** Keep static member keys decoded; an arbitrary computed key stays unknown. */
function mutationTarget(
  node: AnyNode,
  src: string,
): { root: [Sigil, string] | null; path: (string | null)[] } {
  const path: (string | null)[] = [];
  while (node.type === 'MemberExpression') {
    const property = node.property as AnyNode;
    path.push(
      !node.computed && property.type === 'Identifier'
        ? (property.name as string)
        : property.type === 'Literal' &&
            ['string', 'number'].includes(typeof property.value)
          ? String(property.value)
          : null,
    );
    node = node.object as AnyNode;
  }
  const sigil = node.type === 'Identifier' ? sigilOf(node, src) : null;
  return { root: sigil, path: path.reverse() };
}

/**
 * Collect the references and string text under `node`. `binding`: the
 * identifiers here are declared (a `let`, a parameter), where a sigil
 * variable can't be. `shorthand`: the node is a shorthand property's value.
 */
function walk(
  root: unknown,
  src: string,
  out: ParsedCode,
  binding: boolean,
  shorthand: boolean,
  access: 'read' | 'write' | 'readwrite' = 'read',
  effects?: CodeEffects,
  ignoreUncertainty?: (
    node: AnyNode,
    reason: CodeShapeUncertainty['reason'],
  ) => boolean,
): void {
  type Visit = [unknown, boolean, boolean, typeof access, boolean, boolean];
  const pending: Visit[] = [[root, binding, shorthand, access, false, false]];
  while (pending.length) {
    const [node, bind, short, role, memberObject, escapes] = pending.pop()!;
    const children: Visit[] = [];
    visit(node, bind, short, role, memberObject, escapes, children);
    // Reverse only the work stack, retaining reference/string and error order.
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
  }

  function visit(
    node: unknown,
    binding: boolean,
    shorthand: boolean,
    access: Visit[3],
    memberObject: boolean,
    escapes: boolean,
    children: Visit[],
  ): void {
    if (Array.isArray(node)) {
      for (const n of node)
        children.push([n, binding, false, access, false, escapes]);
      return;
    }
    if (!isNode(node)) return;
    const sub = (
      child: unknown,
      bind = false,
      short = false,
      role: typeof access = 'read',
      member = false,
      escape = escapes,
    ) => {
      children.push([child, bind, short, role, member, escape]);
    };
    const uncertain = (reason: CodeShapeUncertainty['reason']) => {
      if (!ignoreUncertainty?.(node, reason))
        effects?.uncertain.push({ start: node.start, end: node.end, reason });
    };
    if (effects) {
      if (
        [
          'CallExpression',
          'NewExpression',
          'TaggedTemplateExpression',
        ].includes(node.type)
      )
        uncertain('call');
      if (node.type === 'WithStatement') uncertain('dynamic-scope');
      if (escapes && node.type === 'ThisExpression') uncertain('escape');
    }
    switch (node.type) {
      case 'Identifier': {
        const sigil = sigilOf(node, src);
        if (!sigil) {
          if (
            effects &&
            escapes &&
            !binding &&
            !memberObject &&
            access === 'read'
          )
            uncertain('escape');
          return;
        }
        if (binding) {
          throw new CodeSyntaxError(
            `"${node.name as string}" is a ${NAMESPACE_NAME[sigil[0]]} variable and can't be declared`,
            src,
            node.start,
          );
        }
        out.refs.push({
          sigil: sigil[0],
          name: sigil[1],
          start: node.start,
          end: node.end,
          shorthand,
          read: access !== 'write',
          write: access !== 'read',
        });
        if (effects) {
          if (access !== 'read') {
            effects.mutations.push({
              start: node.start,
              end: node.end,
              target: { sigil: sigil[0], name: sigil[1], path: [] },
              read: access !== 'write',
            });
          } else if (!memberObject) {
            // A bare value may escape into an alias or foreign code. Without
            // data flow, do not claim its declaration fixes its later shape.
            uncertain('escape');
          }
        }
        return;
      }
      case 'Literal':
        if (typeof node.value === 'string') {
          out.strings.push(src.slice(node.start + 1, node.end - 1));
        }
        return;
      case 'TemplateElement':
        out.strings.push((node.value as { raw: string }).raw);
        return;
      case 'ChainExpression':
        // Optional chaining can wrap a delete target. Keep its write role
        // so the member records the mutation and any shape uncertainty.
        sub(node.expression, binding, shorthand, access, memberObject);
        return;
      case 'MemberExpression':
        if (effects && escapes && !memberObject && access === 'read')
          uncertain('escape');
        if (effects && !binding && access !== 'read') {
          const { root, path } = mutationTarget(node, src);
          const target = root ? { sigil: root[0], name: root[1], path } : null;
          effects.mutations.push({
            start: node.start,
            end: node.end,
            target,
            read: access !== 'write',
          });
          if (!target) uncertain('indirect-write');
          if (path.includes(null)) uncertain('computed-write');
          if (path.some((key) => key === 'prototype' || key === '__proto__'))
            uncertain('prototype-write');
        }
        sub(node.object, false, false, 'read', true);
        if (node.computed) sub(node.property);
        else propertyName(node.property, src);
        return;
      case 'Property':
        if (node.computed) sub(node.key);
        else if (!node.shorthand) propertyName(node.key, src);
        if (node.shorthand) {
          const value = node.value as AnyNode;
          if (value.type === 'AssignmentPattern') {
            sub(value.left, binding, true, access);
            sub(value.right, false, false, 'read', false, true);
          } else {
            sub(value, binding, true, access);
          }
        } else {
          sub(node.value, binding, false, access);
        }
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) sub(node.key);
        else propertyName(node.key, src);
        sub(
          node.value,
          false,
          false,
          'read',
          false,
          node.type === 'PropertyDefinition' || escapes,
        );
        return;
      case 'LabeledStatement':
        sub(node.body);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'PrivateIdentifier':
        return;
      case 'VariableDeclarator':
        sub(node.id, true);
        sub(node.init, false, false, 'read', false, true);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        sub(node.id, true);
        for (const p of node.params as unknown[]) sub(p, true);
        sub(node.body);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression':
        sub(node.id, true);
        sub(node.superClass);
        sub(node.body);
        return;
      case 'CatchClause':
        sub(node.param, true);
        sub(node.body);
        return;
      case 'AssignmentExpression':
        sub(
          node.left,
          false,
          false,
          node.operator === '=' ? 'write' : 'readwrite',
        );
        sub(node.right, false, false, 'read', false, true);
        return;
      case 'ReturnStatement':
      case 'ThrowStatement':
      case 'YieldExpression':
        sub(node.argument, false, false, 'read', false, true);
        return;
      case 'UnaryExpression':
        sub(
          node.argument,
          false,
          false,
          node.operator === 'delete' ? 'write' : 'read',
        );
        return;
      case 'UpdateExpression':
        sub(node.argument, false, false, 'readwrite');
        return;
      case 'ForInStatement':
      case 'ForOfStatement':
        sub(node.left, false, false, 'write');
        sub(node.right, false, false, 'read', false, true);
        sub(node.body);
        return;
      case 'AssignmentPattern':
        sub(node.left, binding, false, access);
        sub(node.right, false, false, 'read', false, true);
        return;
      case 'ObjectPattern':
      case 'ArrayPattern':
      case 'RestElement':
        for (const key of ['properties', 'elements', 'argument']) {
          sub(node[key], binding, false, access);
        }
        return;
      default:
        for (const key in node) {
          if (key === 'type' || key === 'start' || key === 'end') continue;
          const v = node[key];
          if (typeof v === 'object' && v !== null) sub(v);
        }
    }
  }
}

// ---------------------------------------------------------------------------
// Where code in markup ends
// ---------------------------------------------------------------------------

export interface FindCodeEndOptions {
  /** What the code is (default `expression`). */
  goal?: JsGoal;
  /** End the code at a `{` in code, at any depth, for which this holds. */
  stop?: (index: number) => boolean;
  /**
   * Called when a line appended to `src` (text after a line break) could
   * change the result: there is no end because the code runs to the end of
   * `src` (an open bracket, comment, string or template literal), or the
   * end was found by reading a template literal that runs to the end as
   * closed early (see above). Not called when the code before the end
   * can't be JavaScript.
   */
  onRunOut?: () => void;
}

/** The rest of a word, after a number (`2s`). */
const WORD_RE = /[\p{ID_Continue}$.]*/uy;
/** The flags after a regex literal, whatever they are. */
const FLAGS_RE = /[\p{ID_Continue}$]*/uy;

/** Words a string may follow with no space between (`of'x'`, `get"y"`). */
const WORDS_BEFORE_STRING = new Set(['of', 'get', 'set', 'static', 'async']);

/**
 * Find where the code starting at `start` ends, reading it as JavaScript:
 * braces, quotes and backticks inside literals and comments don't count.
 *
 * Without `stop`, the code ends at the first `}` in code outside the
 * brackets it opened (the `}` closing a `{…}` around it); with `stop`, at
 * the first `{` in code, at any depth, for which `stop` holds. Returns the
 * index of that `}` or `{`.
 *
 * A backtick inside a `${…}` that the code never closes is read as closing
 * the template literal around it, once (`{set $s = \`Hi ${$name\`}` ends
 * at its last `}`), so the error is reported in the block the author wrote.
 *
 * Returns -1 when there is no such end, or when the code before it can't be
 * JavaScript: an unterminated string, regex literal or comment, or a quote
 * directly after a word (`don't`). Callers fall back to a more lenient
 * reading there, so text that only looks like code is not swallowed by an
 * apostrophe or a stray quote. Characters no JavaScript has (a lone `@`,
 * `→`) are skipped, a number with a unit (`2s`) is one word, and a quoted
 * string may span lines, as quoted macro labels may: the parse reports
 * what in it is no JavaScript.
 */
export function findCodeEnd(
  src: string,
  start: number,
  { goal = 'expression', stop, onRunOut }: FindCodeEndOptions = {},
): number {
  let verifyStop = false;
  const end = scanCodeEnd(src, start, goal, stop, onRunOut, () => {
    verifyStop = true;
  });
  if (end < 0 || verifyStop) {
    const parsed = parsedCodeEnd(src, start, goal, stop);
    // A syntax error on a nested closer can look like the parser's end.
    // Keep the scanned boundary if verification only finds an earlier brace.
    if (parsed >= 0 && (stop || parsed >= end)) return parsed;
  }
  return end;
}

/**
 * Where the code from `start` ends, as the parser finds it: the `}` it
 * stops at (or the `{` matching `stop`), or -1. The token scan of
 * `findCodeEnd` guesses whether a `/` opens a regex from the tokens before
 * it, and class fields inside template literals can mislead it. The parser
 * knows the context. Asked when the scan finds no end or a brace that might
 * still be template text.
 */
export function parsedCodeEnd(
  src: string,
  start: number,
  goal: JsGoal,
  stop?: (index: number) => boolean,
): number {
  const p = tokenizerAt(src, start, goal) as ParserState & {
    parse(): unknown;
  };
  const stopped = {};
  let stoppedAt = -1;
  if (stop) {
    const nextToken = p.nextToken;
    p.nextToken = () => {
      nextToken.call(p);
      if (p.type === tt.braceL && stop(p.start)) {
        stoppedAt = p.start;
        throw stopped;
      }
    };
  }
  try {
    if (goal === 'statements') {
      p.parse();
    } else {
      p.nextToken();
      p.parseExpression();
      if (!stop && p.type === tt.braceR) return p.start;
    }
  } catch (error) {
    if (error === stopped) return stoppedAt;
    const pos = (error as { pos?: number }).pos ?? -1;
    if (!stop && src.charAt(pos) === '}') return pos;
  }
  return -1;
}

/** `findCodeEnd` by the tokens: see there. */
function scanCodeEnd(
  src: string,
  start: number,
  goal: JsGoal,
  stop: ((index: number) => boolean) | undefined,
  onRunOut: (() => void) | undefined,
  onTemplateStop: () => void,
): number {
  /** No end: the code runs to the end of `src`. */
  const ranOut = () => {
    onRunOut?.();
    return -1;
  };
  const stack: string[] = [];
  let prevEnd = -1;
  let prevWord = false;
  let from = start;
  let afterOperand = false;
  let templateSlip = false;
  let interpolated = false;
  for (;;) {
    let resumeAt = -1;
    for (const tok of tokens(src, from, goal, { afterOperand })) {
      if ('error' in tok) {
        const { message } = tok.error;
        // In a template literal, a fresh tokenizer would lose its place
        const inTemplate = stack.includes('${');
        if (!/^Unterminated/.test(message) && !inTemplate) {
          // Something no JavaScript has (a lone `@`, `#`, a bad regex flag):
          // on after its first character, as after an operator
          resumeAt = Math.max(tok.pos, from) + 1;
          afterOperand = false;
          if (resumeAt >= src.length) return ranOut();
          break;
        }
        const k = stack.lastIndexOf('${');
        const unclosed = /^Unterminated template/.test(message);
        // One such slip per block: more is no code an author meant. (A raw
        // body that is no code ends at its first closer.)
        if (!unclosed || k < 0 || templateSlip || stop) {
          // An unterminated literal runs to the end, and a line after it
          // could close it; not so a regex literal, which ends at the line
          // break, or a quote after a word (`don't`), which is no string
          const toEnd =
            /^Unterminated/.test(message) &&
            !/^Unterminated regular/.test(message) &&
            !(
              /^Unterminated string/.test(message) &&
              prevWord &&
              tok.pos === prevEnd
            );
          return toEnd ? ranOut() : -1;
        }
        // The template's text starts just past the backtick that opened it.
        // It ran to the end: a backtick appended would close it instead.
        onRunOut?.();
        templateSlip = true;
        stack.length = k;
        resumeAt = tok.pos;
        afterOperand = true;
        break;
      }
      if (tok.restarted && stack.includes('${')) return -1;
      const t = tok.type;
      if (t === tt.eof) return ranOut();
      if (t === tt.string && prevWord && tok.start === prevEnd) return -1;
      prevWord =
        (t === tt.name && !WORDS_BEFORE_STRING.has(tok.value as string)) ||
        t === tt.num;
      prevEnd = tok.end;
      if (t === tt.braceL) {
        if (stop?.(tok.start)) {
          // A misleading keyword can leave the tokenizer's template
          // context early. Let the parser verify this possible stop once.
          if (interpolated) onTemplateStop();
          return tok.start;
        }
        stack.push('{');
      } else if (t === tt.dollarBraceL) {
        interpolated = true;
        stack.push('${');
      } else if (t === tt.parenL) stack.push('(');
      else if (t === tt.bracketL) stack.push('[');
      else if (t === tt.parenR || t === tt.bracketR) {
        if (last(stack) === (t === tt.parenR ? '(' : '[')) stack.pop();
      } else if (t === tt.braceR) {
        const k = Math.max(stack.lastIndexOf('{'), stack.lastIndexOf('${'));
        if (k >= 0) stack.length = k;
        else if (!stop) {
          if (interpolated) onTemplateStop();
          return tok.start;
        }
      }
    }
    from = resumeAt;
    prevWord = false;
  }
}

interface Tok {
  /** Tokenizer expected an operand before this token. */
  operand?: boolean;
  type: TokenType;
  start: number;
  end: number;
  value: unknown;
  /**
   * Read past an error, by a fresh tokenizer after it: one that knows
   * nothing of the template literals around it.
   */
  restarted?: boolean;
}

/**
 * acorn's tokens from `start` on, up to and including `eof`, or up to an
 * error it raises (`pos` is where). A quoted string with a line break in it
 * is one string token: quoted macro labels may span lines, though no
 * JavaScript string does.
 */
function* tokens(
  src: string,
  start: number,
  goal: JsGoal,
  options: TokenizerOptions = {},
): Generator<Tok | { error: Error; pos: number }> {
  let p = tokenizerAt(src, start, goal, options);
  for (;;) {
    try {
      p.nextToken();
    } catch (error) {
      const pos = Math.min(
        (error as { pos?: number }).pos ?? p.pos,
        src.length,
      );
      const message = (error as Error).message;
      /** Go on after `[from, end)`, read as an operand of `type`. */
      const operand = (type: TokenType, from: number, end: number) => {
        p = tokenizerAt(src, end, 'statements', {
          onComment: options.onComment,
          afterOperand: true,
        });
        return { type, start: from, end, value: undefined, restarted: true };
      };
      const first = src.charAt(p.start);
      const unterminated = /^Unterminated/.test(message);
      if (/^Unterminated string/.test(message)) {
        const { end, closed } = scanStringLiteral(src, pos);
        if (closed) {
          yield operand(tt.string, pos, end);
          continue;
        }
      } else if (
        !unterminated &&
        p.start <= pos &&
        (first === '"' || first === "'")
      ) {
        // A string with an escape no JavaScript has (`"\x"`): one string
        const { end, closed } = scanStringLiteral(src, p.start);
        if (closed) {
          yield operand(tt.string, p.start, end);
          continue;
        }
      } else if (!unterminated && p.start <= pos && first === '/') {
        // A regex with flags no JavaScript has (`/a/gb`): one regex
        const end = regexEnd(src, p.start);
        if (end > 0) {
          yield operand(tt.regexp, p.start, end);
          continue;
        }
      } else if (
        !unterminated &&
        p.start <= pos &&
        /[\d.]/.test(first) &&
        /\d/.test(src.slice(p.start, p.start + 2))
      ) {
        // A number with a unit (`2s`, `5ms`), as macro arguments have them,
        // or some other word starting with a digit (`0_$`): one word
        WORD_RE.lastIndex = p.start;
        WORD_RE.test(src);
        yield operand(tt.num, p.start, WORD_RE.lastIndex);
        continue;
      }
      yield { error: error as Error, pos };
      return;
    }
    yield {
      type: p.type,
      start: p.start,
      end: p.end,
      value: p.value,
      operand: p.operandHere,
    };
    if (p.type === tt.eof) return;
  }
}

// ---------------------------------------------------------------------------
// Lenient token walk
// ---------------------------------------------------------------------------

/**
 * Walk `src`, reporting code characters, literal text and variable
 * references to `handlers` in source order, every character exactly once.
 * Text acorn can't tokenize is read leniently: an unterminated literal runs
 * to the end, and a character no JavaScript has is code. Returns
 * `src.length`.
 */
export function lexJs(
  src: string,
  handlers: JsLexHandlers,
  goal: JsGoal = 'expression',
): number {
  return walkTokens(src, 0, handlers, 0, goal, false);
}

/**
 * Lex the template literal opening at `start` (a backtick) as `lexJs` does,
 * its interpolations one nesting level deeper. Returns the index just past
 * its closing backtick, or `src.length` if it is unterminated.
 */
export function lexTemplate(
  src: string,
  start: number,
  handlers: JsLexHandlers = {},
  nesting = 0,
): number {
  return walkTokens(src, start, handlers, nesting, 'expression', true);
}

function walkTokens(
  src: string,
  from: number,
  handlers: JsLexHandlers,
  nesting: number,
  goal: JsGoal,
  oneTemplate: boolean,
): number {
  const comments: [number, number][] = [];
  const onComment = (_block: boolean, _text: string, s: number, e: number) => {
    comments.push([s, e]);
  };
  const code = (a: number, b: number) => {
    for (let i = a; i < b; i++) handlers.code?.(src.charAt(i), i, nesting);
  };
  const literal = (a: number, b: number) => {
    if (b > a) handlers.literal?.(src.slice(a, b), a, nesting);
  };
  /** Spaces and comments between tokens. */
  const gap = (a: number, b: number) => {
    for (const [s, e] of comments) {
      if (e <= a || s >= b) continue;
      code(a, s);
      literal(s, e);
      a = e;
    }
    comments.length = 0;
    code(a, b);
  };
  /** Open brackets; `${` stands for a template interpolation. */
  const stack: string[] = [];
  let templates = 0;
  let gen = tokens(src, from, goal, { onComment });
  let pos = from;
  let prev: TokenType | undefined;
  for (;;) {
    const tok = gen.next().value!;
    if ('error' in tok) {
      const at = Math.max(pos, tok.pos);
      gap(pos, at);
      if (at >= src.length) return src.length;
      if (/^Unterminated/.test(tok.error.message)) {
        literal(at, src.length);
        return src.length;
      }
      // A character no JavaScript has: code, and on after it
      code(at, at + 1);
      pos = at + 1;
      gen = tokens(src, pos, goal, { onComment });
      prev = undefined;
      continue;
    }
    const t = tok.type;
    if (t === tt.eof) {
      gap(pos, src.length);
      return src.length;
    }
    gap(pos, tok.start);
    if (t === tt.name) {
      const sigil = sigilAt(src, tok.start, tok.value as string);
      const property =
        prev === tt.dot ||
        prev === tt.questionDot ||
        ((sigil === '$' || sigil === '_') && keyPosition(src, tok.end, prev));
      if (sigil && !property) {
        handlers.variable?.(
          sigil,
          (tok.value as string).slice(1),
          tok.start,
          nesting,
          tok.end,
        );
      } else code(tok.start, tok.end);
    } else if (
      t === tt.string ||
      t === tt.regexp ||
      t === tt.template ||
      t === tt.invalidTemplate
    ) {
      literal(tok.start, tok.end);
    } else if (t === tt.backQuote) {
      literal(tok.start, tok.end);
      // acorn reads a (maybe empty) text piece before each closing backtick
      if (prev === tt.template || prev === tt.invalidTemplate) {
        templates--;
        if (oneTemplate && templates === 0) return tok.end;
      } else {
        templates++;
      }
    } else if (t === tt.dollarBraceL) {
      literal(tok.start, tok.end);
      stack.push('${');
      nesting++;
    } else if (t === tt.braceR && last(stack) === '${') {
      stack.pop();
      nesting--;
      literal(tok.start, tok.end);
    } else {
      if (t === tt.braceL || t === tt.parenL || t === tt.bracketL) {
        stack.push(src.charAt(tok.start));
      } else if (t === tt.braceR || t === tt.parenR || t === tt.bracketR) {
        if (stack.length && last(stack) !== '${') stack.pop();
      }
      code(tok.start, tok.end);
    }
    prev = t;
    pos = tok.end;
  }
}

/** The sigil of the name token `value` at `start`, if it is a reference. */
function sigilAt(src: string, start: number, value: string): Sigil | null {
  const c = src.charAt(start);
  if ((c === '@' || c === '%') && value.charAt(0) === c) return c;
  if ((c === '$' || c === '_') && SIGIL_IDENT_RE.test(value)) return c;
  return null;
}

/** A key in an object literal: after `{` or `,`, before `:` or `(`. */
function keyPosition(
  src: string,
  end: number,
  prev: TokenType | undefined,
): boolean {
  if (prev !== tt.braceL && prev !== tt.comma) return false;
  const next = /\S/g;
  next.lastIndex = end;
  const c = next.exec(src)?.[0];
  return c === ':' || c === '(';
}

/**
 * Index just past the regex literal (and its flags, whatever they are)
 * opening at `start`, or -1 when no `/` on its line closes it.
 */
function regexEnd(src: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < src.length; i++) {
    const c = src.charAt(i);
    if (LINE_BREAK_RE.test(c)) return -1;
    if (c === '\\') i++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      FLAGS_RE.lastIndex = i + 1;
      FLAGS_RE.test(src);
      return FLAGS_RE.lastIndex;
    }
  }
  return -1;
}

/**
 * The value of `src` when it is exactly one `"…"` or `'…'` string literal,
 * as JavaScript reads it (`"\u0048all"` is `Hall`, `"\1"` is U+0001 in
 * the non-strict code passages run), otherwise `null`: other code, or a
 * literal that is not well-formed (`"\u{110000}"`).
 */
export function stringLiteralValue(src: string): string | null {
  if (src[0] !== '"' && src[0] !== "'") return null;
  try {
    const p = tokenizerAt(src, 0, 'expression');
    p.nextToken();
    return p.type === tt.string && p.end === src.length
      ? (p.value as string)
      : null;
  } catch {
    return null;
  }
}

/**
 * Scan the `"…"` or `'…'` string literal opening at `start`. `end` is the
 * index just past its closing quote, or `src.length` when it is unterminated
 * (`closed` false). A backslash escapes the character after it, so a quote
 * after an even run of backslashes closes the string and one after an odd
 * run does not. Line breaks don't end it: quoted macro labels may span lines.
 */
export function scanStringLiteral(
  src: string,
  start: number,
): { end: number; closed: boolean } {
  const quote = src.charAt(start);
  let i = start + 1;
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === '\\') i += 2;
    else if (c === quote) return { end: i + 1, closed: true };
    else i++;
  }
  return { end: src.length, closed: false };
}

/** Identifier replacement boundaries in decoded code (UTF-16). */
export interface CompletionIdentifier extends Span {
  kind: 'root' | 'member';
  /** Decoded name, excluding a root's sigil. */
  name: string;
  /** Start of the preceding `.` or `?.`, for bracket-access edits. */
  dotStart?: number;
}

/** Read completion boundaries with the same tokenizer as runtime code. */
export function completionIdentifier(
  source: string,
  cursor: number,
  goal: JsGoal = 'expression',
): CompletionIdentifier | undefined {
  let previous: Tok | undefined;
  for (const token of tokens(source, 0, goal)) {
    if ('error' in token) {
      // A bare local sigil is temporarily invalid JavaScript while typing.
      if (source[token.pos] === '@' && cursor === token.pos + 1)
        return { kind: 'root', name: '', start: token.pos, end: cursor };
      return;
    }
    const member =
      previous && isMemberDot(previous.type) ? previous : undefined;
    if (token.start <= cursor && cursor <= token.end) {
      if (member && (token.type === tt.name || token.type.keyword)) {
        return {
          kind: 'member',
          name: token.value as string,
          start: token.start,
          end: token.end,
          dotStart: member.start,
        };
      }
      if (token.type === tt.name && !member) {
        const value = token.value as string;
        const sigil = sigilAt(source, token.start, value);
        if (
          (sigil || value === '$' || value === '_') &&
          !keyPosition(source, token.end, previous?.type)
        )
          return {
            kind: 'root',
            name: value.slice(1),
            start: token.start,
            end: token.end,
          };
      }
      if (
        token.type === tt.modulo &&
        source.slice(token.start, token.end) === '%' &&
        cursor === token.end &&
        token.operand
      )
        return { kind: 'root', name: '', start: token.start, end: token.end };
    }
    if (isMemberDot(token.type) && token.end === cursor) {
      // Prefer a following identifier's entire suffix, even at its start.
      previous = token;
      continue;
    }
    if (member && member.end === cursor && token.start >= cursor)
      return {
        kind: 'member',
        name: '',
        start: cursor,
        end: cursor,
        dotStart: member.start,
      };
    if (token.start > cursor || token.type === tt.eof) return;
    previous = token;
  }
  return undefined;
}
