// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('does not start the story after a suspended head module rejects (#826)', async () => {
  let ready = false;
  document.addEventListener(':storyready', () => {
    ready = true;
  });
  await expect(
    bootStory({
      html: storyHtml({ StoryVariables: '', Start: 'Ready' }).replace(
        '<body>',
        `<head>
        <script type="module">
          await new Promise(resolve => { globalThis.rejectHead = resolve; });
          throw new Error('head initialization failed');
        </script>
        <script type="module">
          globalThis.rejectHead();
          await new Promise(() => {});
        </script></head><body>`,
      ),
    }),
  ).rejects.toThrow('head initialization failed');
  // Let the later module yield and the remaining startup work drain.
  for (let i = 0; i < 3; i++)
    await new Promise<void>((resolve) => setImmediate(resolve));
  expect(ready).toBe(false);
  expect(document.querySelector('[data-passage]')).toBeNull();
});
