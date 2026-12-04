// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('reports suspended module failures after readiness through the window (#826)', async () => {
  const failed = new Promise<ErrorEvent>((resolve) => {
    window.addEventListener(
      'error',
      (event) => {
        event.preventDefault();
        resolve(event);
      },
      { once: true },
    );
  });
  const Story = await bootStory({
    html: storyHtml({ StoryVariables: '', Start: 'Ready' }).replace(
      '<body>',
      `<head>
      <script type="module">
        await new Promise(resolve => document.addEventListener(':storyready', resolve, { once: true }));
        await new Promise(resolve => setTimeout(resolve, 10));
        throw new Error('late module failure');
      </script></head><body>`,
    ),
  });
  expect(Story.observe().text).toBe('Ready');
  expect((await failed).message).toBe('late module failure');
});
