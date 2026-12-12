import { describe, expect, it } from 'vitest';
import {
  analyzeCodeEffectsBatch,
  analyzeStoryCodeEffects,
  parseDeclarations,
  type CodeShapeBindings,
  type ToolingMacro,
} from '../../src/tooling';

const bindings: CodeShapeBindings = {
  $: new Map(
    parseDeclarations('$arr = []').declarations.map((d) => [d.name, d.schema]),
  ),
  '%': new Map(
    parseDeclarations('%queue = []', '%').declarations.map((d) => [
      d.name,
      d.schema,
    ]),
  ),
};
const macros: ToolingMacro[] = [
  { name: 'widget', source: 'builtin', block: true, subMacros: [] },
  { name: 'do', source: 'builtin', block: true, subMacros: [] },
  {
    name: 'for',
    source: 'builtin',
    block: true,
    subMacros: [],
    parameters: [
      { name: 'variables', type: 'names', required: true },
      { name: 'of', type: 'separator' },
      { name: 'list', type: 'expression', required: true },
    ],
  },
];
const analyze = (
  definitions: string,
  content = '{echo "hello"}{$arr.missing}',
  extra = {},
) =>
  analyzeStoryCodeEffects(
    [
      { name: 'Widgets', tags: ['widget'], content: definitions },
      { name: 'Start', content },
    ],
    bindings,
    { macros, ...extra },
  );
const uncertainty = (result: ReturnType<typeof analyze>) =>
  result.effects.flatMap((effect) => effect.uncertain);

it('analyzes SaveTitle as a JavaScript function body (#858)', () => {
  const code = 'Array.prototype.extra = 7; return "Saved";';
  const result = analyzeStoryCodeEffects(
    [{ name: 'SaveTitle', content: code }],
    bindings,
  );
  expect(result.unknown).toEqual([]);
  expect(result.sources).toEqual([
    { passage: 'SaveTitle', code, goal: 'statements', offset: 0 },
  ]);
  expect(uncertainty(result)).toContainEqual(
    expect.objectContaining({ reason: 'prototype-write' }),
  );
  expect(
    analyzeStoryCodeEffects(
      [{ name: 'SaveTitle', content: 'return (' }],
      bindings,
    ).unknown,
  ).toContainEqual(
    expect.objectContaining({ passage: 'SaveTitle', reason: 'syntax' }),
  );
});

it('propagates primitive facts through a reverse-ordered widget chain promptly (#859)', () => {
  const count = 1600;
  const definitions = Array.from({ length: count }, (_, j) => {
    const i = count - j - 1;
    return (
      `{widget "w${i}" @v}` +
      (i === count - 1 ? '' : `{w${i + 1} @v}`) +
      '{@v}{/widget}'
    );
  }).join('');
  const start = performance.now();
  const result = analyze(definitions, '{w0 "hello"}');
  const elapsed = performance.now() - start;
  expect(result.unknown).toEqual([]);
  expect(uncertainty(result)).toEqual([]);
  const scopes = new Set(result.sources.map((source) => source.scope));
  scopes.delete(undefined);
  expect(scopes.size).toBe(count);
  for (const scope of scopes)
    expect(scope?.locals.get('v')).toEqual({ type: 'string' });
  // The previous whole-graph rescans took ~18s for this 65KB input.
  expect(elapsed).toBeLessThan(4000);
}, 15000);

it.each([
  ['{echo "hello"}{echo "world"}', 'string'],
  ['{echo "hello"}{echo 7}', undefined],
  ['{echo "hello"}{echo $arr}', undefined],
])(
  'joins every incoming widget call conservatively: %s (#859)',
  (content, type) => {
    const result = analyze(
      '{widget "inner" @item}{@item}{/widget}' +
        '{widget "echo" @value}{inner @value}{/widget}',
      content,
    );
    expect(result.unknown).toEqual([]);
    expect(
      result.sources
        .find((source) => source.code === '@item')
        ?.scope?.locals.get('item')?.type,
    ).toBe(type);
  },
);

