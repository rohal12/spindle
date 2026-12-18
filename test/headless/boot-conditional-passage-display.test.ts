// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('observes the mounted passage and can step into an interface-only destination (#885, #886)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryInterface:
        '<aside class="passage">Sidebar notes</aside>{if Story.passage !== "Next"}{passage}{else}[[Finish]]{/if}',
      Start: 'Actual passage [[Next]]',
      Next: 'Hidden text',
      Finish: 'The final passage',
    }),
  });
  expect(Story.observe().text).toBe('Actual passage Next');
  const next = await Story.step('link:Next');
  expect(next.passage).toBe('Next');
  expect(next.text).toBe('');
  expect(next.actions.map(({ id }) => id)).toContain('link:Finish');
  expect((await Story.step('link:Finish')).text).toBe('The final passage');
});
