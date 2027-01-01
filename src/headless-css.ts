import type { BrowserWindow, Window } from 'happy-dom';
import type HappyDomMediaQueryParser from 'happy-dom/lib/match-media/MediaQueryParser.js';
import type HappyDomCSSTextParser from 'happy-dom/lib/css/declaration/utilities/CSSTextParser.js';
import type HappyDomSelectorItem from 'happy-dom/lib/query-selector/SelectorItem.js';
import {
  AttributeAction,
  isTraversal,
  parse as parseSelector,
  SelectorType,
  type Selector,
} from 'css-what';
import {
  atRule,
  comment,
  parse,
  stringify,
  type AnyNode,
  type Declaration,
  type Root,
} from 'postcss';
import safeParse from 'postcss-safe-parser';
import valueParser, { type Node } from 'postcss-value-parser';
import { readHeadAsset } from './headless-assets';
import {
  cssMediaNumber,
  mediaLengthValue,
  mediaResolutionMath,
} from './media-length';
import { errorMessage } from './utils/error-message';
import { cssUnescape } from './utils/css-unescape';
import {
  headlessEventListeners,
  orderedEventHandler,
} from './utils/headless-event-listeners';
import { whiteSpaceCollapse } from './utils/white-space';
import { withUnshadowedForms } from './play/form-collection';
import { unshadowForm } from './utils/unshadow-form';

/** Give the shorthand and longhand the same cascade key during style calculation. */
export async function installHeadlessWhiteSpaceCascade(
  computedStyle: { element: Element; getComputedStyle(): unknown },
  isStoryElement: (element: Element) => boolean,
): Promise<void> {
  const moduleId = 'happy-dom/lib/css/declaration/utilities/CSSTextParser.js';
  const selectorId = 'happy-dom/lib/query-selector/SelectorItem.js';
  const [{ default: parser }, { default: selector }] = (await Promise.all([
    import(/* @vite-ignore */ moduleId),
    import(/* @vite-ignore */ selectorId),
  ])) as [
    { default: typeof HappyDomCSSTextParser },
    { default: typeof HappyDomSelectorItem },
  ];
  // Happy DOM's ID and attribute lookups use public element properties.
  const match = selector.prototype.match;
  selector.prototype.match = function (scope, element, ignoreErrors) {
    return unshadowForm(element) === element
      ? match.call(this, scope, element, ignoreErrors)
      : withUnshadowedForms(() =>
          match.call(this, scope, element, ignoreErrors),
        );
  };
  const compute = computedStyle.getComputedStyle;
  const parse = parser.parse;
  let computingStoryStyle = false;
  computedStyle.getComputedStyle = function () {
    const previous = computingStoryStyle;
    computingStoryStyle = isStoryElement(this.element);
    try {
      return withUnshadowedForms(() => compute.call(this));
    } finally {
      computingStoryStyle = previous;
    }
  };
  parser.parse = function (cssText) {
    const result = parse.call(this, cssText);
    if (computingStoryStyle && /white-space/i.test(cssText)) {
      result.rules = result.rules.flatMap((rule) => {
        const name = rule.name.toLowerCase();
        const value = rule.value === 'inherit' ? 'unset' : rule.value;
        if (name === 'white-space-collapse') return [{ ...rule, name, value }];
        if (name !== 'white-space') return [rule];
        return [
          rule,
          {
            ...rule,
            name: 'white-space-collapse',
            value: value.includes('var(') ? value : whiteSpaceCollapse(value),
          },
        ];
      });
    }
    return result;
  };
}

/** Apply CSSOM edits without discarding authored fallback declarations. */
export function updateRuleDeclarations(
  authored: string,
  previous: string,
  current: string,
): string {
  if (previous === current) return authored;
  const parseDeclarations = (text: string) => {
    const declarations = new Map<string, Declaration>();
    safeParse(text).walkDecls((declaration) => {
      declarations.set(declaration.prop, declaration);
    });
    return declarations;
  };
  const before = parseDeclarations(previous);
  const after = parseDeclarations(current);
  const changed = new Set([...before.keys(), ...after.keys()]);
  for (const name of changed) {
    const old = before.get(name);
    const next = after.get(name);
    if (old?.value === next?.value && old?.important === next?.important)
      changed.delete(name);
  }
  const root = safeParse(authored);
  root.walkDecls((declaration) => {
    if (changed.has(declaration.prop)) declaration.remove();
  });
  for (const [name, declaration] of after) {
    if (changed.has(name)) root.append(declaration.clone());
  }
  root.raws.semicolon = true;
  return root.toString();
}

const headlessMediaParsers = new WeakMap<
  Document,
  (media: string) => ReturnType<typeof parseMediaQueries>
>();

