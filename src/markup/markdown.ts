import { micromark, parse, postprocess, preprocess } from 'micromark';
import type {
  Code,
  Construct,
  Extension,
  Options,
  Resolver,
  TokenizeContext,
} from 'micromark-util-types';
import { gfmTable, gfmTableHtml } from 'micromark-extension-gfm-table';
import {
  gfmStrikethrough,
  gfmStrikethroughHtml,
} from 'micromark-extension-gfm-strikethrough';

/**
 * micromark options for spindle's markdown: CommonMark with GFM tables and
 * strikethrough, raw HTML passed through, and no indented code.
 *
 * When `inline` is true, block-level constructs (lists, headings, blockquotes,
 * thematic breaks, fenced code, tables) are disabled.  This is used when
 * rendering content inside inline HTML elements like `<span>` where
 * block-level output is invalid. Fences then read as code spans.
 */
export function markdownOptions(options?: { inline?: boolean }): Options {
  const disabled: string[] = ['codeIndented'];
  if (options?.inline) {
    disabled.push(
      'list',
      'headingAtx',
      'setextUnderline',
      'thematicBreak',
      'blockQuote',
      'codeFenced',
      'table',
    );
  }
  return {
    allowDangerousHtml: true,
    extensions: [
      gfmTable(),
      gfmStrikethrough(),
      { disable: { null: disabled } },
    ],
    htmlExtensions: [gfmTableHtml(), gfmStrikethroughHtml()],
  };
}

/**
 * Parse a text string as CommonMark markdown and return an HTML string, as
 * micromark does with `markdownOptions`, but in about linear time (see
 * `unclosedHtml` and `textData`).
 */
export function markdownToHtml(
  text: string,
  options?: { inline?: boolean },
): string {
  return micromark(text, boundedMarkdownOptions(text, options));
}

/** Share bounded tokenization with scans that need source token offsets. */
export function boundedMarkdownOptions(
  text: string,
  options?: { inline?: boolean },
): Options {
  const base = markdownOptions(options);
  return {
    ...base,
    extensions: [...(base.extensions ?? []), unclosedHtml(text), textData],
  };
}

export function markdownEvents(text: string) {
  return postprocess(
    parse(boundedMarkdownOptions(text))
      .document()
      .write(preprocess()(text, undefined, true)),
  );
}

/** Join a data token just read to a data token right before it. */
const joinData: Resolver = (events) => {
  const at = events.length - 2;
  const before = events[at - 1];
  if (before && before[0] === 'exit' && before[1].type === 'data') {
    before[1].end = events[at]![1].end;
    events.length = at;
  }
  return events;
};

/**
 * Text that no construct takes, read as data joined to the data before it.
 *
 * Where every text construct fails at a character (a `!` without `[`, a `]`
 * without a label, a `\` before a letter, an unclosed `<!--`), micromark
 * reads it, on to the next character a construct may start at, as a new data
 * token. Runs of data tokens are joined only after the paragraph is read,
 * each run by splicing the paragraph's whole list of events: time quadratic
 * in the number of runs where other tokens part them (`\]a!` repeated: an
 * escape, data `a`, data `!`), and erratically so, as the cost of moving
 * the list's elements depends on where the garbage collector keeps it.
 *
 * Tried where micromark's text tries constructs, after all of them (as a
 * construct of every character), this reads that data as micromark would
 * and joins it to the data before it at once, at the end of the list.
 */
const textData: Extension = {
  text: {
    null: {
      name: 'textData',
      tokenize(effects, ok) {
        const self = this;
        const constructs = this.parser.constructs.text;

        /** Whether a construct may start at `code`, as micromark's text asks. */
        function atBreak(code: Code): boolean {
          if (code === null) return true;
          const list = constructs[code] ?? [];
          return (Array.isArray(list) ? list : [list]).some(
            (item) => !item.previous || item.previous.call(self, self.previous),
          );
        }

        function data(code: Code) {
          if (atBreak(code)) {
            effects.exit('data');
            return ok(code);
          }
          effects.consume(code);
          return data;
        }

        return (code) => {
          effects.enter('data');
          effects.consume(code);
          return data;
        };
      },
      resolveTo: joinData,
    },
  },
};

