// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('observes authored CSS whitespace and block layout in all reader surfaces (#835, #836)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      Start:
        '<style>.row { display:block } .poem { white-space:pre-wrap }</style>' +
        '<span class="row">North: forest</span><story-row class="row">South: lake</story-row>' +
        '<span class="poem">A  B\n&#32;&#32;C</span><span hidden>Secret</span>',
      StoryContext:
        '<span style="white-space:pre">Gold:  3\n&#32;&#32;Coins</span>',
      Popup:
        '<span style="display:block">Dialog</span><span style="white-space:pre-line">A  B\n&#32;&#32;C</span>',
    }),
  });
  await Story.waitForActions();
  const seen = Story.observe();
  expect(seen.text).toBe('North: forest\nSouth: lake\nA  B\n  C');
  expect(seen.context).toBe('Gold:  3\n  Coins');
  Story.openDialog('Popup');
  await Story.waitForActions();
  expect(Story.observe().dialogs).toEqual([
    { passage: 'Popup', text: 'Dialog\nA B\nC' },
  ]);
});
