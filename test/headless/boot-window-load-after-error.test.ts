// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { storyHtml } from './story-html';

it('allows isolated boots after failures during loading and interactive readiness (#868)', async () => {
  let { bootStory } = await import('../../src/headless');
  await expect(
    bootStory({
      html: storyHtml({ StoryVariables: '', Start: 'Ready' }).replace(
        '<body>',
        '<head><script>throw new Error("head failed");</script></head><body>',
      ),
    }),
  ).rejects.toThrow('head failed');

  vi.resetModules();
  ({ bootStory } = await import('../../src/headless'));
  await expect(
    bootStory({
      html: storyHtml({ StoryVariables: '$score = (', Start: 'Ready' }),
    }),
  ).rejects.toThrow('StoryVariables');

  vi.resetModules();
  ({ bootStory } = await import('../../src/headless'));
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$loads = 0',
      Start: 'Loads {$loads}',
    }).replace(
      '<body>',
      `<head><script>
        window.addEventListener('load', () => {
          Story.set('loads', Story.get('loads') + 1);
        }, { once: true });
      </script></head><body>`,
    ),
  });
  expect(Story.observe().text).toBe('Loads 1');
  expect(document.readyState).toBe('complete');
});
