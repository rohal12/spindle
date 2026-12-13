import { expect, it } from 'vitest';
import { getMacroRegistry } from '../../src/registry';
import {
  analyzeStoryCodeEffects,
  parseDeclarations,
  type StoryCodeEffectsOptions,
} from '../../src/tooling';

const bindings = {
  $: new Map(
    parseDeclarations(
      '$flags=[]\n$buildings=[{name:"Smelter"}]',
    ).declarations.map((declaration) => [declaration.name, declaration.schema]),
  ),
  '%': new Map(),
};
const analyze = (
  body = '<li>{@building.name}</li>',
  iteration = '{BuildingRow @b}',
  options: StoryCodeEffectsOptions = {},
) =>
  analyzeStoryCodeEffects(
    [
      {
        name: 'Widgets',
        tags: ['widget'],
        content: `{widget "BuildingRow" @building}${body}{/widget}`,
      },
      {
        name: 'Start',
        content:
          `{for @b of $buildings}${iteration}{/for}` +
          '{if $flags.missing}bad{/if}',
      },
    ],
    bindings,
    { macros: getMacroRegistry(), ...options },
  );
const uncertainty = (result: ReturnType<typeof analyze>) =>
  result.effects.flatMap((effect) => effect.uncertain);

it('preserves unrelated shape conclusions through a readonly loop and widget (#869)', () => {
  const result = analyze();
  expect(result.unknown).toEqual([]);
  expect(result.effects.flatMap((effect) => effect.mutations)).toEqual([]);
  expect(result.sources.map((source) => source.code)).toEqual(
    expect.arrayContaining([
      '$buildings',
      '@b',
      '@building.name',
      '$flags.missing',
    ]),
  );
  expect(uncertainty(result)).toEqual([]);
});

it.each([
  '{do}@building.name = "changed"{/do}',
  '{do}const alias = @building{/do}',
  '{do}unknown(@building){/do}',
  '{do}Array.prototype.extra = 1{/do}',
  '{@building}',
])('retains uncertainty for unsafe widget consumption: %s (#869)', (body) => {
  expect(uncertainty(analyze(body)).length).toBeGreaterThan(0);
});

it.each([
  '{do}@b.name = "changed"{/do}{BuildingRow @b}',
  '{do}const alias = @b{/do}{BuildingRow @b}',
  '{do}unknown(@b){/do}{BuildingRow @b}',
  '{do}Array.prototype.extra = 1{/do}{BuildingRow @b}',
])('retains uncertainty for unsafe loop aliases: %s (#869)', (iteration) => {
  expect(uncertainty(analyze(undefined, iteration)).length).toBeGreaterThan(0);
});

it('retains uncertainty when user code replaces for (#869)', () => {
  const result = analyze(undefined, undefined, {
    macros: [
      ...getMacroRegistry(),
      {
        name: 'for',
        source: 'user',
        block: true,
        subMacros: [],
        parameters: [
          { name: 'variables', type: 'names', required: true },
          { name: 'of', type: 'separator' },
          { name: 'list', type: 'expression', required: true },
        ],
      },
    ],
  });
  expect(uncertainty(result).length).toBeGreaterThan(0);
});

it('keeps ignored extra for bindings unknown (#869)', () => {
  const result = analyzeStoryCodeEffects(
    [
      {
        name: 'Start',
        content: '{for @i,@j,@x of [0]}{do}const alias=@x{/do}{/for}',
      },
    ],
    bindings,
    { macros: getMacroRegistry() },
  );
  expect(uncertainty(result).length).toBeGreaterThan(0);
});

it.each([
  'class C extends Object { m() { const x = super.foo; } }',
  'class C { #x; m() { const x = @i.#x; } }',
])(
  'retains contextual JavaScript escapes without reparsing errors: %s (#869)',
  (code) => {
    const result = analyzeStoryCodeEffects(
      [{ name: 'Start', content: `{for @i of [0]}{do}${code}{/do}{/for}` }],
      bindings,
      { macros: getMacroRegistry() },
    );
    expect(result.unknown).toEqual([]);
    expect(uncertainty(result).length).toBeGreaterThan(0);
  },
);

it('retains arbitrary aliases in external JavaScript (#869)', () => {
  expect(
    uncertainty(
      analyze(undefined, undefined, {
        sources: [{ code: 'const alias = $buildings', goal: 'statements' }],
      }),
    ).length,
  ).toBeGreaterThan(0);
});

it('keeps the downstream runtime-pitfalls missing-member control (#869)', () => {
  const result = analyzeStoryCodeEffects(
    [
      {
        name: 'Widgets',
        tags: ['widget'],
        content:
          '{widget "BuildingRow" @building}<li>{@building.name}</li>{/widget}',
      },
      {
        name: 'ActResist',
        tags: ['widget', 'nobr'],
        content: '{widget "ActResist"}You resist.{/widget}',
      },
      {
        name: 'Start',
        content:
          '{for @i of [0, 1]}\n' +
          '{computed _b = $buildings[@i]}\n{_b.name}\n{/for}\n' +
          '{for @b of $buildings}{BuildingRow @b}{/for}\n' +
          '{if $flags.discovered_corruption}Corrupted.{/if}\n' +
          '{include "ActResist"}',
      },
    ],
    bindings,
    { macros: getMacroRegistry() },
  );
  expect(result.unknown).toEqual([]);
  expect(result.effects.flatMap((effect) => effect.mutations)).toEqual([]);
  expect(uncertainty(result)).toEqual([]);
  expect(result.sources.map((source) => source.code)).toContain(
    '$flags.discovered_corruption',
  );
});

it('retains uncertainty when a macro rebinds a widget parameter (#869)', () => {
  expect(uncertainty(analyze('{textbox @building}')).length).toBeGreaterThan(0);
});

it('marks an unavailable consumer unknown (#869)', () => {
  const result = analyze('{Unavailable @building}');
  expect(result.unknown).toContainEqual(
    expect.objectContaining({ reason: 'macro-definition' }),
  );
});

it('retains uncertainty without a complete array declaration (#869)', () => {
  const result = analyzeStoryCodeEffects(
    [{ name: 'Start', content: '{for @b of $buildings}{@b.name}{/for}' }],
    {},
    { macros: getMacroRegistry() },
  );
  expect(uncertainty(result)).toContainEqual({
    start: 0,
    end: 10,
    reason: 'escape',
  });
});

it.each([
  '{for @i of [0, 1]}{computed @i = $buildings[0]}{$buildings[@i]}{/for}',
  '{for @i of [0, 1]}{for @i of $buildings}{$buildings[@i]}{/for}{/for}',
  '{for @i of [0, 1]}{$buildings[@i]}{/for}{@i}',
  '{for @i of [{name:"Smelter"}]}{$buildings[@i]}{/for}',
])(
  'keeps rebound, shadowed and out-of-scope loop locals unknown: %s (#869)',
  (content) => {
    const result = analyzeStoryCodeEffects(
      [{ name: 'Start', content }],
      bindings,
      { macros: getMacroRegistry() },
    );
    expect(uncertainty(result).length).toBeGreaterThan(0);
  },
);
