import { describe, expect, it } from 'vitest';
import {
  analyzeCodeEffectsBatch,
  htmlExecutableSources,
  passagePieces,
  pieceOffset,
  variableReferences,
} from '../../src/tooling';

describe('HTML executable sources (#854)', () => {
  it('exposes native handlers without inventing ordinary sigil references', () => {
    const markup = '<button onclick="Array.prototype.foo = 7">Native</button>';
    const result = htmlExecutableSources(markup);
    expect(result.unknown).toEqual([]);
    expect(result.sources).toMatchObject([
      {
        kind: 'handler',
        code: 'Array.prototype.foo = 7',
        goal: 'statements',
        offset: 17,
      },
    ]);
    expect(analyzeCodeEffectsBatch(result.sources, {})[0]!.uncertain).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'prototype-write' }),
      ]),
    );
    expect(passagePieces(markup)).toEqual([]);
    expect(variableReferences(markup)).toEqual([]);
  });

  it('maps browser-decoded handler boundaries including astral references', () => {
    const markup =
      '<b onclick="x=&#x1f600;; Array.prototype.foo &#61; &quot;x&quot;">';
    const result = htmlExecutableSources(markup);
    expect(result.unknown).toEqual([]);
    const source = result.sources[0]!;
    expect(source.code).toBe('x=😀; Array.prototype.foo = "x"');
    expect(pieceOffset(source, 2)).toBe(markup.indexOf('&#x1f600;'));
    expect(pieceOffset(source, 3)).toBe(markup.indexOf('&#x1f600;'));
    expect(pieceOffset(source, source.code.indexOf(' = ') + 1)).toBe(
      markup.indexOf('&#61;'),
    );
    expect(pieceOffset(source, source.code.length)).toBe(markup.indexOf('\">'));
  });

  it('keeps attribute-mode ambiguous ampersands and verbatim code blocks', () => {
    const result = htmlExecutableSources(
      '<b onclick="x=\'&notit; &copy= &copy;\'; {$(x &amp; y)}">',
    );
    expect(result.sources[0]!.code).toBe(
      "x='&notit; &copy= ©'; {$(x &amp; y)}",
    );
    expect(result.unknown).toEqual([]);
  });

  it('reports unknown assembled handlers while retaining interpolation expressions', () => {
    const markup = '<button onclick="Array.prototype.foo = {$n + 1}; {$code}">';
    const result = htmlExecutableSources(markup);
    expect(
      result.sources.map(({ kind, code, goal }) => ({ kind, code, goal })),
    ).toEqual([
      { kind: 'interpolation', code: '$n + 1', goal: 'expression' },
      { kind: 'interpolation', code: '$code', goal: 'expression' },
    ]);
    expect(result.unknown).toEqual([
      { reason: 'interpolation', start: 17, end: markup.indexOf('\">') },
    ]);
    expect(pieceOffset(result.sources[0]!, 0)).toBe(markup.indexOf('$n'));
  });

  it('extracts raw scripts and javascript URLs but excludes non-executable attributes and data scripts', () => {
    const markup =
      '<script>Array.prototype.foo = "&amp;";</script>' +
      '<script type="application/json">{"x":1}</script>' +
      '<i title="Array.prototype.foo = 2" pattern="a{2}" style="x:y"></i>' +
      '<a href="java&#115;cript:Array.prototype.foo=3">Go</a>';
    const result = htmlExecutableSources(markup);
    expect(result.unknown.map(({ reason }) => reason)).toEqual([
      'javascript-document',
    ]);
    expect(result.sources.map(({ kind, code }) => ({ kind, code }))).toEqual([
      { kind: 'script', code: 'Array.prototype.foo = "&amp;";' },
      { kind: 'javascript-url', code: 'Array.prototype.foo=3' },
    ]);
    expect(pieceOffset(result.sources[1]!, 0)).toBe(
      markup.lastIndexOf('Array.prototype'),
    );
  });

  it('keeps usable sources while explicitly rejecting incomplete, external and generated code', () => {
    const result = htmlExecutableSources(
      '<button onclick="x=1"></button>' +
        '<iframe srcdoc="&lt;script>x()&lt;/script>"></iframe>' +
        '<script src="code.js"></script><script>{$code}</script><b onclick="unterminated',
    );
    expect(result.sources[0]!.code).toBe('x=1');
    expect(result.unknown.map(({ reason }) => reason)).toEqual(
      expect.arrayContaining([
        'srcdoc',
        'external-script',
        'dynamic-script',
        'malformed-html',
      ]),
    );
  });

  it('uses only the first duplicate attribute and accepts tolerant unpaired HTML', () => {
    const result = htmlExecutableSources(
      '<B ONCLICK=x=1 onclick="x=2"><script>x=3',
    );
    expect(result.sources.map(({ code }) => code)).toEqual(['x=1', 'x=3']);
    expect(result.unknown.map(({ reason }) => reason)).toContain(
      'malformed-html',
    );
  });
  it('flags normalized javascript URLs and module dependencies as unknown', () => {
    const result = htmlExecutableSources(
      '<a href="java&#10;script:x=1">Go</a>' +
        '<script type="module">import "./side-effect.js";</script>',
    );
    expect(result.unknown.map(({ reason }) => reason)).toEqual([
      'encoded-url',
      'module-script',
    ]);
  });

  it('finds handlers inside metadata-declared markup strings and maps escaped offsets', () => {
    const markup = `{label '<button onclick="Array.prototype.foo=7">X</button>'}`;
    const result = htmlExecutableSources(markup, {
      macros: [
        {
          name: 'label',
          block: false,
          subMacros: [],
          parameters: [{ name: 'label', type: 'string', holds: 'markup' }],
        },
      ],
    });
    expect(result.unknown).toEqual([]);
    expect(result.sources[0]!.code).toBe('Array.prototype.foo=7');
    expect(pieceOffset(result.sources[0]!, 0)).toBe(
      markup.indexOf('Array.prototype'),
    );
  });

  it('preserves the runtime attribute preprocessing map when decoding references', () => {
    const markup = '<b onclick="x=1;\r\nx=2;\rx=3;/*\0&amp;*/">';
    const source = htmlExecutableSources(markup).sources[0]!;
    expect(source.code).toBe('x=1;\nx=2;\nx=3;/*\uFFFD&*/');
    expect(pieceOffset(source, source.code.indexOf('\n'))).toBe(
      markup.indexOf('\r'),
    );
    expect(pieceOffset(source, source.code.indexOf('x=2'))).toBe(
      markup.indexOf('x=2'),
    );
  });
  it('does not classify an interpolated javascript URL as static code', () => {
    const result = htmlExecutableSources('<a href="javascript:{$code}">Go</a>');
    expect(result.sources).toEqual([]);
    expect(result.unknown.map(({ reason }) => reason)).toEqual([
      'interpolation',
    ]);
  });

  it('visits a handler in a link label with sigil markup only once', () => {
    const result = htmlExecutableSources(
      '[[<button onclick="Array.prototype.foo=7">{$label}</button>->Hall]]',
    );
    expect(
      result.sources.filter(({ kind }) => kind === 'handler'),
    ).toHaveLength(1);
    expect(result.unknown).toEqual([]);
  });
  it.each(['href', 'xlink:href', 'src'])(
    'flags script %s external code including SVG scripts',
    (attribute) => {
      const markup = `<svg><script ${attribute}="data:text/javascript,Array.prototype.foo=7"></script></svg>`;
      const result = htmlExecutableSources(markup);
      expect(result.sources).toEqual([]);
      expect(result.unknown.map(({ reason }) => reason)).toEqual([
        'external-script',
      ]);
    },
  );

  it('flags a script with a valueless external source attribute', () => {
    expect(
      htmlExecutableSources('<script src></script>').unknown.map(
        ({ reason }) => reason,
      ),
    ).toEqual(['external-script']);
  });

  it('flags executable URL string completions that can create a document', () => {
    const result = htmlExecutableSources(
      '<iframe src="javascript:\'&lt;script>parent.test=9&lt;/script>\'"></iframe>',
    );
    expect(result.sources[0]!.code).toBe("'<script>parent.test=9</script>'");
    expect(result.unknown.map(({ reason }) => reason)).toEqual([
      'javascript-document',
    ]);
  });
  it.each(['set', 'animate'])(
    'flags SVG %s that can synthesize executable attributes',
    (tag) => {
      const result = htmlExecutableSources(
        `<svg><a href="#"><${tag} attributeName="href" to="javascript:window.test=9" begin="0s"/></a></svg>`,
      );
      expect(result.unknown.map(({ reason }) => reason)).toEqual([
        'dynamic-html',
      ]);
    },
  );
});
