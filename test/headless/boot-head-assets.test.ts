// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('initializes head assets once before story defaults and skips the format runtime (#806)', async () => {
  const head = `<head>
    <script data-spindle-runtime type="module" crossorigin>throw new Error('format runtime ran');</script>
    <meta name="author-marker" content="kept">
    <style>.author-hidden { display: none }</style>
    <script>var headValue = 70; window.headRuns = (window.headRuns || 0) + 1;</script>
    <script>headValue += 3;</script>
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
  expect(Story.get('health')).toBe(74);
  expect(
    document
      .querySelector('meta[name="author-marker"]')
      ?.getAttribute('content'),
  ).toBe('kept');
  expect(Story.observe().text).toBe('Health: 74');
  expect(Story.observe().errors).toEqual([]);
});
