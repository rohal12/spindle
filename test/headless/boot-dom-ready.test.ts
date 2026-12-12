// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('delivers DOM readiness after author modules and a single runtime boot (#862)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$score = 0\n$boots = 0',
      StoryInit: '{set $boots += 1}',
      Start: 'Score {$score}',
    }).replace(
      '<body>',
      `<head>
        <script>
          globalThis.readyOrder = [document.readyState];
          document.addEventListener('DOMContentLoaded', () => {
            globalThis.readyOrder.push('DOMContentLoaded:' + document.readyState);
            window.Story.set('score', 7);
            Promise.resolve().then(() => Promise.resolve().then(() => {
              globalThis.readyOrder.push('nested:' + document.readyState);
              window.Story.set('score', document.readyState === 'interactive' ? 7 : 9);
            }));
          }, { once: true });
        </script>
        <script type="module">
          globalThis.readyOrder.push('module:' + document.readyState);
          await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
          globalThis.readyOrder.push('resumed');
        </script>
      </head><body>`,
    ),
  });
  await Story.waitForActions();
  expect(Story.observe().text).toBe('Score 7');
  expect(Story.get('boots')).toBe(1);
  expect((globalThis as Record<string, unknown>).readyOrder).toEqual([
    'loading',
    'module:interactive',
    'DOMContentLoaded:interactive',
    'resumed',
    'nested:interactive',
  ]);
  expect(document.readyState).toBe('complete');
  expect(Story.observe().errors).toEqual([]);
});
