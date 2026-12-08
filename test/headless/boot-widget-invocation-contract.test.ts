// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';
import { getWidget } from '../../src/widgets/widget-registry';
import { getMacroRegistry } from '../../src/registry';
import {
  collectStoryPassageReferences,
  passagePieces,
  validateStoryMarkup,
  widgetDefinitions,
  widgetInvocation,
} from '../../src/tooling';

it('projects invocation parameters while retaining declarations and annotations (#839)', async () => {
  const builtins = getMacroRegistry();
  const declarations = [
    '{widget "box" @children @label}{@label}:{@children}{/widget}',
    '{widget "middle" @first @children @last}{@first}:{@last}:{@children}{/widget}',
    '{widget "only" @children}{@children}{/widget}',
    '{widget "ordinary" @label}{@label}{/widget}',
    '{widget "annotated" @children:text @target:passage @code:expression}{@children}{/widget}',
  ].join('\n');
  const passage = { name: 'Widgets', tags: ['widget'], content: declarations };
  const definitions = widgetDefinitions([passage], builtins);
  expect(definitions.map((def) => def.params)).toEqual([
    ['@children', '@label'],
    ['@first', '@children', '@last'],
    ['@children'],
    ['@label'],
    ['@children', '@target', '@code'],
  ]);
  const before = structuredClone(definitions);
  const contracts = definitions.map(widgetInvocation);
  expect(contracts).toEqual([
    { params: ['@label'] },
    { params: ['@first', '@last'] },
    { params: [] },
    { params: ['@label'] },
    {
      params: ['@target', '@code'],
      holds: { '@target': 'passage', '@code': 'expression' },
    },
  ]);
  expect(definitions).toEqual(before);
  for (const def of definitions) {
    expect(declarations.slice(def.start, def.end)).toContain(`"${def.name}"`);
    expect(declarations.slice(def.nameStart, def.nameEnd)).toBe(def.name);
  }
  const macros = [
    ...builtins,
    ...definitions.map((def) => ({
      name: def.name,
      block: def.block,
      subMacros: [],
      widget: widgetInvocation(def),
    })),
  ];
  const invocation = '{annotated "Hall" "$score + 1"}Body{/annotated}';
  expect(collectStoryPassageReferences(invocation, macros)).toMatchObject([
    { target: { name: 'Hall' } },
  ]);
  // Passing raw declarations remains compatible: all internal call readers
  // use the same registration projection.
  const rawMacros = [
    ...builtins,
    ...definitions.map((widget) => ({
      name: widget.name,
      block: widget.block,
      subMacros: [],
      widget,
    })),
  ];
  for (const metadata of [macros, rawMacros]) {
    expect(passagePieces(invocation, metadata)).toEqual(
      passagePieces(invocation, macros),
    );
    expect(passagePieces(invocation, metadata)).toContainEqual(
      expect.objectContaining({
        kind: 'code',
        code: '$score + 1',
        goal: 'expression',
      }),
    );
    expect(
      validateStoryMarkup(
        [
          { name: 'Start', content: invocation },
          { name: 'Hall', content: '' },
        ],
        metadata,
      ),
    ).toEqual([]);
  }
  const story = await bootStory({
    html: storyHtml({
      StoryVariables: '$score = 0',
      Widgets: declarations,
      Start:
        '{box "Title"}Body{/box}|{middle "A" "B"}C{/middle}|{only}Body{/only}|{ordinary "Label"}',
      Hall: '',
    }).replace('name="Widgets" tags=""', 'name="Widgets" tags="widget"'),
  });
  await story.waitForActions();
  for (let i = 0; i < definitions.length; i++) {
    const registered = getWidget(definitions[i]!.name)!;
    expect(registered.params).toEqual(contracts[i]!.params);
    expect(registered.holds).toEqual(contracts[i]!.holds ?? {});
  }
  expect(document.querySelector('.passage')?.textContent).toBe(
    'Title:Body|A:B:C|Body|Label',
  );
  expect(document.querySelector('.error')).toBeNull();
});
