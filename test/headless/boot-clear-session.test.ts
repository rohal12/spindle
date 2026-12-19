// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { loadSession } from '../../src/saves/save-manager';
import { storyHtml } from './story-html';

it('keeps the checkpoint written by the restarted game after either clear (#913)', async () => {
  const html = storyHtml({
    StoryVariables: '',
    Start: 'Start',
    Intro: 'Intro',
  }).replace(
    '</tw-storydata>',
    `<script role="script" type="text/twine-javascript">
      let restarting = false;
      Story.on('beforerestart', () => { restarting = true; });
      Story.on('storyinit', () => { if (restarting) Story.goto('Intro'); });
    </script></tw-storydata>`,
  );
  const Story = await bootStory({ html });
  expect(Story.passage).toBe('Start');

  for (const clear of ['clearGameData', 'clearAllData'] as const) {
    await Story.save('outgoing');
    await Story.storage[clear]();
    expect(Story.passage).toBe('Intro');
    expect(loadSession('TEST-STORY')?.passage).toBe('Intro');
    expect(await Story.getSaveInfo('outgoing')).toBeNull();
  }
});
