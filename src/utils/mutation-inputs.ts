/** Whether mutation inputs can share one graph without losing local isolation. */
import { parse, type Node } from 'acorn';
import { BINDINGS, transform } from '../transform';
import type { Sigil } from '../js-lexer';
import { hasOwn } from './namespace';
import { isIndexKey } from './value-kinds';

interface AstNode extends Node {
  [key: string]: unknown;
}
type Bindings = Record<Sigil, Record<string, unknown>>;
type Held = { value: unknown };

const namespaces = new Set(Object.values(BINDINGS));
const objectIs = Object.is;
const arraySearches = new Set([
  Array.prototype.includes,
  Array.prototype.indexOf,
  Array.prototype.lastIndexOf,
]);
const astCache = new Map<string, AstNode>();

function children(node: AstNode): AstNode[] {
  return Object.values(node).flatMap((value) =>
    (Array.isArray(value) ? value : [value]).filter(
      (child): child is AstNode =>
        child !== null && typeof child === 'object' && 'type' in child,
    ),
  );
}

/** A generated namespace lookup, as opposed to a property below its value. */
function binding(node: AstNode): string | undefined {
  if (node.type !== 'MemberExpression') return;
  const object = node.object as AstNode;
  const property = node.property as AstNode;
  if (
    object.type === 'Identifier' &&
    namespaces.has(object.name as string) &&
    property.type === 'Literal' &&
    typeof property.value === 'string'
  )
    return `${object.name as string}:${property.value}`;
  return undefined;
}

const primitive = (held: Held | undefined): held is Held =>
  held !== undefined &&
  (held.value === null || !['object', 'function'].includes(typeof held.value));

/**
 * Strict comparisons and native array membership tests do not edit inputs.
 * Other operations may invoke authored getters, coercions, iterators or
 * callbacks. Admit them only when data descriptors and primitive operands
 * establish that they cannot mutate a shared local through its source.
 * Unknown code retains the established independent-local-copy semantics.
 */
