/**
 * The passage AST (built by parse.ts), and the registry of block macros:
 * those whose body the parser nests up to their `{/name}`.
 */
import { withSelectors, type Selectors, type VariableScope } from './tokens';
import type { PairedBranch, PairedNode } from './pair';
import { NameSet } from '../utils/macro-names';
import { getMacro, getMacroParameters } from '../registry';
import { invalidateParsedMarkup } from './parse-generation';

export interface TextNode {
  type: 'text';
  value: string;
  /** A closed HTML comment: markdown drops it, and so does raw rendering. */
  comment?: true;
}

export interface VariableNode extends Selectors {
  type: 'variable';
  name: string;
  scope: VariableScope;
}

export interface ExpressionNode extends Selectors {
  type: 'expression';
  expression: string;
}

export interface Branch extends Selectors {
  rawArgs: string;
  children: ASTNode[];
}

export interface MacroNode extends Selectors {
  type: 'macro';
  name: string;
  rawArgs: string;
  children: ASTNode[];
  branches?: Branch[];
}

export interface HtmlNode {
  type: 'html';
  tag: string;
  attributes: Record<string, string>;
  children: ASTNode[];
}

export type ASTNode =
  TextNode | VariableNode | ExpressionNode | MacroNode | HtmlNode;

/** Macros that require a closing tag and can contain children */
const BLOCK_MACROS = new NameSet([
  'if',
  'for',
  'do',
  'button',
  'link',
  'dialog',
  'listbox',
  'cycle',
  'switch',
  'timed',
  'repeat',
  'type',
  'widget',
  'span',
  'nobr',
]);

/**
 * The block widgets (those whose body renders `{@children}`), kept apart from
 * built-in defaults: a widget is a block only while its latest definition is.
 */
const BLOCK_WIDGETS = new NameSet();
/** All widgets, including inline ones, override built-in parsing semantics. */
const WIDGETS = new NameSet();

/** Classification owned by defineMacro, independent of explicit registrations. */
const DEFINED_BLOCK_MACROS = new NameSet();
const DEFINED_MACROS = new NameSet();
/** Explicit registrations remain independent of macro/widget replacements. */
const REGISTERED_BLOCK_MACROS = new NameSet();

export function setDefinedBlockMacro(name: string, isBlock: boolean): void {
  setClassification(DEFINED_MACROS, DEFINED_BLOCK_MACROS, name, isBlock);
}

/** Update the classification owned by one registration source. */
function setClassification(
  names: NameSet,
  blocks: NameSet,
  name: string,
  block: boolean,
): void {
  if (!names.has(name) || blocks.has(name) !== block) invalidateParsedMarkup();
  names.add(name);
  if (block) blocks.add(name);
  else blocks.delete(name);
}

/** Macros whose body is JavaScript source, kept verbatim. */
const RAW_BODY_MACROS = new Set(['do']);

/** Whether a macro's body is JavaScript, kept verbatim (`{do}`). */
export function isRawMacro(name: string, widget = WIDGETS.has(name)): boolean {
  return RAW_BODY_MACROS.has(name.toLowerCase()) && !widget;
}

/** Whether a macro takes a body closed by `{/name}`. */
export function isBlockMacro(name: string): boolean {
  if (REGISTERED_BLOCK_MACROS.has(name)) return true;
  if (WIDGETS.has(name)) return BLOCK_WIDGETS.has(name);
  if (DEFINED_MACROS.has(name)) return DEFINED_BLOCK_MACROS.has(name);
  return isBuiltinBlockMacro(name);
}

/** Explicit implementations can also be invoked outside a companion owner. */
export function isStandaloneMacro(name: string): boolean {
  return WIDGETS.has(name) || getMacro(name) !== undefined;
}

/** Built-in defaults without any process-global registrations or widgets. */
export function isBuiltinBlockMacro(name: string): boolean {
  return BLOCK_MACROS.has(name);
}