// CSS identifiers may start with an escape (including an escaped digit).
const identifierEscape = String.raw`\\(?:[\da-fA-F]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\da-fA-F\n\f\r])`;
const identifierStart = `(?:[a-zA-Z_\\u0080-\\uFFFF]|${identifierEscape})`;
const cssIdentifier = `(?:--|-?${identifierStart})(?:[\\w\\u0080-\\uFFFF-]|${identifierEscape})*`;
const mediaTypeIdentifier = new RegExp(cssIdentifier, 'y');
const mediaTypes = new Set(['all', 'screen', 'print']);
const reservedMediaTypes = new Set(['not', 'only', 'and', 'or']);

type MediaTest = () => boolean | undefined;
type NumericFeature = {
  actual: () => number;
  parse: (value: string) => number | undefined;
  normalize?: (number: number, operand: string) => number;
  precision?: number;
};

function negateMedia(test: MediaTest): MediaTest {
  return () => {
    const result = test();
    return result === undefined ? undefined : !result;
  };
}

function combineMedia(tests: MediaTest[], operator: 'and' | 'or'): MediaTest {
  return () => {
    let unknown = false;
    for (const test of tests) {
      const result = test();
      if (result === (operator === 'or')) return result;
      if (result === undefined) unknown = true;
    }
    return unknown ? undefined : operator === 'and';
  };
}

const discreteMediaValues = new Map<string, readonly string[]>([
  ['orientation', ['portrait', 'landscape']],
  ['prefers-color-scheme', ['light', 'dark']],
  ['prefers-reduced-motion', ['no-preference', 'reduce']],
  ['forced-colors', ['none', 'active']],
  ['hover', ['none', 'hover']],
  ['any-hover', ['none', 'hover']],
  ['pointer', ['none', 'coarse', 'fine']],
  ['any-pointer', ['none', 'coarse', 'fine']],
  [
    'display-mode',
    [
      'browser',
      'minimal-ui',
      'standalone',
      'fullscreen',
      'picture-in-picture',
      'window-controls-overlay',
      'tabbed',
    ],
  ],
]);
// The emulated viewport represents a scrolling desktop display in sRGB.
const displayMediaValues = new Map<string, readonly string[]>([
  ['color-gamut', ['srgb', 'p3', 'rec2020']],
  ['update', ['fast', 'slow', 'none']],
  ['overflow-block', ['scroll', 'paged', 'none']],
]);
const mediaRatio = new RegExp(
  `^(${cssMediaNumber})(?:\\s*/\\s*(${cssMediaNumber}))?$`,
  'i',
);
const mediaResolution = new RegExp(
  `^(${cssMediaNumber})(dppx|x|dpi|dpcm)$`,
  'i',
);

const resolutionUnits = new Map([
  ['x', 1],
  ['dppx', 1],
  ['dpi', 96],
  ['dpcm', 96 / 2.54],
]);

function ratioValue(text: string): number | undefined {
  const match = mediaRatio.exec(text);
  if (!match) return;
  const numerator = Number(match[1]);
  const denominator = Number(match[2] ?? 1);
  if (
    numerator < 0 ||
    denominator < 0 ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator)
  )
    return;
  return denominator === 0 ? Infinity : numerator / denominator;
}

function resolutionValue(text: string): number | undefined {
  const match = mediaResolution.exec(text);
  if (!match)
    return mediaResolutionMath(text, (unit) => {
      const divisor = resolutionUnits.get(unit);
      return divisor === undefined ? undefined : 1 / divisor;
    });
  const value = Number(match[1]);
  return value >= 0 && Number.isFinite(value)
    ? value / resolutionUnits.get(match[2]!.toLowerCase())!
    : undefined;
}

function compareMedia(
  left: number,
  operator: string,
  right: number,
  precision = 0,
): boolean {
  const equal = left === right || Math.abs(left - right) < precision;
  switch (operator) {
    case '<':
      return left < right;
    case '<=':
      return left < right || equal;
    case '>':
      return left > right;
    case '>=':
      return left > right || equal;
    case '=':
      return equal;
    default:
      return false;
  }
}