/** Characters of an email autolink's local part (micromark's `asciiAtext`). */
const ATEXT = /[#-'*+\--9=?A-Z^-~]/;
const ALPHANUMERIC = /[0-9A-Za-z]/;
const ALPHA = /[A-Za-z]/;

/**
 * Inline raw HTML that can't be closed in `text`, read as the text it is.
 *
 * At a `<` opening a comment (`<!--`), a processing instruction (`<?`), a
 * CDATA section (`<![CDATA[`) or a declaration (`<!` and a letter), micromark
 * reads on for the closer (`-->`, `?>`, `]]>`, `>`) to the end of the
 * paragraph, and without one the `<` is text. Many such openers took time
 * quadratic in their number. Check micromark's own HTML construct once and
 * remember failures per closer and text tokenizer. That tokenizer sees only
 * the current paragraph (or table cell), including container skips: a closer
 * elsewhere in the document cannot make us rescan its suffix at every `<`.
 *
 * It is tried exactly where micromark tries raw HTML: not in code, link
 * destinations or HTML blocks (which start at a line start and run to their
 * end condition or the end of the document), whose output stays micromark's.
 * A `<?` may begin an email autolink (`<?a@b.c>`, tried before raw HTML),
 * which it then leaves to micromark.
 */
function unclosedHtml(text: string): Extension {
  // micromark drops a byte order mark, which offsets don't count
  const shift = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const failures = new WeakMap<TokenizeContext, Set<string>>();

  /** Which potentially unbounded HTML construct opens at `p`. */
  function opener(p: number): string | undefined {
    if (text[p] !== '<') return undefined;
    if (text.startsWith('<!--', p)) return '-->';
    if (text.startsWith('<![CDATA[', p)) return ']]>';
    if (text[p + 1] === '!' && ALPHA.test(text[p + 2] ?? '')) {
      return '>';
    }
    if (text[p + 1] === '?') return '?>';
    return undefined;
  }

  /** Whether an email autolink opens at `p`, as micromark reads one. */
  function emailAutolink(p: number): boolean {
    let i = p + 1;
    while (ATEXT.test(text[i] ?? '')) i++;
    if (text[i] !== '@') return false;
    i++;
    let size = 0;
    let state: 'atSignOrDot' | 'label' | 'value' = 'atSignOrDot';
    for (;;) {
      const c = text[i] ?? '';
      if (state === 'atSignOrDot') {
        if (!ALPHANUMERIC.test(c)) return false;
        state = 'label';
      } else if (state === 'label') {
        if (c === '>') return true;
        if (c === '.') {
          i++;
          size = 0;
          state = 'atSignOrDot';
        } else {
          state = 'value';
        }
      } else {
        if (!((c === '-' || ALPHANUMERIC.test(c)) && size++ < 63)) {
          return false;
        }
        i++;
        state = c === '-' ? 'value' : 'label';
      }
    }
  }

  const construct: Construct = {
    name: 'unclosedHtml',
    resolveTo: joinData,
    tokenize(effects, ok, nok) {
      const at = this.now().offset + shift;
      const kind = opener(at);
      const self = this;
      const data = (code: Code) => {
        if (kind === '?>' && emailAutolink(at)) return nok(code);
        effects.enter('data');
        effects.consume(code);
        effects.exit('data');
        return ok;
      };
      return (code) => {
        if (code !== 60 || !kind) return nok(code);
        if (failures.get(self)?.has(kind)) return data(code);
        const constructs = self.parser.constructs.text[60] ?? [];
        const html = (
          Array.isArray(constructs) ? constructs : [constructs]
        ).find((item) => item.name === 'htmlText');
        if (!html) return nok(code);
        return effects.check(html, nok, (code) => {
          let failed = failures.get(self);
          if (!failed) failures.set(self, (failed = new Set()));
          failed.add(kind);
          return data(code);
        })(code);
      };
    },
  };
  return { text: { 60: construct } };
}
