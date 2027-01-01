import { describe, expect, it } from 'vitest';
import * as prettier from 'prettier';
import { formatPassage } from '../../src/format/format-passage';

const fmt = (text: string) =>
  formatPassage(text, { prettier, maxLineLength: 20 });

describe('literal Markdown code survives formatting (#567)', () => {
  it.each([
    ['long source', '```python\nprint("hello world from the story")\n```\n'],
    ['tabs and trailing whitespace', '```\n\tline\t  \n \t\n```\n'],
    ['HTML-looking code', '```html\n<div>\n<span>a    </span>\n</div>\n```\n'],
    ['fence in HTML', '<div>\n```\n\tcode    \n```\n</div>\n'],
    ['longer fence', '````\n```\n\tcode    \n~~~\n````\n'],
    ['mismatched closer', '~~~\n```\n\tcode    \n~~~\n'],
    ['indented fence', '  ```\n    code    \n  ```\n'],
    [
      'nested macro document',
      '{if $x}\n{if $y}\n```\n\tcode    \n```\n{/if}\n{/if}\n',
    ],
    [
      'list document',
      '{if $x}\n      - item\n\n        ```\n        \tcode    \n        ```\n{/if}\n',
    ],
    ['unclosed fence', '```\ncode    \n\n'],
    ['unclosed macro fence', '{if $x}\n```\ncode    \n{/if}\nAfter   \n'],
  ])('preserves %s', async (_name, input) => {
    const output = await fmt(input);
    if (_name === 'nested macro document') {
      expect(output).toBe(
        '{if $x}\n  {if $y}\n```\n\tcode    \n```\n  {/if}\n{/if}\n',
      );
    } else if (_name === 'unclosed macro fence') {
      expect(output).toBe('{if $x}\n```\ncode    \n{/if}\nAfter\n');
    } else {
      expect(output).toBe(input);
    }
    expect(await fmt(output)).toBe(output);
  });

  it('keeps CRLF code content', async () => {
    const input = '```\r\n\tcode    \r\n```\r\n';
    expect(await fmt(input)).toBe(input);
  });

  it('still wraps prose outside the code block', async () => {
    expect(
      await fmt(
        '```\nlong literal source text\n```\naaa bbb ccc ddd eee fff\n',
      ),
    ).toBe('```\nlong literal source text\n```\naaa bbb ccc ddd eee\nfff\n');
  });

  it.each([
    '`two  \n    words`\n',
    '{if true}\n  Before ``one\n\t  two`` after\n{/if}\n',
    '> `quoted\n>   code`\n',
  ])('preserves multiline code-span text in %j (#1249)', async (input) => {
    expect(await fmt(input)).toBe(input);
  });

  it('keeps mixed prose and inline HTML stable under wrapping (#1250)', async () => {
    const input = 'A *short <em>inline phrase</em> with italics* inside prose.';
    const format = (text: string) =>
      formatPassage(text, { prettier, maxLineLength: 14 });
    const output = await format(input);
    expect(output).toBe(input + '\n');
    expect(await format(output)).toBe(output);
  });
});

describe('whitespace-sensitive HTML survives formatting (#569)', () => {
  it.each([
    '<pre>\na    \n b\n</pre>\n',
    '<textarea>\na    \n b\n</textarea>\n',
    '<div style="white-space: pre-wrap">\na    \n b\n</div>\n',
    '<div>\n<pre>\na    \n b\n</pre>\n</div>\n',
    '<div>\n<pre>a    </pre>\n</div>\n',
    '<pre>\tlong literal source text    </pre>\n',
    '<pre><span>hello</span>\n\t literal    \n</pre>\n',
    '<textarea><span>hello</span>\n\t literal    \n</textarea>\n',
    '<div style="white-space: pre-wrap"><b>hello</b>\n\t literal    \n</div>\n',
    '<DIV STYLE="white-space: pre">\tlong literal source text    </DIV>\n',
    '<div\n  STYLE="white-space: pre-wrap">\n\t literal    \n</div>\n',
    'Before <pre><span>hello</span>\n\t literal    \n</pre> after\n',
    '- <pre><span>hello</span>\n  literal    \n  </pre>\n  continuation\n',
    '{if true}\n  - <pre>text</pre>\n    continuation\n{/if}\n',
    '<textarea>\tlong literal source text    </textarea>\n',
    '<div style="white-space: pre">\tlong literal source text    </div>\n',
    'Before <pre>\tlong literal source text    </pre> after\n',
  ])('preserves %j', async (input) => {
    expect(await fmt(input)).toBe(input);
    expect(await fmt(await fmt(input))).toBe(input);
  });
});

it.each([
  '<p><span style="white-space-collapse: preserve">alpha     bravo     charlie     delta</span></p>',
  '<p><span style="white-space&#58; pre">alpha     bravo     charlie     delta</span></p>',
  '<p><span style="&#119;hite-space: pre">alpha     bravo     charlie     delta</span></p>',
  '<xmp>alpha     bravo     charlie\n    delta</xmp>',
])('preserves literal whitespace in %j (#1204)', async (input) => {
  const suffix = '\naaa bbb ccc ddd eee fff\n';
  const output = await fmt(input + suffix);
  expect(output).toBe(input + '\naaa bbb ccc ddd eee\nfff\n');
  expect(await fmt(output)).toBe(output);
});

it.each([
  '<math>\n<mtext>first     second</mtext>\n</math>\n',
  '<div>\n<math><mrow><mtext>first\n\t second    </mtext></mrow></math>\n</div>\n',
  '{if true}\n<math><mtext>first     second</mtext></math>\n{/if}\n',
])('preserves MathML text whitespace in %j (#1191)', async (input) => {
  const output = await fmt(input);
  expect(output.match(/<math>[\s\S]*?<\/math>/)?.[0]).toBe(
    input.match(/<math>[\s\S]*?<\/math>/)?.[0],
  );
  expect(await fmt(output)).toBe(output);
});

it.each([
  '<style>p::before { content: "a long string that needs no line breaks"; }</style>',
  'Before <STYLE>p { background: url("an image with spaces.png"); }</STYLE> after',
])(
  'keeps inline CSS strings intact while wrapping prose (#1194)',
  async (input) => {
    const expected = input + '\naaa bbb ccc ddd eee\nfff\n';
    const output = await fmt(input + '\naaa bbb ccc ddd eee fff\n');
    expect(output).toBe(expected);
    expect(await fmt(output)).toBe(expected);
  },
);
