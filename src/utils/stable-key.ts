import { hasOwn } from './namespace';
import { registeredClassName } from '../class-registry';
import {
  ERROR_HIDDEN_KEYS,
  arrayIndices,
  enumerableKeys,
  enumerableSymbols,
  extraKeys,
  isBoxed,
  isTemporal,
  mapEntries,
  regExpText,
  setMembers,
  toStringTag,
} from './value-kinds';

// A property symbol identifies a field even when another symbol has the
// same description. Keep its ID across key computations and object copies.
const symbolKeys = new Map<symbol, number>();
const functionKeys = new WeakMap<object, number>();
let nextFunctionKey = 0;

function symbolId(key: symbol): number {
  let id = symbolKeys.get(key);
  if (id === undefined) {
    id = symbolKeys.size;
    symbolKeys.set(key, id);
  }
  return id;
}

function fieldKey(key: string | symbol): string {
  return typeof key === 'string'
    ? JSON.stringify(key)
    : `SymbolKey(${symbolId(key)})`;
}

interface KeyContext {
  objects: Map<object, number>;
  identity: boolean;
}

/**
 * Content-derived string key for a value, used to remount components when
 * the value's contents change (e.g. {for} iterations, #45).
 *
 * A tree of JSON-compatible values (strings, finite numbers, booleans, null,
 * arrays and plain objects of those) produces exactly its `JSON.stringify`
 * output. Other values get distinct, unambiguous markers so their contents
 * are reflected too: Map and Set entries (nested at any depth), Date,
 * RegExp, BigInt, undefined, NaN/±Infinity, symbols (by description),
 * functions (by name) and enumerable symbol fields (by symbol identity).
 * Registered class instances include the class name
 * and, for a subclass of a built-in, its own fields (#407). The atomic
 * built-ins (see isAtomic) have their contents in the key: the bytes of a
 * buffer, the place of a view in its buffer, the text of a URL or
 * URLSearchParams, the class, message, cause and errors of an Error, the
 * value of a boxed primitive (#418). As for deepEqual and a save, -0 is not
 * 0 (#498) and a hole in an array is not an undefined element (#497), so
 * only the keys of -0 and of arrays with holes differ from JSON.stringify.
 *
 * An object met again, through a cycle or a second reference to it, is a
 * marker naming where it was first met rather than another copy of its
 * contents, so the key grows with the objects a value holds, not with the
 * paths to them (#406). With `identity`, symbols and functions use reference
 * identities too, for loop invalidation; the default keeps portable display
 * descriptions for observations. The function never throws.
 */
export function stableKey(value: unknown, identity = false): string {
  try {
    return keyOf(value, { objects: new Map(), identity });
  } catch {
    return '<unkeyable>';
  }
}

/**
 * The key of `val`. `seen` numbers the objects keyed so far, in the order
 * they were first met.
 */