function parseMediaQueries(
  parser: typeof HappyDomMediaQueryParser,
  view: NonNullable<Document['defaultView']>,
  media: string,
) {
  // Delegate individual features and known types to Happy DOM. It cannot
  // parse logical groups or distinguish invalid syntax from false conditions.
  const parseFeature = (source = '') =>
    parser.parse({
      window: view as unknown as BrowserWindow,
      mediaQuery: source,
      // A computed root font size would reenter the stylesheet cascade.
      rootFontSize: 16,
    })[0]!;
  const unknown: MediaTest = () => undefined;

  const lengthFeature = (
    axis: 'innerWidth' | 'innerHeight',
  ): NumericFeature => ({
    actual: () => view[axis],
    parse: (value) => mediaLengthValue(value, view),
    // Chromium allows a LayoutUnit (1/64 of a CSS pixel) for equality.
    precision: 1 / 64,
  });
  const numericFeatures = new Map<string, NumericFeature>([
    ['width', lengthFeature('innerWidth')],
    ['height', lengthFeature('innerHeight')],
    [
      'aspect-ratio',
      {
        actual: () => view.innerWidth / view.innerHeight,
        parse: ratioValue,
      },
    ],
    [
      'resolution',
      {
        actual: () => view.devicePixelRatio,
        parse: resolutionValue,
        // Chromium compares dpcm values at two decimal places in dppx.
        normalize: (value, operand) =>
          /dpcm$/i.test(operand) ? Math.round(value * 100) / 100 : value,
      },
    ],
    [
      'color',
      {
        // Screen.colorDepth is the total RGB depth. The media feature counts
        // bits per component.
        actual: () => Math.floor(view.screen.colorDepth / 3),
        parse: (value: string) =>
          /^[+-]?\d+$/.test(value) ? Number(value) : undefined,
      },
    ],
  ]);

  function comparison(
    feature: NumericFeature,
    operator: string,
    value: string,
    reversed = false,
  ): MediaTest {
    if (feature.parse(value) === undefined) return unknown;
    return () => {
      const limit = feature.parse(value)!;
      const actual = feature.actual();
      const normalize = feature.normalize;
      const left = normalize ? normalize(actual, value) : actual;
      const right = normalize ? normalize(limit, value) : limit;
      return reversed
        ? compareMedia(right, operator, left, feature.precision)
        : compareMedia(left, operator, right, feature.precision);
    };
  }

  function featureTest(name: string, value: string | undefined): MediaTest {
    const prefix = /^(min|max)-/.exec(name)?.[0];
    const numeric = numericFeatures.get(name.slice(prefix?.length ?? 0));
    if (numeric) {
      if (value === undefined)
        return prefix ? unknown : () => !!numeric.actual();
      const operator =
        prefix === 'min-' ? '>=' : prefix === 'max-' ? '<=' : '=';
      return comparison(numeric, operator, value);
    }
    const displayValues = displayMediaValues.get(name);
    const values = displayValues ?? discreteMediaValues.get(name);
    if (!values) return unknown;
    if (displayValues && value === undefined) return () => true;
    if (value === undefined) {
      const item = parseFeature(`(${name})`);
      return () => item.matches();
    }
    const keyword = cssUnescape(value).toLowerCase();
    if (!values.includes(keyword)) return unknown;
    if (displayValues) return () => keyword === displayValues[0];
    if (name === 'orientation')
      return () =>
        keyword ===
        (view.innerWidth > view.innerHeight ? 'landscape' : 'portrait');
    const item = parseFeature(`(${name}: ${keyword})`);
    return () => item.matches();
  }

  function rangeTest(source: string): MediaTest | undefined {
    const parts: string[] = [];
    let start = 0;
    for (const match of source.matchAll(/\/\*[\s\S]*?\*\/|([<>]=?|=)/g)) {
      const operator = match[1];
      if (!operator) continue;
      parts.push(source.slice(start, match.index).trim(), operator);
      start = match.index + operator.length;
    }
    parts.push(source.slice(start).trim());
    const [left, before, middle, after, right] = parts;
    if (parts.length === 3) {
      const first = numericFeatures.get(cssUnescape(left!).toLowerCase());
      const second = numericFeatures.get(cssUnescape(middle!).toLowerCase());
      const feature = first ?? second;
      if (!feature) return;
      return comparison(feature, before!, first ? middle! : left!, !first);
    }
    if (parts.length !== 5 || before![0] !== after![0] || before === '=')
      return;
    const feature = numericFeatures.get(cssUnescape(middle!).toLowerCase());
    if (!feature) return;
    if (
      feature.parse(left!) === undefined ||
      feature.parse(right!) === undefined
    )
      return unknown;
    return combineMedia(
      [
        comparison(feature, before!, left!, true),
        comparison(feature, after!, right!),
      ],
      'and',
    );
  }

  function inParens(term: Node): MediaTest {
    if (!isConditionTerm(term) || term.value) return unknown;
    const parts = cssTokens(term.nodes);
    const [name, separator, value] = parts;
    const feature = cssKeyword(name);
    if (feature && parts.length === 1 && !/[<>=]/.test(feature))
      return featureTest(feature, undefined);
    const source = term.nodes
      .map((node) =>
        node.type === 'comment' ? ' ' : valueParser.stringify(node),
      )
      .join('')
      .trim();
    if (
      feature &&
      separator?.type === 'div' &&
      separator.value === ':' &&
      value
    ) {
      // Leave function arguments, ratio separators and significant calc()
      // operator whitespace intact.
      return featureTest(feature, source.slice(source.indexOf(':') + 1).trim());
    }
    // General-enclosed syntax is unknown, even when negated.
    return rangeTest(source) ?? condition(parts) ?? unknown;
  }

  function condition(terms: Node[], allowOr = true): MediaTest | undefined {
    const [first, second] = terms;
    if (!first) return;
    if (cssKeyword(first) === 'not') {
      if (terms.length === 2 && isConditionTerm(second))
        return negateMedia(inParens(second));
      return;
    }
    if (!isConditionTerm(first)) return;
    if (terms.length === 1) return inParens(first);
    const operator = cssKeyword(second);
    if (operator !== 'and' && !(allowOr && operator === 'or')) return;
    const operands = conditionOperands(terms, operator);
    return operands && combineMedia(operands.map(inParens), operator);
  }

  function alternative(terms: Node[]): MediaTest | undefined {
    const [first, second] = terms;
    const modifier = cssKeyword(first);
    const offset = modifier === 'not' || modifier === 'only' ? 1 : 0;
    const type = offset ? second : first;
    if (type?.type !== 'word') return condition(terms);
    // A hex escape can consume whitespace and span several value tokens.
    mediaTypeIdentifier.lastIndex = type.sourceIndex;
    const match = mediaTypeIdentifier.exec(media);
    const end = mediaTypeIdentifier.lastIndex;
    if (!match || end < type.sourceEndIndex) return;
    const name = cssUnescape(match[0]).toLowerCase();
    if (reservedMediaTypes.has(name)) return;
    const rest = terms
      .slice(offset + 1)
      .filter((term) => term.sourceIndex >= end);
    const item = mediaTypes.has(name) ? parseFeature(name) : undefined;
    const test = () => item?.matches() ?? false;
    let result: MediaTest = test;
    if (rest.length) {
      if (cssKeyword(rest[0]) !== 'and') return;
      const afterType = condition(rest.slice(1), false);
      if (!afterType || !isConditionTerm(rest[1])) return;
      result = combineMedia([test, afterType], 'and');
    }
    return modifier === 'not' ? negateMedia(result) : result;
  }

  const alternatives: Node[][] = [[]];
  const nodes = cssTokens(valueParser(media).nodes);
  if (!nodes.length) return { matches: () => true, media: '' };
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') alternatives.push([]);
    else alternatives[alternatives.length - 1]!.push(node);
  }
  const queries = alternatives.map((terms) => {
    const test = alternative(terms);
    const source = test
      ? media.slice(
          terms[0]!.sourceIndex,
          terms[terms.length - 1]!.sourceEndIndex,
        )
      : 'not all';
    return { test, source };
  });
  return {
    matches: () => queries.some(({ test }) => test?.() === true),
    media: queries.map(({ source }) => source).join(', '),
  };
}

