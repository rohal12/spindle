import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
