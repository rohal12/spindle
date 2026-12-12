import {
  attributeValues,
  pieceOffset,
  sigilExpressions,
  type TextPiece,
} from './code-check';
import type { CodeEffectsSource } from './js-lexer';
import { isCodeAttribute, splitSigilTemplate } from './markup/code-attributes';
import { decodedAttributeText } from './markup/html-references';
import {
  tokenizeMarkupTolerant,
  type ParseMarkupOptions,
} from './markup/parse';
import { closingTokenIndex, type Span } from './markup/tokens';

export interface HtmlExecutableSource extends CodeEffectsSource {
  kind: 'handler' | 'script' | 'interpolation' | 'javascript-url';
  offset: number;
  /** UTF-16 decoded boundaries into the original markup, including its end. */
  sourceOffsets?: readonly number[];
}

export interface HtmlExecutableUnknown extends Span {
  reason:
    | 'interpolation'
    | 'external-script'
    | 'srcdoc'
    | 'external-html'
    | 'malformed-html'
    | 'dynamic-script'
    | 'module-script'
    | 'encoded-url'
    | 'javascript-document'
    | 'dynamic-html';
}

export interface HtmlExecutableSources {
  sources: HtmlExecutableSource[];
  /** Any entry prevents a complete static effect/safety conclusion. */
  unknown: HtmlExecutableUnknown[];
}

// The browser recognizes these JavaScript MIME essences, as well as module.
const SCRIPT_TYPE =
  /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;
const URL_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'action',
  'formaction',
  'src',
  'data',
]);

