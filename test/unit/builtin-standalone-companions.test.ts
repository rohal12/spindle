import { expect, it } from 'vitest';
import { getMacroRegistry } from '../../src/registry';
import {
  discoverMacros,
  pairMarkup,
  tokenizeMarkup,
  validateStoryMarkup,
} from '../../src/tooling';

const macros = [
  ...getMacroRegistry(),
  ...discoverMacros(
    "Story.defineMacro({name:'panel',block:true,subMacros:['PRINT','if','do'],render(){return null;}});",
  ),
];

it.each([
  '{PRINT 1}',
  '{if true}Visible{/if}',
  '{do}const value = 1;{/do}',
  '<span title="{print 2}">[[{print 3}->Start]]</span>',
])('validates standalone builtin companions in %s (#853)', (content) => {
  expect(validateStoryMarkup([{ name: 'Start', content }], macros)).toEqual([]);
  expect(
    pairMarkup(tokenizeMarkup(content, { macros }), { macros }).errors,
  ).toEqual([]);
});

it.each(['{print 1 +}', '{if 1 +}Hidden{/if}'])(
  'retains builtin expression checks in %s (#853)',
  (content) => {
    expect(
      validateStoryMarkup([{ name: 'Start', content }], macros),
    ).toMatchObject([{ code: 'code-syntax' }]);
  },
);

it('consumes builtin names as opaque branches only inside their parent (#853)', () => {
  const content =
    '{print 1}{panel}Intro{print Hello world}Branch{/panel}{print 2}';
  expect(validateStoryMarkup([{ name: 'Start', content }], macros)).toEqual([]);
  const paired = pairMarkup(tokenizeMarkup(content, { macros }), { macros });
  expect(paired.errors).toEqual([]);
  expect(paired.nodes).toHaveLength(3);
  expect(paired.nodes[1]?.body?.branches).toMatchObject([
    { tag: { name: 'print', rawArgs: 'Hello world' } },
  ]);
});
