import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

it('publishes registration and numeric-display safety without dropping mutation risks (#863)', async () => {
  const tooling = await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  );
  const bindings = {
    $: new Map(
      tooling
        .parseDeclarations('$rows = []\n$arr = []')
        .declarations.map((d: { name: string; schema: unknown }) => [
          d.name,
          d.schema,
        ]),
    ),
  };
  const script = `for (const name of ["caption"]) {
    Story.defineMacro({name, parameters: [{name: "value", type: "string"}],
      render(props, ctx) { return "literal:" + ctx.args.value; }});
  }`;
  const passages = [
    { name: 'Macros', tags: ['script'], content: script },
    {
      name: 'Widgets',
      tags: ['widget'],
      content: '{widget "caption" @value:markup}{@value}{/widget}',
    },
    {
      name: 'Start',
      content: '{caption "{$rows.noSuchMember}"} {$arr.0} {$arr.missing}',
    },
  ];
  const safe = tooling.analyzeStoryCodeEffects(passages, bindings, {
    macros: tooling.builtinMacros,
  });
  expect(safe.unknown).toEqual([]);
  expect(
    safe.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ),
  ).toEqual([]);
  expect(safe.sources.map((source: { code: string }) => source.code)).toEqual(
    expect.arrayContaining(['$rows.noSuchMember', '$arr["0"]', '$arr.missing']),
  );
  const unsafe = tooling.analyzeStoryCodeEffects(
    [
      {
        ...passages[0],
        content: script.replace(
          'return "literal:"',
          'Array.prototype.extra = 7; return "literal:"',
        ),
      },
      ...passages.slice(1),
    ],
    bindings,
    { macros: tooling.builtinMacros },
  );
  expect(
    unsafe.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ),
  ).toContainEqual(expect.objectContaining({ reason: 'prototype-write' }));
});

it('publishes widget-aware whole-story effects without weakening legacy batches (#855)', async () => {
  const tooling = await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  );
  const variables = new Map(
    tooling
      .parseDeclarations('$arr = []')
      .declarations.map((declaration: { name: string; schema: unknown }) => [
        declaration.name,
        declaration.schema,
      ]),
  );
  const passages = [
    {
      name: 'Widgets',
      tags: ['widget'],
      content: '{widget "echo" @value}{@value}{/widget}',
    },
    {
      name: 'Start',
      content: '{echo "hello"}{$arr.missing}{$arr.includes("x")}',
    },
  ];
  const safe = tooling.analyzeStoryCodeEffects(
    passages,
    { $: variables },
    { macros: tooling.builtinMacros },
  );
  expect(safe.unknown).toEqual([]);
  expect(
    safe.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ),
  ).toEqual([]);
  expect(
    safe.sources
      .find((source: { code: string }) => source.code === '@value')
      .scope.locals.get('value'),
  ).toEqual({ type: 'string' });
  const aliased = tooling.analyzeStoryCodeEffects(
    [passages[0], { name: 'Start', content: '{echo $arr}' }],
    { $: variables },
    { macros: tooling.builtinMacros },
  );
  expect(
    aliased.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ).length,
  ).toBeGreaterThan(0);
  expect(
    tooling.analyzeCodeEffectsBatch([{ code: '@value', goal: 'expression' }], {
      $: variables,
    })[0].uncertain,
  ).toEqual([{ start: 0, end: 6, reason: 'escape' }]);
});

it('publishes read-only runtime loop and widget safety for unrelated member advisories (#869)', async () => {
  const tooling = await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  );
  const bindings = {
    $: new Map(
      tooling
        .parseDeclarations('$flags=[]\n$buildings=[{name:"Smelter"}]')
        .declarations.map((d: { name: string; schema: unknown }) => [
          d.name,
          d.schema,
        ]),
    ),
    '%': new Map(),
  };
  const passages = [
    {
      name: 'Widgets',
      tags: ['widget'],
      content:
        '{widget "BuildingRow" @building}<li>{@building.name}</li>{/widget}',
    },
    {
      name: 'Start',
      content:
        '{for @i of [0,1]}{computed _b = $buildings[@i]}{_b.name}{/for}{for @b of $buildings}{BuildingRow @b}{/for}{if $flags.missing}bad{/if}',
    },
  ];
  const result = tooling.analyzeStoryCodeEffects(passages, bindings, {
    macros: tooling.builtinMacros,
  });
  expect(result.unknown).toEqual([]);
  expect(
    result.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ),
  ).toEqual([]);
  expect(
    result.sources.map((source: { code: string }) => source.code),
  ).toContain('$flags.missing');
  const unsafe = tooling.analyzeStoryCodeEffects(
    [
      ...passages,
      {
        name: 'Script',
        tags: ['script'],
        content: 'Array.prototype.missing = true;',
      },
    ],
    bindings,
    { macros: tooling.builtinMacros },
  );
  expect(
    unsafe.effects.flatMap(
      (effect: { uncertain: unknown[] }) => effect.uncertain,
    ),
  ).toContainEqual(expect.objectContaining({ reason: 'prototype-write' }));
});
