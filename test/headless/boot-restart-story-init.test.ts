// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { loadSession } from '../../src/saves/save-manager';
import { storyHtml } from './story-html';

it('keeps the checkpoint written by the StoryInit passage during restart (#932)', async () => {
  const html = storyHtml({
    StoryVariables: '',
    StoryInit: '{do}if (restarting) Story.goto("Intro");{/do}',
    Start: 'Start',
    Outgoing: 'Outgoing',
    Intro: 'Intro',
  }).replace(
    '</tw-storydata>',
    `<script type="text/twine-javascript">
      globalThis.restarting = false;
      Story.on('beforerestart', () => { globalThis.restarting = true; });
    </script></tw-storydata>`,
  );
  const Story = await bootStory({ html });
  expect(Story.passage).toBe('Start');

  Story.goto('Outgoing');
  expect(loadSession('TEST-STORY')?.passage).toBe('Outgoing');

  Story.restart();
  expect(Story.passage).toBe('Intro');
  expect(loadSession('TEST-STORY')?.passage).toBe('Intro');
});