/** Explicit parser registrations, unaffected by effective tooling metadata. */
export function isRegisteredBlockMacro(name: string): boolean {
  return REGISTERED_BLOCK_MACROS.has(name);
}

/** Register a custom macro as a block macro so the parser nests children. */
export function registerBlockMacro(name: string): void {
  if (!REGISTERED_BLOCK_MACROS.has(name)) invalidateParsedMarkup();
  REGISTERED_BLOCK_MACROS.add(name);
}

/**
 * Record whether the widget `name` takes a body, as its latest definition
 * does. A block macro registered under the same name stays a block.
 */
export function setBlockWidget(name: string, isBlock: boolean): void {
  setClassification(WIDGETS, BLOCK_WIDGETS, name, isBlock);
}

/** Forget which widgets take a body (see clearWidgets). */
export function clearBlockWidgets(): void {
  invalidateParsedMarkup();
  BLOCK_WIDGETS.clear();
  WIDGETS.clear();
}

/** Unregister a custom block macro (for test cleanup). */
export function unregisterBlockMacro(name: string): void {
  if (REGISTERED_BLOCK_MACROS.has(name) || DEFINED_MACROS.has(name))
    invalidateParsedMarkup();
  REGISTERED_BLOCK_MACROS.delete(name);
  DEFINED_BLOCK_MACROS.delete(name);
  DEFINED_MACROS.delete(name);
}

/** Macros whose branches render as one: the node holds one per branch. */
const BRANCHING = new Set(['if', 'switch', 'timed']);

/** `value` as a quoted macro argument. */
const quoteArg = (value: string) => `"${value.replace(/[\\"]/g, '\\$&')}"`;

/** The AST of paired markup (see pair.ts): what the renderer runs. */
export function buildAst(nodes: readonly PairedNode[]): ASTNode[] {
  return nodes.map(astNode);
}

function astNode({ token, body }: PairedNode): ASTNode {
  switch (token.type) {
    case 'text':
      return token.comment
        ? { type: 'text', value: token.value, comment: true }
        : { type: 'text', value: token.value };
    case 'link':
      return withSelectors<MacroNode>(
        {
          type: 'macro',
          name: 'link',
          rawArgs: `${quoteArg(token.display)} ${quoteArg(token.target)}`,
          children: [],
        },
        token,
      );
    case 'variable':
      return withSelectors<VariableNode>(
        { type: 'variable', name: token.name, scope: token.scope },
        token,
      );
    case 'expression':
      return withSelectors<ExpressionNode>(
        { type: 'expression', expression: token.expression },
        token,
      );
    case 'html':
      return {
        type: 'html',
        tag: token.tag,
        attributes: token.attributes,
        children: body ? buildAst(body.children) : [],
      };
    case 'macro': {
      const name = token.name.toLowerCase();
      const node: MacroNode = {
        type: 'macro',
        name,
        rawArgs: token.rawArgs,
        children: [],
      };
      if (!body) return withSelectors(node, token);
      const children = buildAst(body.children);
      const branching =
        BRANCHING.has(name) &&
        !WIDGETS.has(name) &&
        getMacroParameters.source(name) !== 'user';
      if (!branching && body.branches.length === 0) {
        node.children = children;
        return withSelectors(node, token);
      }
      // The node itself has no selectors: each branch has its own
      const branch = (
        tag: { rawArgs: string } & Selectors,
        branchChildren: ASTNode[],
      ): Branch =>
        withSelectors<Branch>(
          { rawArgs: tag.rawArgs, children: branchChildren },
          tag,
        );
      if (!branching) node.children = children;
      node.branches = [
        ...(branching ? [branch(token, children)] : []),
        ...body.branches.map(({ tag, children: c }: PairedBranch) =>
          branch(tag, buildAst(c)),
        ),
      ];
      return branching ? node : withSelectors(node, token);
    }
  }
}