export function stylesheetMediaMatches(doc: Document, media: string): boolean {
  const view = doc.defaultView;
  if (!media || !view) return true;
  const parser = headlessMediaParsers.get(doc);
  if (!parser) return view.matchMedia(media).matches;
  return parser(media).matches();
}

export function installHeadlessMediaQueries(
  doc: Document,
  view: NonNullable<Document['defaultView']>,
  parser: typeof HappyDomMediaQueryParser,
): void {
  const parse = (media: string) => parseMediaQueries(parser, view, media);
  headlessMediaParsers.set(doc, parse);
  const native = view.matchMedia.bind(view);
  const matchMedia = function (media: string): MediaQueryList {
    if (arguments.length === 0)
      throw new TypeError('matchMedia requires an argument');
    const source = String(media);
    const list: MediaQueryList = native(source);
    let queries: ReturnType<typeof parseMediaQueries> | undefined;
    const parsed = () => (queries ??= parse(source));
    Object.defineProperties(list, {
      matches: { configurable: true, get: () => parsed().matches() },
      media: { configurable: true, get: () => parsed().media },
    });

    // Use one baseline per list. Happy DOM installs a resize callback with
    // its own initial false baseline for every change listener.
    let previousMatch: boolean | undefined;
    const onResize = () => {
      const matches = list.matches;
      if (matches === previousMatch) return;
      previousMatch = matches;
      list.dispatchEvent(
        new view.MediaQueryListEvent('change', { matches, media: list.media }),
      );
    };
    const updateObservation = () => {
      const observed = listeners.hasListeners('change');
      if (observed && previousMatch === undefined) {
        previousMatch = list.matches;
        view.addEventListener('resize', onResize);
      } else if (!observed && previousMatch !== undefined) {
        previousMatch = undefined;
        view.removeEventListener('resize', onResize);
      }
    };
    const listeners = headlessEventListeners(list, {
      add: view.EventTarget.prototype.addEventListener,
      remove: view.EventTarget.prototype.removeEventListener,
      changed(type) {
        if (type === 'change') updateObservation();
      },
    });
    list.addEventListener = listeners.addEventListener;
    list.removeEventListener = listeners.removeEventListener;
    // Happy DOM invokes own on* properties after dispatching listeners.
    // Inherit the accessor so the registered listener delivers it exactly once.
    Reflect.deleteProperty(list, 'onchange');
    const prototype = Object.create(Object.getPrototypeOf(list));
    Object.defineProperty(
      prototype,
      'onchange',
      orderedEventHandler(list, 'change'),
    );
    Object.setPrototypeOf(list, prototype);
    return list;
  };
  view.matchMedia = matchMedia;
  if (globalThis.document === doc) globalThis.matchMedia = matchMedia;
}

