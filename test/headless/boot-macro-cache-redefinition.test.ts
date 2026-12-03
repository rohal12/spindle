// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('reparses visited passages, attributes and labels after companion redefinition (#821)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$n = 0',
      StoryInit: `{do}
Story.defineMacro({ name: 'tabs', block: true,
  render: (p, c) => c.renderNodes(p.children),
  text: (p, c) => c.renderText(p.children) });
Story.defineMacro({ name: 'tab', render: () => 'Marker', text: () => 'Marker' });
{/do}`,
      Start: `<span id="cached" title="{tabs}{tab}Body{/tabs}">{tabs}{tab}Body{/tabs}</span>
{button "{tabs}{tab}Label{/tabs}"}{/button}
{do}window.mountRuns = (window.mountRuns || 0) + 1;{/do}`,
      Away: 'Away',
    }),
  });
  await Story.waitForActions();
  expect(document.querySelector('#cached')?.textContent).toBe('MarkerBody');
  expect(document.querySelector('#cached')?.getAttribute('title')).toBe(
    'MarkerBody',
  );
  expect(Story.getActions().some((a) => a.label === 'MarkerLabel')).toBe(true);
  Story.goto('Away');
  await Story.waitForActions();
  Story.defineMacro({
    name: 'tabs',
    subMacros: ['tab'],
    render: (p, c) =>
      p.branches?.map((b) => c.renderNodes(b.children)) ?? 'NO BRANCHES',
    text: (p, c) =>
      p.branches?.map((b) => c.renderText(b.children)).join('') ??
      'NO BRANCHES',
  });
  Story.goto('Start');
  await Story.waitForActions();
  expect(document.querySelector('#cached')?.textContent).toBe('Body');
  expect(document.querySelector('#cached')?.getAttribute('title')).toBe('Body');
  expect(Story.getActions().some((a) => a.label === 'Label')).toBe(true);
  const element = document.querySelector('#cached');
  const runs = (window as unknown as { mountRuns: number }).mountRuns;
  Story.set('n', 1);
  await Story.waitForActions();
  expect(document.querySelector('#cached')).toBe(element);
  expect((window as unknown as { mountRuns: number }).mountRuns).toBe(runs);
  expect(Story.observe().errors).toEqual([]);
});
