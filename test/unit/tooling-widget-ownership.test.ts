import { afterEach, expect, it, vi } from 'vitest';
import * as tooling from '../../src/tooling';
import { analyzeStoryCodeEffects } from '../../src/story-code-effects';

const macros: tooling.ToolingMacro[] = [
  { name: 'widget', source: 'builtin', block: true, subMacros: [] },
  { name: 'do', source: 'builtin', block: true, subMacros: [] },
];

afterEach(() => vi.restoreAllMocks());

it.each([100, 400])(
  'bounds ownership inspections for %i independent widget definitions (#865)',
  (count) => {
    const readDefinitions = tooling.widgetDefinitions;
    let inspections = 0;
    vi.spyOn(tooling, 'widgetDefinitions').mockImplementation((...args) => {
      const definitions = readDefinitions(...args);
      for (const definition of definitions) {
        for (const key of ['start', 'end', 'closeStart'] as const) {
          const value = definition[key];
          Object.defineProperty(definition, key, {
            get() {
              inspections++;
              return value;
            },
          });
        }
      }
      return definitions;
    });
    const result = analyzeStoryCodeEffects(
      [
        {
          name: 'Widgets',
          tags: ['widget'],
          content: Array.from(
            { length: count },
            (_, i) => `{widget "w${i}" @v}{@v}{/widget}`,
          ).join(''),
        },
        {
          name: 'Start',
          content: Array.from(
            { length: count },
            (_, i) => `{w${i} "hello"}`,
          ).join(''),
        },
      ],
      {},
      { macros },
    );
    expect(result.unknown).toEqual([]);
    expect(result.effects.flatMap((effect) => effect.uncertain)).toEqual([]);
    const scopes = new Set(
      result.sources
        .filter((source) => source.code === '@v')
        .map((source) => source.scope),
    );
    expect(scopes.size).toBe(count);
    for (const scope of scopes)
      expect(scope?.locals.get('v')).toEqual({ type: 'string' });
    // Count reads of the real scanner's public ranges, independent of timing.
    expect(inspections).toBeLessThan(count * 100);
  },
);

it('restores enclosing ownership after nested widgets and leaves following code unscoped (#865)', () => {
  const result = analyzeStoryCodeEffects(
    [
      {
        name: 'StoryInit',
        content:
          '{do}0{/do}' +
          '{widget "outer" @v}{do}1; @v{/do}' +
          '{widget "inner" @v}{do}2; @v{/do}{/widget}' +
          '{do}3; @v{/do}{/widget}' +
          '{do}4{/do}{outer true}{inner "hello"}',
      },
    ],
    {},
    { macros },
  );
  const source = (code: string) => {
    const found = result.sources.find((source) => source.code === code);
    expect(found).toBeDefined();
    return found!;
  };
  expect(source('0').scope).toBeUndefined();
  expect(source('1; @v').scope?.locals.get('v')).toEqual({ type: 'boolean' });
  expect(source('2; @v').scope?.locals.get('v')).toEqual({ type: 'string' });
  expect(source('3; @v').scope).toBe(source('1; @v').scope);
  expect(source('4').scope).toBeUndefined();
  expect(result.unknown).toEqual([
    expect.objectContaining({ reason: 'widget-definition' }),
  ]);
});

it('keeps an effective nested body inside a replaced outer definition (#865)', () => {
  const result = analyzeStoryCodeEffects(
    [
      {
        name: 'StoryInit',
        content:
          '{widget "outer" @v}{do}1; @v{/do}' +
          '{widget "inner" @v}{do}2; @v{/do}{/widget}' +
          '{do}3; @v{/do}{/widget}' +
          '{widget "outer" @v}{do}4; @v{/do}{/widget}' +
          '{outer true}{inner "hello"}',
      },
    ],
    {},
    { macros },
  );
  expect(result.sources.map((source) => source.code)).not.toContain('1; @v');
  expect(result.sources.map((source) => source.code)).not.toContain('3; @v');
  expect(
    result.sources
      .find((source) => source.code === '2; @v')
      ?.scope?.locals.get('v'),
  ).toEqual({ type: 'string' });
  expect(
    result.sources
      .find((source) => source.code === '4; @v')
      ?.scope?.locals.get('v'),
  ).toEqual({ type: 'boolean' });
  expect(result.unknown).toEqual([
    expect.objectContaining({ reason: 'widget-definition' }),
  ]);
});
