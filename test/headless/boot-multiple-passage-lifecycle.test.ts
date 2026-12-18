// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('runs Ready and Done once per navigation and commits every display (#894)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '$ready = 0\n$done = 0\n$compact = true',
      StoryInit:
        '{do}Story.deferRender(); setTimeout(() => Story.ready(), 40);{/do}',
      StoryLoading: 'Loading',
      StoryInterface: '{#desktop passage}{if $compact}{#compact passage}{/if}',
      PassageReady: '{set $ready += 1}',
      PassageDone: '{set $done += 1}',
      Start: 'Ready count: {$ready}',
    }),
  });
  expect(Story.get('ready')).toBe(1);
  expect(Story.get('done')).toBe(1);

  const commits: string[] = [];
  Story.on('passagerender', (_name, element) => {
    commits.push((element as HTMLElement).closest('.story')!.id);
  });
  Story.set('compact', false);
  await Story.waitForActions();
  Story.set('compact', true);
  await Story.waitForActions();
  expect(commits).toEqual(['compact']);
  expect(Story.get('ready')).toBe(1);
  expect(Story.get('done')).toBe(1);

  commits.length = 0;
  Story.goto('Start');
  await Story.waitForActions();
  expect(commits.sort()).toEqual(['compact', 'desktop']);
  expect(Story.get('ready')).toBe(2);
  expect(Story.get('done')).toBe(2);
});