/** HTML executable regions only; ordinary passage variable reads stay separate. */
export function htmlExecutableSources(
  source: string,
  options: ParseMarkupOptions = {},
  regions: Iterable<TextPiece> = [],
): HtmlExecutableSources {
  const { tokens, errors } = tokenizeMarkupTolerant(source, options);
  const result: HtmlExecutableSources = { sources: [], unknown: [] };
  const unknown = (
    reason: HtmlExecutableUnknown['reason'],
    start: number,
    end: number,
  ) => {
    result.unknown.push({ reason, start, end });
  };
  for (const error of errors)
    unknown('malformed-html', error.offset, error.end);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type === 'link' && token.display.includes('<')) {
      merge(
        htmlExecutableSources(token.display, options),
        (offset) => token.displayStart + offset,
      );
    }
    if (token.type !== 'html' || token.isClose) continue;
    const tag = token.tag.toLowerCase();
    // SVG animation can synthesize executable href/handler attributes.
    if (tag === 'animate' || tag === 'set')
      unknown('dynamic-html', token.start, token.end);
    const attributes = attributeValues(source, token);
    const byName = new Map(
      attributes.map((attr) => [attr.name.toLowerCase(), attr]),
    );
    for (const { name, value, at } of attributes) {
      const lower = name.toLowerCase();
      const handler = isCodeAttribute(name) && lower.startsWith('on');
      if (!handler && lower !== 'srcdoc' && !URL_ATTRIBUTES.has(lower))
        continue;
      // Runtime code attributes split before decoding, retaining verbatim blocks.
      const expressions = isCodeAttribute(name) ? sigilExpressions(value) : [];
      if (expressions.length) {
        for (const expression of expressions) {
          result.sources.push({
            kind: 'interpolation',
            code: expression.expr,
            goal: 'expression',
            offset: at + expression.at,
          });
        }
        unknown('interpolation', at, at + value.length);
        continue;
      }
      if (lower === 'srcdoc') {
        unknown('srcdoc', at, at + value.length);
        continue;
      }
      if (!isCodeAttribute(name) && value.includes('{')) {
        unknown('interpolation', at, at + value.length);
        continue;
      }
      const decoded = handler
        ? decodeCodeAttribute(value, at)
        : decodedAttributeText(value, at);
      if (handler) {
        result.sources.push({
          kind: 'handler',
          code: decoded.text,
          goal: 'statements',
          offset: at,
          sourceOffsets: decoded.sourceOffsets,
        });
      } else {
        // URL parsing drops ASCII tab/newline and leading C0/space characters.
        const url = decoded.text.replace(/[\t\n\r]/g, '');
        if (/^[\u0000-\u0020]*javascript:/i.test(url)) {
          const colon = decoded.text.indexOf(':');
          if (decoded.text.includes('%') || /[\t\n\r]/.test(decoded.text)) {
            unknown('encoded-url', at, at + value.length);
            continue;
          }
          unknown('javascript-document', at, at + value.length);
          result.sources.push({
            kind: 'javascript-url',
            code: decoded.text.slice(colon + 1),
            goal: 'statements',
            offset: decoded.sourceOffsets[colon + 1]!,
            sourceOffsets: decoded.sourceOffsets.slice(colon + 1),
          });
        } else if (
          (tag === 'iframe' && lower === 'src') ||
          (tag === 'object' && lower === 'data') ||
          (tag === 'embed' && lower === 'src')
        ) {
          unknown('external-html', at, at + value.length);
        }
      }
    }
    if (tag !== 'script') continue;
    const type = byName.get('type');
    if (type?.value.includes('{')) {
      unknown('dynamic-script', token.start, token.end);
    } else {
      const mime = type ? decodedAttributeText(type.value).text.trim() : '';
      if (mime.toLowerCase() === 'module')
        unknown('module-script', token.start, token.end);
      else if (mime && !SCRIPT_TYPE.test(mime)) continue;
    }
    const external = token.attributeSpans.find(({ name }) =>
      ['src', 'href', 'xlink:href'].includes(name.toLowerCase()),
    );
    if (external)
      unknown(
        'external-script',
        external.valueStart ?? external.nameStart,
        external.valueEnd ?? external.nameEnd,
      );
    const close = closingTokenIndex(tokens, i + 1, 'html', 'script');
    const end = tokens[close]?.start ?? source.length;
    if (close === tokens.length) unknown('malformed-html', token.start, end);
    const body = tokens.slice(i + 1, close);
    if (
      body.some(
        (part) =>
          part.type !== 'text' ||
          part.value !== source.slice(part.start, part.end),
      )
    ) {
      unknown('dynamic-script', token.end, end);
    } else if (!external) {
      result.sources.push({
        kind: 'script',
        code: source.slice(token.end, end),
        goal: 'statements',
        offset: token.end,
      });
    }
    i = close;
  }
  for (const region of regions) {
    // Attribute strings are text, even when their values contain HTML tags.
    if (region.where.includes(' attribute of <') || !region.text.includes('<'))
      continue;
    merge(htmlExecutableSources(region.text, options), (offset) =>
      pieceOffset(region, offset),
    );
  }
  result.sources.sort((a, b) => a.offset - b.offset);
  result.unknown.sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  result.sources = result.sources.filter((part) => {
    const key = JSON.stringify([
      part.kind,
      part.offset,
      part.code,
      part.sourceOffsets,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  result.unknown = result.unknown.filter((part) => {
    const key = JSON.stringify(part);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return result;

  function merge(
    nested: HtmlExecutableSources,
    toRoot: (offset: number) => number,
  ) {
    for (const part of nested.sources) {
      result.sources.push({
        ...part,
        offset: toRoot(part.offset),
        sourceOffsets: Array.from({ length: part.code.length + 1 }, (_, i) =>
          toRoot(pieceOffset(part, i)),
        ),
      });
    }
    for (const part of nested.unknown) {
      result.unknown.push({
        ...part,
        start: toRoot(part.start),
        end: toRoot(part.end),
      });
    }
  }
}

/** Match interpolateCode: only literal segments are entity-decoded. */
function decodeCodeAttribute(value: string, at: number) {
  let text = '';
  const sourceOffsets: number[] = [];
  let cursor = at;
  for (const part of splitSigilTemplate(value)) {
    const raw =
      'text' in part ? part.text : 'verbatim' in part ? part.verbatim : '';
    const decoded =
      'text' in part
        ? decodedAttributeText(raw, cursor)
        : {
            text: raw,
            sourceOffsets: Array.from(
              { length: raw.length + 1 },
              (_, i) => cursor + i,
            ),
          };
    text += decoded.text;
    for (let i = 0; i < decoded.text.length; i++)
      sourceOffsets.push(decoded.sourceOffsets[i]!);
    cursor += raw.length;
  }
  sourceOffsets.push(cursor);
  return { text, sourceOffsets };
}