/** Expand imports using the stylesheet or document URL as the base. */
export async function expandStylesheetImports(
  source: string,
  base: string,
  {
    inline = false,
    onImportError,
  }: {
    inline?: boolean;
    onImportError?: (error: unknown) => void;
  } = {},
): Promise<string> {
  if (!/@import\b/i.test(source)) return source;
  const url = new URL(base);
  url.hash = '';
  const importedFrom = new Set(inline ? [] : [url.href]);
  const rawTails = new WeakMap<AnyNode, string>();
  const sheet = await expand(
    source,
    url,
    importedFrom,
    rawTails,
    true,
    onImportError,
  );
  let css = '';
  stringify(sheet, (part, node) => {
    css += (node && rawTails.get(node)) ?? part;
  });
  return css;
}

/** Expand imports before Happy DOM parses a response into a link's sheet. */
export function interceptStylesheetImports(
  settings: Window['happyDOM']['settings']['fetch'],
  pending: Map<string, Error | null>,
  keepFallbackRules: boolean,
): () => void {
  const original = settings.interceptor;
  const expandResponse = async (
    url: string,
    response: Awaited<ReturnType<BrowserWindow['fetch']>>,
    window: BrowserWindow,
  ) => {
    if (!pending.has(url) || !response.ok) return response;
    let text: string;
    const recordError = (error: unknown) =>
      pending.set(
        url,
        new Error(
          `spindle: Could not load imports for head stylesheet ${url}: ${errorMessage(error)}`,
        ),
      );
    try {
      text = await response.text();
      text = await expandStylesheetImports(text, response.url || url, {
        onImportError: keepFallbackRules ? recordError : undefined,
      });
    } catch (error) {
      recordError(error);
      text = '';
    }
    return new window.Response(text);
  };

  settings.interceptor = {
    ...original,
    async beforeAsyncRequest(context) {
      // A local story's file interceptor can provide a response directly.
      const response = await original?.beforeAsyncRequest?.(context);
      return (
        response &&
        expandResponse(context.request.url, response, context.window)
      );
    },
    async afterAsyncResponse(context) {
      const response = await original?.afterAsyncResponse?.(context);
      return expandResponse(
        context.request.url,
        response ?? context.response,
        context.window,
      );
    },
  };
  return () => {
    settings.interceptor = original;
  };
}

function urlValue(node: Node | undefined): string | undefined {
  if (node?.type === 'string') return cssUnescape(node.value);
  if (node?.type !== 'function' || node.value.toLowerCase() !== 'url') return;
  const argument = node.nodes[0];
  if (argument?.type === 'string' || argument?.type === 'word')
    return cssUnescape(argument.value);
  return undefined;
}

function cssTokens(nodes: Node[]): Node[] {
  return nodes.filter(
    (node) => node.type !== 'space' && node.type !== 'comment',
  );
}

function cssKeyword(node: Node | undefined): string | undefined {
  return node?.type === 'word'
    ? cssUnescape(node.value).toLowerCase()
    : undefined;
}

function isConditionTerm(
  node: Node | undefined,
): node is Extract<Node, { type: 'function' }> {
  return (
    node?.type === 'function' &&
    !node.unclosed &&
    // Unquoted url() is a dedicated token, not a general-enclosed function.
    (node.value.toLowerCase() !== 'url' || node.nodes[0]?.type === 'string')
  );
}

function conditionOperands(
  terms: Node[],
  operator: 'and' | 'or',
): Node[] | undefined {
  if (
    terms.length % 2 === 0 ||
    !terms.every((term, index) =>
      index % 2 === 0 ? isConditionTerm(term) : cssKeyword(term) === operator,
    )
  )
    return;
  return terms.filter((_, index) => index % 2 === 0);
}

