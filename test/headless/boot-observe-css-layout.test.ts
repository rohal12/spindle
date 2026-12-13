// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { bootStory, createTranscript } from '../../src/headless';
import { storyHtml } from './story-html';

it('observes authored CSS whitespace and block layout in all reader surfaces (#835, #836)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      StoryVariables: '',
      Start:
        '<style>.row { display:block } .poem { white-space:pre-wrap }</style>' +
        '<span class="row">North:&nbsp;&nbsp;forest</span><story-row class="row">South: lake</story-row>' +
        '<span class="poem">A  B\n&#32;&#32;C</span><span hidden>Secret</span>',
      StoryContext:
        '<span style="white-space:pre">Gold:  3\n&#32;&#32;Coins</span><span> A&nbsp;&nbsp;B</span>',
      Popup:
        '<span style="display:block">&nbsp;Dialog&nbsp;&nbsp;name</span><span style="white-space:pre-line">A  B\n&#32;&#32;C</span>',
    }),
  });
  await Story.waitForActions();
  const seen = Story.observe();
  expect(seen.text).toBe('North:\u00a0\u00a0forest\nSouth: lake\nA  B\n  C');
  expect(seen.context).toBe('Gold:  3\n  Coins A\u00a0\u00a0B');
  const transcript = createTranscript(Story);
  Story.openDialog('Popup');
  await Story.waitForActions();
  expect(Story.observe().dialogs).toEqual([
    { passage: 'Popup', text: '\u00a0Dialog\u00a0\u00a0name\nA B\nC' },
  ]);
  await transcript.step('close-dialog:Popup');
  expect(transcript.entries[0]!.text).toBe(seen.text);
});
