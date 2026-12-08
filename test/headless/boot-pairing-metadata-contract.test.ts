// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';
import { getMacroRegistry } from '../../src/registry';
import {
  pairMarkup,
  passagePieces,
  tokenizeMarkupTolerant,
  widgetDefinitions,
} from '../../src/tooling';

it('pairs do widget markup in passage bodies, labels and attributes as it renders (#838)', async () => {
  const builtins = getMacroRegistry();
  const widgets = '{widget "do"}{@children}{/widget}';
  const definitions = widgetDefinitions(
    [{ name: 'Widgets', tags: ['widget'], content: widgets }],
    builtins,
  );
  const macros = [
    ...builtins,
    ...definitions.map((widget) => ({
      name: widget.name,
      block: widget.block,
      subMacros: [],
      widget,
    })),
  ];
  const source = `<span title='{do}{print "Attribute"}{/do}'>{do}<b>{print "Hello"}</b>{/do}</span>{button '{do}{print "Label"}{/do}'}Body{/button}`;
  const paired = pairMarkup(tokenizeMarkupTolerant(source, { macros }).tokens, {
    macros,
    source,
  });
  expect(paired.errors).toEqual([]);
  for (const piece of passagePieces(source, macros)) {
    if (piece.kind === 'text')
      expect(pairMarkup(piece.tokens, { macros, source }).errors).toEqual([]);
  }
  const story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      Widgets: widgets,
      Start: source,
    }).replace('name="Widgets" tags=""', 'name="Widgets" tags="widget"'),
  });
  await story.waitForActions();
  expect(document.querySelector('.passage span')?.getAttribute('title')).toBe(
    'Attribute',
  );
  expect(document.querySelector('.passage b')?.textContent).toBe('Hello');
  expect(document.querySelector('.passage button')?.textContent).toBe('Label');
  expect(document.querySelector('.error')).toBeNull();
});
