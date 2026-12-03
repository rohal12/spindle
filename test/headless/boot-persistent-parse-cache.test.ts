// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('refreshes retained includes, interface, dialogs and StoryContext after redefinition (#821)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$n = 0',
      StoryInit: `{do}
Story.defineMacro({ name: 'tabs', block: true,
  render: (p, c) => c.renderNodes(p.children),
  text: (p, c) => c.renderText(p.children) });
Story.defineMacro({ name: 'tab', render: () => 'Marker', text: () => 'Marker' });
{/do}`,
      StoryInterface:
        '{passage}<aside id="interface">{tabs}{tab}Interface{/tabs}</aside><aside id="include">{include "Panel"}</aside>',
      StoryContext: '{tabs}{tab}Context{/tabs}',
      Start: 'Start',
      Away: 'Away',
      Panel: '{tabs}{tab}Included{/tabs}',
      Modal: '<span id="modal">{tabs}{tab}Dialog{/tabs}</span>',
    }),
  });
  await Story.waitForActions();
  expect(document.querySelector('#interface')?.textContent).toBe(
    'MarkerInterface',
  );
  expect(document.querySelector('#include')?.textContent).toBe(
    'MarkerIncluded',
  );
  expect(Story.observe().context).toBe('MarkerContext');
  Story.openDialog('Modal');
  await Story.waitForActions();
  expect(document.querySelector('#modal')?.textContent).toBe('MarkerDialog');
  Story.defineMacro({
    name: 'tabs',
    subMacros: ['tab'],
    render: (p, c) =>
      p.branches?.map((b) => c.renderNodes(b.children)) ?? 'NO BRANCHES',
    text: (p, c) =>
      p.branches?.map((b) => c.renderText(b.children)).join('') ??
      'NO BRANCHES',
  });
  Story.set('n', 1);
  await Story.waitForActions();
  expect(document.querySelector('#include')?.textContent).toBe('Included');
  Story.goto('Away');
  await Story.waitForActions();
  expect(document.querySelector('#interface')?.textContent).toBe('Interface');
  expect(document.querySelector('#modal')?.textContent).toBe('Dialog');
  expect(Story.observe().context).toBe('Context');
  expect(Story.observe().errors).toEqual([]);
});
