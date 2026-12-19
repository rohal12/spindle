// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('gives a returning dynamic link an available generated action ID (#914)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$dest = "Choice"',
      StoryInterface: '{link "Persistent" $dest}{/link} {passage}',
      Start: 'Start',
      Room: '{link "Room choice" "Choice"}{/link}',
      Choice: 'Choice',
    }),
  });
  expect(await Story.waitForActions()).toMatchObject([
    { id: 'link:Choice', label: 'Persistent' },
  ]);

  Story.set('dest', 'Missing');
  expect(await Story.waitForActions()).toEqual([]);
  Story.goto('Room');
  expect(await Story.waitForActions()).toMatchObject([
    { id: 'link:Choice', label: 'Room choice' },
  ]);

  Story.set('dest', 'Choice');
  expect(await Story.waitForActions()).toMatchObject([
    { id: 'link:Choice', label: 'Room choice' },
    { id: 'link:Choice:2', label: 'Persistent' },
  ]);
});