function rebaseUrls(source: string, base: URL): string {
  if (!/url\(/i.test(source)) return source;
  const value = valueParser(source);
  value.walk((part) => {
    if (part.type !== 'function' || part.value.toLowerCase() !== 'url') return;
    if (part.unclosed) return false;
    const href = urlValue(part);
    if (href && !/^(?:[\t\n\f\r ]*$|#|[a-z][\w+.-]*:)/i.test(href)) {
      const absolute = URL.parse(href, base);
      if (absolute)
        part.nodes = [
          {
            type: 'string',
            quote: '"',
            value: absolute.href,
            sourceIndex: part.sourceIndex,
            sourceEndIndex: part.sourceEndIndex,
          },
        ];
    }
    return false;
  });
  return value.toString();
}

// Happy DOM's matches() returns false for both unknown pseudo-classes and
// supported selectors that happen not to match. Check common CSS pseudos
// explicitly when a working CSS.supports() is unavailable.
const simplePseudos = new Set(
  (
    'active any-link autofill checked default defined disabled empty enabled ' +
    'first-child first-of-type focus focus-visible focus-within fullscreen ' +
    'host hover in-range indeterminate invalid last-child last-of-type link ' +
    'modal only-child only-of-type open optional out-of-range placeholder-shown popover-open ' +
    'read-only read-write required root scope target valid visited'
  ).split(' '),
);
const legacyPseudoElements = new Set([
  'after',
  'before',
  'first-letter',
  'first-line',
]);
const pseudoElements = new Set([
  ...legacyPseudoElements,
  'marker',
  'placeholder',
  'selection',
]);
const selectorListPseudos = new Set([
  'has',
  'host',
  'host-context',
  'is',
  'not',
  'where',
]);
const nthPseudos = new Set([
  'nth-child',
  'nth-last-child',
  'nth-of-type',
  'nth-last-of-type',
]);
const partExcludedPseudos = new Set([
  'empty',
  'first-child',
  'first-of-type',
  'host',
  'last-child',
  'last-of-type',
  'only-child',
  'only-of-type',
  'root',
  'scope',
]);

const partTokens = new RegExp(
  String.raw`(${cssIdentifier})|[\t\n\f\r ]+|\/\*[\s\S]*?\*\/`,
  'gy',
);

function supportedPartNames(data: string): boolean {
  let end = 0;
  let hasName = false;
  for (const token of data.matchAll(partTokens)) {
    end = token.index + token[0].length;
    hasName ||= token[1] !== undefined;
  }
  return hasName && end === data.length;
}

function supportedSelectorToken(token: Selector): boolean {
  if (token.type === SelectorType.PseudoElement) {
    return token.data === null
      ? pseudoElements.has(token.name)
      : token.name === 'part' && token.data === '_';
  }
  if (token.type === SelectorType.Pseudo) {
    if (token.data === null)
      return (
        simplePseudos.has(token.name) || legacyPseudoElements.has(token.name)
      );
    if (Array.isArray(token.data)) {
      return (
        selectorListPseudos.has(token.name) &&
        token.data.every((group) =>
          supportedSelector(group, token.name === 'has', false),
        )
      );
    }
    if (nthPseudos.has(token.name)) {
      const nth =
        /^(?:odd|even|[+-]?\d+|[+-]?\d*n(?:\s*[+-]\s*\d+)?)(?:\s+of\s+([\s\S]+))?$/i.exec(
          token.data.trim(),
        );
      if (!nth) return false;
      return (
        !nth[1] ||
        (token.name.endsWith('-child') &&
          parseSelector(nth[1]).every((group) =>
            supportedSelector(group, false, false),
          ))
      );
    }
    return (
      (token.name === 'lang' || token.name === 'dir') && !!token.data.trim()
    );
  }
  if (token.type === SelectorType.Attribute)
    return token.action !== AttributeAction.Not;
  return (
    token.type !== SelectorType.Parent &&
    token.type !== SelectorType.ColumnCombinator
  );
}

function partQualifier(token: Selector): boolean {
  if (token.type !== SelectorType.Pseudo) return false;
  if (token.data === null)
    return (
      simplePseudos.has(token.name) && !partExcludedPseudos.has(token.name)
    );
  if (!Array.isArray(token.data))
    return token.name === 'lang' || token.name === 'dir';
  return (
    (token.name === 'is' || token.name === 'not' || token.name === 'where') &&
    token.data.every((group) =>
      group.every(
        (qualifier) => isTraversal(qualifier) || partQualifier(qualifier),
      ),
    )
  );
}

function pseudoElementName(token: Selector): string | undefined {
  if (
    token.type === SelectorType.PseudoElement ||
    (token.type === SelectorType.Pseudo && legacyPseudoElements.has(token.name))
  )
    return token.name;
  return undefined;
}

function supportedPartSuffix(tokens: Selector[]): boolean {
  let pseudoElement: string | undefined;
  for (const token of tokens) {
    if (!pseudoElement && partQualifier(token)) continue;
    const next = pseudoElementName(token);
    if (!next || next === 'part') return false;
    if (
      pseudoElement &&
      !(
        (pseudoElement === 'before' || pseudoElement === 'after') &&
        next === 'marker'
      )
    )
      return false;
    pseudoElement = next;
  }
  return true;
}

function supportedSelector(
  tokens: Selector[],
  relative = false,
  allowPart = true,
): boolean {
  const part = tokens.findIndex(
    (token) =>
      token.type === SelectorType.PseudoElement && token.name === 'part',
  );
  if (
    part !== -1 &&
    (!allowPart ||
      tokens
        .slice(0, part)
        .some((token) => pseudoElementName(token) !== undefined) ||
      !supportedPartSuffix(tokens.slice(part + 1)))
  )
    return false;
  return (
    tokens.length > 0 &&
    (relative || !isTraversal(tokens[0]!)) &&
    !isTraversal(tokens[tokens.length - 1]!) &&
    tokens.every(supportedSelectorToken)
  );
}

function matchesSelectorSupport(nodes: Node[]): boolean {
  try {
    const source = valueParser.stringify(nodes, (node) => {
      if (
        node.type !== 'function' ||
        node.unclosed ||
        cssUnescape(node.value).toLowerCase() !== 'part'
      )
        return;
      // css-what unescapes the argument before returning it. Validate the
      // original spelling so an escaped digit or punctuation can start a name.
      return supportedPartNames(valueParser.stringify(node.nodes))
        ? 'part(_)'
        : 'part()';
    });
    const selectors = parseSelector(source);
    return selectors.length === 1 && supportedSelector(selectors[0]!);
  } catch {
    return false;
  }
}

function matchesDeclaration(
  probe: HTMLElement,
  query: string,
  expected?: string,
): boolean {
  try {
    const sheet = parse(`a{${query}}`);
    const rule = sheet.first;
    if (
      sheet.nodes.length !== 1 ||
      rule?.type !== 'rule' ||
      rule.raws.semicolon
    )
      return false;
    const declarations = rule.nodes.filter((node) => node.type !== 'comment');
    const declaration = declarations[0];
    if (declarations.length !== 1 || declaration?.type !== 'decl') return false;
    const property = cssUnescape(declaration.prop);
    if (
      expected !== undefined &&
      (declaration.prop !== expected || declaration.important)
    )
      return false;
    if (
      property.startsWith('--') &&
      property.length > 2 &&
      !declaration.value.trim()
    )
      return true;
    const name = property.startsWith('--') ? property : property.toLowerCase();
    probe.style.setProperty(name, declaration.value);
    const supported = !!probe.style.getPropertyValue(name);
    probe.style.removeProperty(name);
    return supported;
  } catch {
    return false;
  }
}

const emulatedCSS = new WeakSet<object>();

export function stylesheetSupportsMatches(
  doc: Document,
  query: string,
  allowBareDeclaration = false,
): boolean {
  const css = doc.defaultView?.CSS;
  if (
    css?.supports &&
    !emulatedCSS.has(css) &&
    !css.supports('(spindle-unknown-property: value)')
  ) {
    // @import also allows a bare declaration inside supports().
    return (
      css.supports(query) ||
      (allowBareDeclaration && css.supports(`(${query})`))
    );
  }
  return supportsCondition(doc, query, allowBareDeclaration);
}

function supportsCondition(
  doc: Document,
  query: string,
  allowBareDeclaration = false,
): boolean {
  // Happy DOM's CSS.supports() always returns true. Its declaration parser
  // does validate property names and values, so use that for feature tests.
  const probe = doc.createElement('div');
  function evaluate(nodes: Node[]): boolean {
    const terms = cssTokens(nodes);
    const [first, second] = terms;
    if (
      first?.type === 'word' &&
      terms.some((term) => term.type === 'div' && term.value === ':')
    )
      return matchesDeclaration(probe, valueParser.stringify(nodes));
    if (cssKeyword(first) === 'not') {
      return (
        terms.length === 2 && isConditionTerm(second) && !evaluate([second])
      );
    }
    if (terms.length === 1 && isConditionTerm(first)) {
      if (first.value === '') return evaluate(first.nodes);
      if (first.value.toLowerCase() === 'selector')
        return matchesSelectorSupport(first.nodes);
      return false;
    }
    const operator = cssKeyword(second);
    if (operator !== 'and' && operator !== 'or') return false;
    const operands = conditionOperands(terms, operator);
    if (!operands) return false;
    return operator === 'and'
      ? operands.every((term) => evaluate([term]))
      : operands.some((term) => evaluate([term]));
  }
  const condition = valueParser(query).nodes;
  if (
    !allowBareDeclaration &&
    cssTokens(condition).some(
      (term) => term.type === 'div' && term.value === ':',
    )
  )
    return false;
  return evaluate(condition);
}

export function installHeadlessCSSSupports(
  doc: Document,
  view: NonNullable<Document['defaultView']>,
): void {
  const css = view.CSS;
  if (!css?.supports?.('(spindle-unknown-property: value)')) return;
  css.supports = function (condition: string, value?: string): boolean {
    if (arguments.length === 0)
      throw new TypeError('CSS.supports requires an argument');
    const source = String(condition);
    if (arguments.length === 1) return supportsCondition(doc, source, true);
    const declarationValue = String(value);
    if (!declarationValue) return false;
    return matchesDeclaration(
      doc.createElement('div'),
      `${source}: ${declarationValue}`,
      source,
    );
  };
  // Happy DOM's getter creates a new CSS object on every access. Packaged
  // play also exposes that getter on the realm running the author scripts.
  emulatedCSS.add(css);
  const descriptor = { configurable: true, value: css };
  Object.defineProperty(view, 'CSS', descriptor);
  if (globalThis.document === doc && globalThis.CSS !== css)
    Object.defineProperty(globalThis, 'CSS', descriptor);
}

async function expand(
  source: string,
  url: URL,
  importedFrom: ReadonlySet<string>,
  rawTails: WeakMap<AnyNode, string>,
  active: boolean,
  onImportError?: (error: unknown) => void,
): Promise<Root> {
  let sheet: Root;
  let recovered = false;
  try {
    sheet = parse(source, { from: url.href });
  } catch {
    // Recover import rules even when later declarations are malformed.
    // safeParse always returns a root. Its types also allow a PostCSS document.
    sheet = safeParse(source, { from: url.href }) as Root;
    recovered = true;
  }
  const firstOrdinaryRule = sheet.nodes.findIndex((node) => {
    // The recovery parser can preserve invalid statements as raw text.
    if (node.raws.before && /[^\t\n\f\r ]/.test(node.raws.before)) return true;
    if (node.type === 'comment') return false;
    // Imports only take effect before ordinary rules and block at-rules.
    return (
      node.type !== 'atrule' ||
      !!node.nodes ||
      !['charset', 'layer', 'import'].includes(node.name.toLowerCase())
    );
  });
  const leading = sheet.nodes.slice(
    0,
    firstOrdinaryRule === -1 ? sheet.nodes.length : firstOrdinaryRule,
  );
  // Flattened rules lose their own stylesheet URL in the DOM. Rebase each
  // sheet's declarations before inserting any rules from nested imports.
  const end = leading[leading.length - 1]?.source?.end?.offset ?? 0;
  const original = sheet.source?.input.css ?? source;
  let tail = '';
  let copied = end;
  sheet.walkDecls((declaration) => {
    const value = declaration.raws.value?.raw ?? declaration.value;
    const rebased = rebaseUrls(value, url);
    if (rebased === value) return;
    if (!recovered) {
      declaration.value = rebased;
      return;
    }
    const start = declaration.source?.start?.offset;
    if (start === undefined) return;
    const offset =
      start + declaration.prop.length + (declaration.raws.between?.length ?? 0);
    // The recovery AST may omit or repair text. Replace only values whose
    // source ranges survive recovery verbatim, leaving all other CSS intact.
    if (offset < copied || !original.startsWith(value, offset)) return;
    tail += original.slice(copied, offset) + rebased;
    copied = offset + value.length;
  });
  if (recovered) {
    tail += original.slice(copied);
    for (const node of sheet.nodes.slice(leading.length)) node.remove();
    sheet.raws.after = '';
    if (tail) {
      // Use a node so the original tail moves with the imported rules and
      // stays inside any media or layer wrapper.
      const preserved = comment({ text: '', raws: { before: '' } });
      rawTails.set(preserved, tail);
      sheet.append(preserved);
    }
  }
  for (const node of leading) {
    if (node.type !== 'atrule' || node.name.toLowerCase() !== 'import')
      continue;
    const parts = cssTokens(valueParser(node.params).nodes);
    const href = urlValue(parts.shift());
    const target = href && !/^[\t\n\f\r ]*$/.test(href) && URL.parse(href, url);
    if (!target) {
      node.remove();
      continue;
    }
    target.hash = '';
    if (importedFrom.has(target.href)) {
      node.remove();
      continue;
    }

    const layer =
      parts[0]?.value.toLowerCase() === 'layer' ? parts.shift() : undefined;
    const condition = parts[0];
    if (
      condition?.type === 'function' &&
      condition.value.toLowerCase() === 'supports'
    ) {
      parts.shift();
      if (
        condition.unclosed ||
        !stylesheetSupportsMatches(
          document,
          valueParser.stringify(condition.nodes),
          true,
        )
      ) {
        node.remove();
        continue;
      }
    }
    const media = parts.length ? node.params.slice(parts[0]!.sourceIndex) : '';
    const matchesMedia = active && stylesheetMediaMatches(document, media);
    // Keep available imports wrapped in their query for later viewport changes.
    const asset = await readHeadAsset(target, 'stylesheet').catch(
      (error: unknown) => {
        if (matchesMedia) {
          if (!onImportError) throw error;
          onImportError(error);
        }
        return undefined;
      },
    );
    if (!asset || importedFrom.has(asset.url.href)) {
      node.remove();
      continue;
    }
    const imported = await expand(
      asset.source,
      asset.url,
      new Set(importedFrom).add(asset.url.href),
      rawTails,
      matchesMedia,
      onImportError,
    );
    let replacement = imported.nodes.filter(
      (rule) => rule.type !== 'atrule' || rule.name.toLowerCase() !== 'charset',
    );
    if (media)
      replacement = [
        atRule({ name: 'media', params: media }).append(replacement),
      ];
    if (layer)
      replacement = [
        atRule({
          name: 'layer',
          params:
            layer.type === 'function' ? valueParser.stringify(layer.nodes) : '',
        }).append(replacement),
      ];
    node.replaceWith(...replacement);
  }
  return sheet;
}
