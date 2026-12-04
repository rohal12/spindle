// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('starts the story while an author module awaits story readiness (#826)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$health = 0',
      Start: 'Health: {$health}',
    }).replace(
      '<body>',
      `<head><script type="module">
        await new Promise(resolve => document.addEventListener(':storyready', resolve, { once: true }));
        window.Story.set('health', 73);
      </script></head><body>`,
    ),
  });
  await Story.waitForActions();
  expect(Story.get('health')).toBe(73);
  expect(Story.observe().errors).toEqual([]);
});
