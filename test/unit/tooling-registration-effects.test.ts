import { expect, it } from 'vitest';
import {
  analyzeCodeEffects,
  analyzeCodeEffectsBatch,
  analyzeStoryCodeEffects,
  parseDeclarations,
  pieceOffset,
} from '../../src/tooling';
import { getMacroRegistry } from '../../src/registry';

const builtinMacros = getMacroRegistry();

const bindings = {
  $: new Map(
    parseDeclarations('$rows = []\n$arr = []').declarations.map((d) => [
      d.name,
      d.schema,
    ]),
  ),
  '%': new Map(
    parseDeclarations('%queue = []', '%').declarations.map((d) => [
      d.name,
      d.schema,
    ]),
  ),
};
const registration = `for (const name of ["caption"]) {
  Story.defineMacro({name, parameters: [{name: "value", type: "string"}],
    render(props, ctx) { return "literal:" + ctx.args.value; }});
}`;
const analyze = (content: string) =>
  analyzeStoryCodeEffects(
    [
      { name: 'Macros', tags: ['script'], content },
      {
        name: 'Widgets',
        tags: ['widget'],
        content: '{widget "caption" @value:markup}{@value}{/widget}',
      },
      { name: 'Start', content: '{caption "{$rows.noSuchMember}"}' },
    ],
    bindings,
    { macros: builtinMacros },
  );

it('keeps missing-member controls available around harmless macro registration (#863)', () => {
  const result = analyze(registration);
  expect(result.unknown).toEqual([]);
  expect(result.effects.flatMap((effect) => effect.uncertain)).toEqual([]);
  expect(
    result.sources.some((source) => source.code === '$rows.noSuchMember'),
  ).toBe(true);
  // The standalone parser retains its context-free conservative contract.
  expect(
    analyzeCodeEffects(registration, 'statements').uncertain.length,
  ).toBeGreaterThan(0);
});

it('recognizes a literal-name registration with a primitive text callback (#863)', () => {
  const source = `Story.defineMacro({name: "caption", parameters: [{name: "value", type: "string"}], render(props, ctx) { return ctx.args.value; }, text(props, ctx) { return ctx.args.value; }});`;
  expect(analyze(source).effects.flatMap((effect) => effect.uncertain)).toEqual(
    [],
  );
});

it.each([
  registration.replace(
    'return "literal:" + ctx.args.value;',
    'Array.prototype.extra = 7; return ctx.args.value;',
  ),
  registration.replace(
    'return "literal:" + ctx.args.value;',
    'return unknown(ctx.args.value);',
  ),
  registration.replace('type: "string"', 'type: "expression"'),
  registration
    .replace(/"value"/g, '"__proto__"')
    .replace('ctx.args.value', 'ctx.args.__proto__'),
  registration.replace(
    'name, parameters:',
    'get name() { return unknown(); }, parameters:',
  ),
  registration.replace(
    'name, parameters:',
    'name, parameters: [], parameters:',
  ),
  registration.replace('render(props, ctx)', 'get render()'),
  registration.replace(
    'name, parameters:',
    '...unknownConfig, name, parameters:',
  ),
  registration.replace(
    'return "literal:" + ctx.args.value;',
    'ctx = unknownContext; return ctx.args.value;',
  ),
  registration.replace(
    'return "literal:" + ctx.args.value;',
    'return (() => { const ctx = unknownContext; return ctx.args.value; })();',
  ),
  registration.replace('["caption"]', 'unknownNames'),
  registration.replace('Story.defineMacro', 'unknown.defineMacro'),
  `function register(Story) { ${registration} }`,
  registration + ' Array.prototype.extra = 7;',
])(
  'retains uncertainty for registration effects that are not proven harmless (#863): %s',
  (content) => {
    const result = analyze(content);
    expect(
      result.effects.flatMap((effect) => effect.uncertain).length,
    ).toBeGreaterThan(0);
  },
);

it('accepts numeric display paths and preserves their original boundaries (#863)', () => {
  const content = '{$arr.0} {$rows.0.name} {%queue.01} {$arr.missing}';
  const result = analyzeStoryCodeEffects(
    [{ name: 'Start', content }],
    bindings,
    { macros: builtinMacros },
  );
  expect(result.unknown).toEqual([]);
  expect(result.effects.flatMap((effect) => effect.uncertain)).toEqual([]);
  expect(result.sources.map((source) => source.code)).toEqual([
    '$arr["0"]',
    '$rows["0"].name',
    '%queue["01"]',
    '$arr.missing',
  ]);
  expect(
    result.sources.map((source) =>
      content.slice(
        pieceOffset(source, 0),
        pieceOffset(source, source.code.length),
      ),
    ),
  ).toEqual(['$arr.0', '$rows.0.name', '%queue.01', '$arr.missing']);
  expect(
    analyzeCodeEffectsBatch(result.sources, bindings).flatMap(
      (effect) => effect.uncertain,
    ),
  ).toEqual([]);
});