function keyOf(val: unknown, seen: KeyContext): string {
  switch (typeof val) {
    case 'string':
      return JSON.stringify(val);
    case 'number':
      // JSON.stringify and String() read -0 as 0: the key does not (#498)
      if (Object.is(val, -0)) return '-0';
      return Number.isFinite(val) ? JSON.stringify(val) : String(val);
    case 'boolean':
      return String(val);
    case 'bigint':
      return `${val}n`;
    case 'undefined':
      return 'undefined';
    case 'symbol':
      if (seen.identity) return `SymbolValue(${symbolId(val)})`;
      // Quote the description: `Symbol('a),Symbol(b')` must not read like
      // two symbols.
      return val.description === undefined
        ? 'Symbol()'
        : `Symbol(${JSON.stringify(val.description)})`;
    case 'function':
      if (seen.identity) {
        let id = functionKeys.get(val);
        if (id === undefined) {
          id = nextFunctionKey++;
          functionKeys.set(val, id);
        }
        return `<function identity ${id}>`;
      }
      return `<function ${JSON.stringify(val.name)}>`;
  }
  if (val === null) return 'null';

  const obj = val as object;
  const first = seen.objects.get(obj);
  if (first !== undefined) return `<ref ${first}>`;

  const className = registeredClassName(obj);
  const named = (key: string) =>
    className === undefined ? key : `Class(${JSON.stringify(className)})${key}`;
  // The own fields of a registered subclass of a built-in, which clones and
  // saves keep with its contents
  const withFields = (key: string) => {
    const keys =
      className === undefined
        ? []
        : [...extraKeys(obj), ...enumerableSymbols(obj)];
    return named(keys.length ? `${key}${fieldsOf(obj, keys, seen)}` : key);
  };

  // Every object participates in the graph, including Date/RegExp leaves
  // whose aliases can affect mount-initialized locals (#704).
  seen.objects.set(obj, seen.objects.size);

  // Read with the built-in methods: a subclass may override them.
  if (val instanceof Date || val instanceof RegExp) {
    return withFields(
      val instanceof Date
        ? `Date(${Date.prototype.getTime.call(val)})`
        : `RegExp(${regExpText(val)}@${keyOf(val.lastIndex, seen)})`,
    );
  }

  if (Array.isArray(val)) {
    // A hole is no element, not an undefined one (#497), as for deepEqual
    // and a save; a plain `map` would skip it, giving `[,]` the key of `[]`
    const items: string[] = [];
    let next = 0;
    for (const index of arrayIndices(val)) {
      const i = Number(index);
      if (i > next) items.push(`<holes ${i - next}>`);
      items.push(keyOf(val[i], seen));
      next = i + 1;
    }
    if (val.length > next) items.push(`<holes ${val.length - next}>`);
    return withFields(`[${items.join(',')}]`);
  }
  const atomic = atomicKey(obj, seen);
  if (atomic !== undefined) return named(atomic);
  if (val instanceof Map) {
    const entries = Array.from(
      mapEntries(val),
      ([k, v]) => `[${keyOf(k, seen)},${keyOf(v, seen)}]`,
    );
    return withFields(`Map[${entries.join(',')}]`);
  }
  if (val instanceof Set) {
    const members = Array.from(setMembers(val), (v) => keyOf(v, seen));
    return withFields(`Set[${members.join(',')}]`);
  }
  return named(fieldsOf(obj, enumerableKeys(obj), seen));
}

/**
 * The key of an atomic built-in other than a Map, Set, Date or RegExp (see
 * isAtomic), or undefined for any other object. Read with the built-in
 * methods, as a subclass may override them.
 */
function atomicKey(obj: object, seen: KeyContext): string | undefined {
  if (obj instanceof ArrayBuffer) {
    return `ArrayBuffer[${new Uint8Array(obj).join(',')}]`;
  }
  if (ArrayBuffer.isView(obj)) {
    // A view is its place in its buffer, which other views can share
    return `${toStringTag(obj)}(${obj.byteOffset},${obj.byteLength},${keyOf(obj.buffer, seen)})`;
  }
  let key: string;
  if (obj instanceof URL) {
    key = `URL(${JSON.stringify(Object.getOwnPropertyDescriptor(URL.prototype, 'href')!.get!.call(obj))})`;
  } else if (obj instanceof URLSearchParams) {
    key = `URLSearchParams(${JSON.stringify(URLSearchParams.prototype.toString.call(obj))})`;
  } else if (isBoxed(obj)) {
    key = `${toStringTag(obj)}(${keyOf((obj as Number).valueOf(), seen)})`;
  } else if (isTemporal(obj)) {
    key = `${toStringTag(obj)}(${JSON.stringify(String(obj))})`;
  } else if (obj instanceof Error) {
    const record = obj as unknown as Record<string, unknown>;
    const held = ERROR_HIDDEN_KEYS.filter((k) => hasOwn(obj, k)).map(
      (k) => `${k}:${keyOf(record[k], seen)}`,
    );
    const proto = Object.getPrototypeOf(obj) as {
      constructor?: unknown;
    } | null;
    const ctor = proto?.constructor;
    const name = typeof ctor === 'function' ? ctor.name : '';
    key = `Error(${JSON.stringify(name)},${held.join(',')})`;
  } else {
    return undefined;
  }
  const keys = enumerableKeys(obj);
  return keys.length ? `${key}${fieldsOf(obj, keys, seen)}` : key;
}

/** `{"key":value,...}` for the `keys` of `obj`. */
function fieldsOf(
  obj: object,
  keys: readonly (string | symbol)[],
  seen: KeyContext,
): string {
  const record = obj as Record<string | symbol, unknown>;
  const body = keys.map((k) => `${fieldKey(k)}:${keyOf(record[k], seen)}`);
  return `{${body.join(',')}}`;
}
