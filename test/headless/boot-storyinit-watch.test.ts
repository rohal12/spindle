// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('checks a watcher edge during both the first StoryInit and restart (#892)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$health = 100\n$fired = false',
      StoryInit: '{watch "$health <= 0" run "$fired = true"}{set $health = 0}',
      Start: '{$fired}',
    }),
  });
  expect(Story.get('fired')).toBe(true);
  Story.restart();
  await Story.waitForActions();
  expect(Story.get('fired')).toBe(true);
});
