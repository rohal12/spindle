// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('allows a head load listener to release rendering deferred by StoryInit (#868)', async () => {
  if (document.readyState !== 'complete')
    await new Promise<void>((resolve) =>
      window.addEventListener('load', () => resolve(), { once: true }),
    );
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$loads = 0',
      StoryInit: '{do}Story.deferRender();{/do}',
      Start: 'Loads {$loads}',
    }).replace(
      '<body>',
      `<head><script>
        window.addEventListener('load', () => {
          Story.set('loads', Story.get('loads') + 1);
          Story.ready();
        });
      </script></head><body>`,
    ),
  });
  expect(Story.observe().text).toBe('Loads 1');
  expect(Story.observe().errors).toEqual([]);
});
