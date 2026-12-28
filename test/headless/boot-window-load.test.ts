// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('delivers load after complete, including listeners registered by lifecycle callbacks (#868)', async () => {
  if (document.readyState !== 'complete')
    await new Promise<void>((resolve) =>
      window.addEventListener('load', () => resolve(), { once: true }),
    );
  window.onload = () => {
    window.Story.set('score', 1);
  };
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$score = 0',
      Start: 'Score {$score}',
    }).replace(
      '<body>',
      `<head>
        <link rel="stylesheet" href="data:text/css,:root%20%7B%20--load-score:%207;%20%7D">
        <script>
          globalThis.loadOrder = [];
          window.addEventListener('load', () => {
            globalThis.loadOrder.push('head:' + document.readyState);
            Story.set('score', Story.get('score') + Number(getComputedStyle(document.documentElement).getPropertyValue('--load-score')));
          });
          document.addEventListener('DOMContentLoaded', () => {
            window.addEventListener('load', () => {
              globalThis.loadOrder.push('dom-ready:' + document.readyState);
              Story.set('score', Story.get('score') + 1);
            });
          });
          document.addEventListener('readystatechange', () => {
            if (document.readyState === 'complete') {
              window.addEventListener('load', () => {
                globalThis.loadOrder.push('complete:' + document.readyState);
                Story.set('score', Story.get('score') + 1);
              });
            }
          });
        </script>
      </head><body>`,
    ),
  });
  expect(Story.observe().text).toBe('Score 10');
  expect((globalThis as Record<string, unknown>).loadOrder).toEqual([
    'head:complete',
    'dom-ready:complete',
    'complete:complete',
  ]);
  expect(Story.observe().errors).toEqual([]);
});
