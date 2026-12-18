import { expect, it, vi } from 'vitest';
import * as tooling from '../../src/tooling';
import { getMacroRegistry } from '../../src/registry';

const macros = getMacroRegistry();
const bindings: tooling.CodeShapeBindings = {
  $: new Map([['arr', { type: 'array' }]]),
};

it.each([
  ['<div>', '</div>'],
  ['{if false}{else}', '{/if}'],
])(
  'analyzes wide paired children in %s (#871)',
  (open, close) => {
    const content = open + '<br>'.repeat(150_000) + '{$arr}' + close;
    const result = tooling.analyzeStoryCodeEffects(
      [{ name: 'Start', content }],
      bindings,
      { macros },
    );
    expect(result.unknown).toEqual([]);
    expect(result.sources).toContainEqual({
      passage: 'Start',
      code: '$arr',
      goal: 'expression',
      offset: content.indexOf('$arr'),
    });
  },
  15000,
);

it.each([
  ['button displays', '{button "{$arr}"}x{/button}\n', '$arr', '$arr'],
  [
    'button widget arguments',
    String.raw`{button "{echo \"x\"}"}x{/button}` + '\n',
    '"x"',
    String.raw`\"x\"`,
  ],
  ['attribute displays', '<span title="{$arr}">x</span>\n', '$arr', '$arr'],
  [
    'attribute widget arguments',
    `<span title='{echo "x"}'>x</span>\n`,
    '"x"',
    '"x"',
  ],
])(
  'bounds region lookups for repeated %s (#872)',
  (_name, label, code, written) => {
    const count = 500;
    const content = label.repeat(count);
    const original = tooling.passagePieces;
    let reads = 0;
    const spy = vi
      .spyOn(tooling, 'passagePieces')
      .mockImplementation((...args) =>
        original(...args).map((piece) =>
          piece.kind !== 'text'
            ? piece
            : new Proxy(piece, {
                get(target, key, receiver) {
                  if (key === 'offset' || key === 'sourceOffsets') reads++;
                  return Reflect.get(target, key, receiver);
                },
              }),
        ),
      );
    let result;
    try {
      result = tooling.analyzeStoryCodeEffects(
        [
          {
            name: 'Widgets',
            tags: ['widget'],
            content: '{widget "echo" @value}{@value}{/widget}',
          },
          { name: 'Start', content },
        ],
        bindings,
        { macros },
      );
    } finally {
      spy.mockRestore();
    }
    expect(result.unknown).toEqual([]);
    const sources = result.sources.filter(
      (source) => source.passage === 'Start',
    );
    expect(sources).toHaveLength(count);
    for (const [index, source] of sources.entries()) {
      expect(source.code).toBe(code);
      const at = index * label.length + label.indexOf(written);
      expect(source.offset).toBe(at);
      expect(tooling.pieceOffset(source, code.length)).toBe(
        at + written.length,
      );
    }
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(count * 50);
  },
);

it('indexes decoded boundaries within a long label (#872)', () => {
  const count = 1000;
  const content =
    String.raw`{echo "\u{1F600}{\u0040value} ` +
    '{@value} '.repeat(count) +
    '"}';
  const indexOf = Array.prototype.indexOf;
  let searched = 0;
  const spy = vi.spyOn(Array.prototype, 'indexOf').mockImplementation(function (
    this: unknown[],
    ...args: Parameters<typeof indexOf>
  ) {
    if (typeof this[0] === 'number') searched += this.length;
    return indexOf.apply(this, args);
  });
  let result;
  try {
    result = tooling.analyzeStoryCodeEffects(
      [
        {
          name: 'Widgets',
          tags: ['widget'],
          content: '{widget "echo" @text:markup}{@text}{/widget}',
        },
        { name: 'Start', content },
      ],
      bindings,
      { macros },
    );
  } finally {
    spy.mockRestore();
  }
  expect(result.unknown).toEqual([]);
  const sources = result.sources.filter((source) => source.code === '@value');
  expect(sources).toHaveLength(count + 1);
  for (const source of sources) {
    const written = content.slice(
      source.offset,
      tooling.pieceOffset(source, 6),
    );
    expect(['@value', String.raw`\u0040value`]).toContain(written);
  }
  expect(searched).toBeLessThan(content.length * 10);
});
