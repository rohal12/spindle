import type { BrowserWindow, Window } from 'happy-dom';
import { atRule, parse, type Root } from 'postcss';
import valueParser, { type Node } from 'postcss-value-parser';
import { readHeadAsset } from './headless-assets';
import { errorMessage } from './utils/error-message';

/** Expand imports using the stylesheet or document URL as the base. */
export async function expandStylesheetImports(
  source: string,
  base: string,
  { inline = false } = {},
): Promise<string> {
  if (!/@import\b/i.test(source)) return source;
  const url = new URL(base);
  url.hash = '';
  const importedFrom = new Set(inline ? [] : [url.href]);
  return (await expand(source, url, importedFrom))?.toString() ?? source;
}

/** Expand imports before Happy DOM parses a response into a link's sheet. */
export function interceptStylesheetImports(
  settings: Window['happyDOM']['settings']['fetch'],
  pending: Map<string, Error | null>,
): () => void {
  const original = settings.interceptor;
  const expandResponse = async (
    url: string,
    response: Awaited<ReturnType<BrowserWindow['fetch']>>,
    window: BrowserWindow,
  ) => {
    if (!pending.has(url) || !response.ok) return response;
    let text: string;
    try {
      text = await response.text();
      text = await expandStylesheetImports(text, response.url || url);
    } catch (error) {
      pending.set(
        url,
        new Error(
          `spindle: Could not load imports for head stylesheet ${url}: ${errorMessage(error)}`,
        ),
      );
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

function cssUnescape(value: string): string {
  return value.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\s\S]))/gi,
    (_, hex: string | undefined, literal = '') => {
      if (!hex) return /^[\r\n\f]/.test(literal) ? '' : literal;
      const code = Number.parseInt(hex, 16);
      return code && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '\ufffd';
    },
  );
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

function matchesSupports(condition: Node[]): boolean {
  const css = document.defaultView?.CSS;
  const query = valueParser.stringify(condition);
  if (css?.supports && !css.supports('(spindle-unknown-property: value)')) {
    // @import also allows a bare declaration inside supports().
    return css.supports(query) || css.supports(`(${query})`);
  }

  // Happy DOM's CSS.supports() always returns true. Its declaration parser
  // does validate property names and values, so use that for feature tests.
  const probe = document.createElement('div');
  function evaluate(nodes: Node[]): boolean {
    const terms = cssTokens(nodes);
    const [first, second] = terms;
    if (
      first?.type === 'word' &&
      second?.type === 'div' &&
      second.value === ':'
    ) {
      const property = cssUnescape(first.value);
      const value = valueParser.stringify(
        nodes.slice(nodes.indexOf(second) + 1),
      );
      probe.style.setProperty(property, value);
      const supported = !!probe.style.getPropertyValue(property);
      probe.style.removeProperty(property);
      return supported;
    }
    if (first?.type === 'word' && first.value.toLowerCase() === 'not') {
      return (
        terms.length === 2 &&
        second?.type === 'function' &&
        !second.unclosed &&
        !evaluate([second])
      );
    }
    if (terms.length === 1 && first?.type === 'function' && !first.unclosed) {
      if (first.value === '') return evaluate(first.nodes);
      if (first.value.toLowerCase() === 'selector') {
        try {
          probe.matches(valueParser.stringify(first.nodes));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
    const operator = second?.type === 'word' && second.value.toLowerCase();
    if (operator !== 'and' && operator !== 'or') return false;
    if (
      terms.length % 2 === 0 ||
      !terms.every((term, index) =>
        index % 2 === 0
          ? term.type === 'function' && !term.unclosed
          : term.type === 'word' && term.value.toLowerCase() === operator,
      )
    )
      return false;
    const operands = terms.filter((_, index) => index % 2 === 0);
    return operator === 'and'
      ? operands.every((term) => evaluate([term]))
      : operands.some((term) => evaluate([term]));
  }
  return evaluate(condition);
}

async function expand(
  source: string,
  url: URL,
  importedFrom: ReadonlySet<string>,
): Promise<Root | undefined> {
  let sheet;
  try {
    sheet = parse(source, { from: url.href });
  } catch {
    // Let the DOM's own error-tolerant parser handle malformed CSS.
    return undefined;
  }
  for (const node of sheet.nodes.slice()) {
    if (node.type === 'comment') continue;
    if (node.type !== 'atrule') break;
    const name = node.name.toLowerCase();
    if ((name === 'charset' || name === 'layer') && !node.nodes) continue;
    // Imports only take effect before ordinary rules and block at-rules.
    if (name !== 'import' || node.nodes) break;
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
      if (condition.unclosed || !matchesSupports(condition.nodes)) {
        node.remove();
        continue;
      }
    }
    const media = parts.length ? node.params.slice(parts[0]!.sourceIndex) : '';
    const asset = await readHeadAsset(target, 'stylesheet');
    if (importedFrom.has(asset.url.href)) {
      node.remove();
      continue;
    }
    const rules =
      (
        await expand(
          asset.source,
          asset.url,
          new Set(importedFrom).add(asset.url.href),
        )
      )?.nodes.filter(
        (rule) =>
          rule.type !== 'atrule' || rule.name.toLowerCase() !== 'charset',
      ) ?? [];
    let replacement = rules;
    if (media)
      replacement = [
        atRule({ name: 'media', params: media, nodes: replacement }),
      ];
    if (layer)
      replacement = [
        atRule({
          name: 'layer',
          params:
            layer.type === 'function' ? valueParser.stringify(layer.nodes) : '',
          nodes: replacement,
        }),
      ];
    node.replaceWith(...replacement);
  }
  // Flattened rules have no separate stylesheet URL in the DOM. Preserve
  // the base for their images, fonts, and other referenced resources.
  sheet.walkDecls((declaration) => {
    if (!/url\(/i.test(declaration.value)) return;
    const value = valueParser(declaration.value);
    value.walk((part) => {
      if (part.type !== 'function' || part.value.toLowerCase() !== 'url')
        return;
      const href = urlValue(part);
      if (href && !/^(?:[\t\n\f\r ]*$|#|[a-z][\w+.-]*:)/i.test(href)) {
        const absolute = URL.parse(href, url);
        if (!absolute) return false;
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
    declaration.value = value.toString();
  });
  return sheet;
}