describe('scope-aware whole-story effects (#855)', () => {
  it('keeps harmless literal widget parameters from poisoning unrelated arrays', () => {
    const result = analyze('{widget "echo" @value}{@value}{/widget}');
    expect(uncertainty(result)).toEqual([]);
    expect(result.unknown).toEqual([]);
    expect(
      result.sources
        .find((source) => source.code === '@value')
        ?.scope?.locals.get('value'),
    ).toEqual({ type: 'string' });
    expect(
      analyzeCodeEffectsBatch(
        [{ code: '@value', goal: 'expression' }],
        bindings,
      )[0]?.uncertain,
    ).toEqual([{ start: 0, end: 6, reason: 'escape' }]);
  });

  it.each(['$arr', '%queue', 'window.value', '[$arr]'])(
    'retains uncertainty for a widget argument that may alias an array: %s',
    (argument) => {
      expect(
        uncertainty(
          analyze(
            '{widget "echo" @value}{@value}{/widget}',
            `{echo ${argument}}`,
          ),
        ).length,
      ).toBeGreaterThan(0);
    },
  );

  it('follows literal parameters through nested widget calls', () => {
    const result = analyze(
      '{widget "echo" @value}{inner @value}{/widget}{widget "inner" @item}{@item}{/widget}',
    );
    expect(uncertainty(result)).toEqual([]);
  });

  it('treats the implicit children binding and loop body bindings as unknown', () => {
    expect(
      uncertainty(
        analyze(
          '{widget "echo" @children}{@children}{/widget}',
          '{echo}hello{/echo}',
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      uncertainty(
        analyze(
          '{widget "echo" @value}{for @value of $arr}{@value}{/for}{/widget}',
        ),
      ).length,
    ).toBeGreaterThan(0);
  });

  it('uses the effective definition and gives distinct widgets separate local mutation sets', () => {
    const result = analyze(
      '{widget "echo" @value}{@value}{/widget}{widget "other" @value}{do}@value = $arr{/do}{/widget}',
      '{echo "hello"}',
    );
    const echo = result.sources.findIndex((source) => source.code === '@value');
    expect(result.effects[echo]?.uncertain).toEqual([]);
    const replacement = analyzeStoryCodeEffects(
      [
        {
          name: 'Widgets',
          tags: ['widget'],
          content: '{widget "echo" @value}{@value}{/widget}',
        },
        {
          name: 'StoryInit',
          content: '{widget "ECHO" @value}{do}@value.foo = 1{/do}{/widget}',
        },
        { name: 'Start', content: '{echo $arr}' },
      ],
      bindings,
      { macros },
    );
    expect(replacement.sources.some((source) => source.code === '@value')).toBe(
      false,
    );
    expect(
      replacement.effects.flatMap((effect) => effect.mutations),
    ).toContainEqual(
      expect.objectContaining({
        target: { sigil: '@', name: 'value', path: ['foo'] },
      }),
    );
  });

  it.each([
    '@value = $arr; @value',
    'function change() { @value = $arr }; @value',
    'unknown(@value)',
    '@value.__proto__.extra = 1',
    'Array.prototype.extra = 1',
  ])('retains dangerous nested effects: %s', (code) => {
    expect(
      uncertainty(analyze(`{widget "echo" @value}{do}${code}{/do}{/widget}`))
        .length,
    ).toBeGreaterThan(0);
  });

  it('retains harmless ordinary array calls and includes external code mutations', () => {
    expect(
      uncertainty(
        analyze(
          '{widget "echo" @value}{@value}{/widget}',
          '{echo "hello"}{$arr.includes("x")}',
        ),
      ),
    ).toEqual([]);
    expect(
      uncertainty(
        analyze(
          '{widget "echo" @value}{@value}{/widget}',
          '{echo "hello"}{$arr.includes("x")}',
          {
            sources: [
              { code: '$arr.includes = replacement', goal: 'statements' },
            ],
          },
        ),
      ).some((effect) => effect.reason === 'call'),
    ).toBe(true);
  });

  it('includes executable HTML and propagates extraction uncertainty', () => {
    const result = analyze(
      '{widget "echo" @value}{@value}{/widget}',
      '{echo "hello"}<button onclick="Array.prototype.extra = 1">Go</button>',
    );
    expect(
      uncertainty(result).some((effect) => effect.reason === 'prototype-write'),
    ).toBe(true);
    expect(
      analyze(
        '{widget "echo" @value}{@value}{/widget}',
        '<script src="custom.js"></script>',
      ).unknown.length,
    ).toBeGreaterThan(0);
  });
});

it('reports unknown metadata and invalid native scripts instead of safe omissions', () => {
  expect(
    analyzeStoryCodeEffects(
      [{ name: 'Start', content: '{print unknown($arr)}' }],
      bindings,
    ).unknown,
  ).toContainEqual(expect.objectContaining({ reason: 'macro-definition' }));
  expect(
    analyzeStoryCodeEffects(
      [
        {
          name: 'Start',
          content: '<script type="module">import "./x.js"</script>',
        },
      ],
      bindings,
    ).unknown.length,
  ).toBeGreaterThan(0);
  expect(
    analyze('{widget "echo" @value}{@value}{/widget}', '{echo $arr +}').unknown,
  ).toContainEqual(expect.objectContaining({ reason: 'syntax' }));
});

it.each([
  '{if true}{echo "hello"}',
  '{/if}',
  '<div>Unfinished',
  '{widget "echo" @value}{do}Array.prototype.extra = 1{/do}',
])('keeps incomplete or mismatched markup unknown: %s', (content) => {
  const result = analyze(
    '{widget "echo" @value}{@value}{/widget}' + content,
    '{echo "hello"}',
    {
      macros: [
        ...macros,
        { name: 'if', source: 'builtin', block: true, subMacros: [] },
      ],
    },
  );
  expect(result.unknown).toContainEqual(
    expect.objectContaining({ passage: 'Widgets', reason: 'markup' }),
  );
});

it('keeps recursive, inherited, and callback parameter values unknown', () => {
  expect(
    uncertainty(analyze('{widget "echo" @value}{echo @value}{@value}{/widget}'))
      .length,
  ).toBeGreaterThan(0);
  expect(
    uncertainty(
      analyze(
        '{widget "echo" @value}{inner}{/widget}{widget "inner"}{@value}{/widget}',
      ),
    ).length,
  ).toBeGreaterThan(0);
  expect(
    uncertainty(
      analyze(
        '{widget "echo" @value}{do}function later(value) { return value }{/do}{/widget}',
      ),
    ).length,
  ).toBeGreaterThan(0);
});

it('keeps interpreted markup arguments executable', () => {
  const result = analyze(
    '{widget "echo" @value:markup}{@value}{/widget}',
    '{echo "{do}Array.prototype.extra = 1{/do}"}',
  );
  expect(uncertainty(result)).toContainEqual(
    expect.objectContaining({ reason: 'prototype-write' }),
  );
});

it('maps decoded display sigils and nested widget arguments back to passage text', () => {
  const content = String.raw`{echo "{\u0040value}"}`;
  const result = analyze(
    '{widget "echo" @text:markup}{@text}{/widget}',
    content,
  );
  const display = result.sources.find((source) => source.code === '@value')!;
  expect(
    content.slice(
      display.sourceOffsets![0],
      display.sourceOffsets![display.code.length],
    ),
  ).toBe(String.raw`\u0040value`);
  const nested = analyze(
    '{widget "echo" @text:markup}{@text}{/widget}{widget "inner" @value}{@value}{/widget}',
    String.raw`{echo "{inner (\"x\", $arr.extra = 1)}"}`,
  );
  const argument = nested.sources.find(
    (source) => source.code === '("x", $arr.extra = 1)',
  )!;
  const effect =
    nested.effects[nested.sources.indexOf(argument)]!.mutations[0]!;
  expect(
    String.raw`{echo "{inner (\"x\", $arr.extra = 1)}"}`.slice(
      argument.sourceOffsets![effect.start],
      argument.sourceOffsets![effect.end],
    ),
  ).toBe('$arr.extra');
});

it('includes declaration initializer effects before proving primitive widget arguments', () => {
  const declarationText =
    '$label = "hello"\n$arr = []\n$init = ($label = $arr)';
  const declarations = new Map(
    parseDeclarations(declarationText).declarations.map((declaration) => [
      declaration.name,
      declaration.schema,
    ]),
  );
  const result = analyzeStoryCodeEffects(
    [
      { name: 'StoryVariables', content: declarationText },
      {
        name: 'Widgets',
        tags: ['widget'],
        content: '{widget "echo" @value}{@value}{/widget}',
      },
      { name: 'Start', content: '{echo $label}' },
    ],
    { $: declarations },
    { macros },
  );
  expect(
    result.effects.flatMap((effect) => effect.uncertain).length,
  ).toBeGreaterThan(0);
  expect(result.sources).toContainEqual(
    expect.objectContaining({
      code: '($label = $arr)',
      passage: 'StoryVariables',
    }),
  );
});

it.each(['@value:invalid', '@__proto__'])(
  'keeps an earlier definition when a replacement cannot register: %s',
  (parameter) => {
    const result = analyze(
      `{widget "echo" @value}{do}Array.prototype.extra = 1{/do}{/widget}{widget "echo" ${parameter}}hello{/widget}`,
    );
    expect(uncertainty(result)).toContainEqual(
      expect.objectContaining({ reason: 'prototype-write' }),
    );
    expect(result.unknown).toContainEqual(
      expect.objectContaining({ reason: 'widget-definition' }),
    );
  },
);

it.each([
  '{if false}{widget "echo" @value}hello{/widget}{/if}',
  '{widget "outer"}{widget "echo" @value}hello{/widget}{/widget}',
])('marks conditional or nested registration unknown: %s', (replacement) => {
  const result = analyzeStoryCodeEffects(
    [
      {
        name: 'StoryInit',
        content: `{widget "echo" @value}{do}Array.prototype.extra = 1{/do}{/widget}${replacement}`,
      },
      { name: 'Start', content: '{echo "hello"}' },
    ],
    bindings,
    { macros },
  );
  expect(result.unknown).toContainEqual(
    expect.objectContaining({ reason: 'widget-definition' }),
  );
});
