// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('observes the mounted passage and can step into an interface-only destination (#885, #886)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      StoryInterface:
        '<aside class="passage">Sidebar notes</aside>{if Story.passage !== "Next"}<div style="display:none">{passage}</div><div style="visibility:hidden">{passage}</div>{else}[[Finish]]{/if}',
      Start:
        'Invisible <span style="visibility:visible">Actual passage [[Next]]</span>',
      Next: 'Hidden text',
      Finish: '<span style="visibility:visible">The final passage</span>',
    }),
  });
  expect(Story.observe().text).toBe('Actual passage Next');
  const next = await Story.step(Story.observe().actions[0]!.id);
  expect(next.passage).toBe('Next');
  expect(next.text).toBe('');
  expect(next.actions.map(({ id }) => id)).toContain('link:Finish');
  expect((await Story.step('link:Finish')).text).toBe('The final passage');
});
