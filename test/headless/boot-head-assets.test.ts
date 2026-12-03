// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('initializes head assets once before story defaults and skips the format runtime (#806)', async () => {
  const head = `<head>
    <script data-spindle-runtime type="module" crossorigin>throw new Error('format runtime ran');</script>
    <meta name="author-marker" content="kept">
    <style>.author-hidden { display: none }</style>
    <link rel="stylesheet" href="data:text/css,:root%20%7B%20--head-score:%207;%20%7D">
    <script>var headValue = 70; window.headRuns = (window.headRuns || 0) + 1;</script>
    <script>headValue += Number(getComputedStyle(document.documentElement).getPropertyValue('--head-score') || 0);</script>
    <script type="application/json">throw new Error('data ran');</script>
    <script type="application/json" src="http://[invalid">inert metadata</script>
  </head>`;
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$health = headValue',
      StoryInit: '{set $health += window.headRuns}',
      Start: 'Health: {$health}<span class="author-hidden">Secret</span>',
    }).replace('<body>', head + '<body>'),
  });
  expect(Story.get('health')).toBe(78);
  expect(
    document
      .querySelector('meta[name="author-marker"]')
      ?.getAttribute('content'),
  ).toBe('kept');
  expect(Story.observe().text).toBe('Health: 78');
  expect(Story.observe().errors).toEqual([]);
});