export function canShareMutationInputs(
  code: string,
  inputs: Bindings,
): boolean {
  let ast = astCache.get(code);
  if (!ast) {
    ast = parse(transform(code, 'statements'), {
      ecmaVersion: 'latest',
      allowReturnOutsideFunction: true,
    }) as unknown as AstNode;
    if (astCache.size >= 500) astCache.delete(astCache.keys().next().value!);
    astCache.set(code, ast);
  }
  const nodes: AstNode[] = [];
  const pending = [ast];
  while (pending.length) {
    const node = pending.pop()!;
    nodes.push(node);
    for (const child of children(node)) pending.push(child);
  }
  const written = new Set<string>();
  const writes = new Map<string, number>();
  const declared = new Set<string>();
  const declare = (node: AstNode | null | undefined): void => {
    if (!node) return;
    if (node.type === 'Identifier') declared.add(node.name as string);
    else for (const child of children(node)) declare(child);
  };
  for (const node of nodes) {
    if (node.type === 'VariableDeclarator') declare(node.id as AstNode);
    if (node.type.includes('Function')) {
      declare(node.id as AstNode);
      for (const param of node.params as AstNode[]) declare(param);
    }
    if (node.type === 'CatchClause') declare(node.param as AstNode);
    if (node.type.startsWith('Class')) declare(node.id as AstNode);
    if (
      node.type === 'AssignmentExpression' ||
      node.type === 'UpdateExpression'
    ) {
      const target = (node.left ?? node.argument) as AstNode;
      const key = binding(target);
      if (key) {
        written.add(key);
        writes.set(key, (writes.get(key) ?? 0) + 1);
      } else if (target.type === 'Identifier')
        declared.add(target.name as string);
    }
  }
  const values: Record<string, unknown> = {};
  for (const [sigil, name] of Object.entries(BINDINGS))
    values[name] = inputs[sigil as Sigil];

  // Look up data only: probing a getter would execute author code twice.
  const read = (node: AstNode): Held | undefined => {
    if (node.type === 'Literal') return { value: node.value };
    if (node.type === 'Identifier') {
      const name = node.name as string;
      if (hasOwn(values, name)) return { value: values[name] };
      if (name === 'Object' && !declared.has(name)) return { value: Object };
      return;
    }
    if (node.type === 'ChainExpression')
      return read(node.expression as AstNode);
    if (node.type !== 'MemberExpression') return;
    const key = binding(node);
    if (key && written.has(key)) return;
    const object = read(node.object as AstNode);
    const property = node.property as AstNode;
    const member = node.computed ? read(property) : { value: property.name };
    if (!object || object.value == null || !primitive(member)) return;
    if (!['string', 'number', 'symbol'].includes(typeof member.value)) return;
    for (
      let at: object | null = Object(object.value);
      at;
      at = Object.getPrototypeOf(at) as object | null
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(
        at,
        member.value as PropertyKey,
      );
      if (descriptor)
        return 'value' in descriptor ? { value: descriptor.value } : undefined;
    }
    return { value: undefined };
  };

  // A single unconditional assignment of a primitive query result can be
  // used by later computations without making the original inputs mutable.
  const primitiveAfter = new Map<string, number>();
  const isPrimitive = (node: AstNode): boolean => {
    if (primitive(read(node))) return true;
    const key = binding(node);
    if (key && node.start >= (primitiveAfter.get(key) ?? Infinity)) return true;
    if (node.type === 'BinaryExpression')
      return (
        ['===', '!=='].includes(node.operator as string) ||
        (!['in', 'instanceof'].includes(node.operator as string) &&
          isPrimitive(node.left as AstNode) &&
          isPrimitive(node.right as AstNode))
      );
    if (node.type === 'UnaryExpression')
      return (
        ['!', 'typeof', 'void'].includes(node.operator as string) ||
        isPrimitive(node.argument as AstNode)
      );
    if (node.type === 'TemplateLiteral')
      return (node.expressions as AstNode[]).every(isPrimitive);
    if (node.type === 'CallExpression') {
      const fn = read(node.callee as AstNode)?.value;
      return (
        fn === objectIs ||
        arraySearches.has(fn as typeof Array.prototype.includes)
      );
    }
    return false;
  };
  for (const statement of ast.body as AstNode[]) {
    if (statement.type !== 'ExpressionStatement') continue;
    const assignment = statement.expression as AstNode;
    if (
      assignment.type !== 'AssignmentExpression' ||
      assignment.operator !== '='
    )
      continue;
    const key = binding(assignment.left as AstNode);
    if (
      key &&
      writes.get(key) === 1 &&
      isPrimitive(assignment.right as AstNode)
    )
      primitiveAfter.set(key, assignment.end);
  }

  return nodes.every((node) => {
    switch (node.type) {
      case 'AssignmentExpression':
        return node.operator === '=' && !!binding(node.left as AstNode);
      case 'UnaryExpression':
        if (node.operator === 'delete')
          return !!binding(node.argument as AstNode);
        return isPrimitive(node);
      case 'BinaryExpression':
      case 'TemplateLiteral':
        return isPrimitive(node);
      case 'MemberExpression':
        return !!binding(node) || read(node) !== undefined;
      case 'CallExpression': {
        const callee = node.callee as AstNode;
        const args = node.arguments as AstNode[];
        if (args.some((arg) => arg.type === 'SpreadElement')) return false;
        const fn = read(callee)?.value;
        if (fn === objectIs) return true;
        if (
          callee.type !== 'MemberExpression' ||
          !arraySearches.has(fn as typeof Array.prototype.includes)
        )
          return false;
        const receiver = read(callee.object as AstNode)?.value;
        if (!Array.isArray(receiver)) return false;
        // A native search still invokes inherited numeric getters at holes.
        for (
          let proto: object | null = Object.getPrototypeOf(receiver) as
            object | null;
          proto;
          proto = Object.getPrototypeOf(proto) as object | null
        ) {
          if (Object.getOwnPropertyNames(proto).some(isIndexKey)) return false;
        }
        return args.length <= 2 && (args.length < 2 || isPrimitive(args[1]!));
      }
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return !node.computed || isPrimitive(node.key as AstNode);
      case 'UpdateExpression':
      case 'NewExpression':
      case 'TaggedTemplateExpression':
      case 'SpreadElement':
      case 'ArrayPattern':
      case 'ObjectPattern':
      case 'ForOfStatement':
      case 'ForInStatement':
      case 'WithStatement':
      case 'ImportExpression':
        return false;
      default:
        return true;
    }
  });
}
