// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('observes interface controls before any passage display mounts', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryInterface:
        '{if Story.passage === "Start"}[[Next]]{else}{passage}{/if}',
      Start: 'Undisplayed start',
      Next: 'Displayed destination',
    }),
  });
  expect(Story.observe()).toMatchObject({
    passage: 'Start',
    text: '',
    actions: [{ id: 'link:Next' }],
  });
  expect((await Story.step('link:Next')).text).toBe('Displayed destination');
});
