// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('omits widget comments in labels, attributes, forwarded children and observations (#807)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$literal = "<" + "!-- literal --" + ">"',
      StoryInit: [
        '{widget "caption"}Hello <!-- secret answer --> world{/widget}',
        '{widget "inner"}{@children}{/widget}',
        '{widget "outer"}{inner}{@children}{/inner}{/widget}',
        '{widget "forwarded"}{outer}Forward <!-- hidden --> children{/outer}{/widget}',
        '{widget "literal"}{$literal}{/widget}',
      ].join('\n'),
      Start: [
        '{caption}',
        '{button "{caption}"}{/button}',
        '<span id="tip" title="{caption}">Hover</span>',
        '{button "{forwarded}"}{/button}',
        '{button "{literal}"}{/button}',
      ].join('\n'),
    }),
  });
  await Story.waitForActions();
  expect(document.querySelector('#tip')?.getAttribute('title')).toBe(
    'Hello  world',
  );
  const labels = Story.observe().actions.map((action) => action.label);
  expect(labels).toContain('Hello  world');
  expect(labels).toContain('Forward  children');
  expect(labels).toContain('<!-- literal -->');
  expect(Story.observe().text).not.toMatch(/secret answer|hidden/);
  expect(Story.observe().errors).toEqual([]);
});
