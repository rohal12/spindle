// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

// Separate file: Spindle's module state allows one story per module instance.
describe('a next-transition set at startup', () => {
  it('keeps startup and afternavigate overrides for the next move (#326, #899)', async () => {
    const html = storyHtml({
      StoryVariables: '$n = 0',
      Start: 'Start',
      Next: 'Next',
      Last: 'Last',
      End: 'End',
    }).replace(
      '</tw-storydata>',
      `<script role="script" id="twine-user-script" type="text/twine-javascript">Story.setTransition({ type: 'fade', duration: 1 });
Story.setNextTransition({ type: 'crossfade', duration: 1 });
Story.on('afternavigate', (passage) => {
  if (passage === 'Next') Story.setNextTransition({ type: 'none' });
});</script></tw-storydata>`,
    );
    const Story = await bootStory({ html, transitions: true });
    await Story.waitForActions();
    Story.goto('Next');
    await Story.waitForActions();
    expect(
      (document.querySelector('.passage') as HTMLElement).dataset.transition,
    ).toBe('crossfade');
    Story.goto('Last');
    await Story.waitForActions();
    expect(
      document.querySelector('.passage')?.getAttribute('data-transition'),
    ).toBe('none');
    Story.goto('End');
    await Story.waitForActions();
    expect(
      document.querySelector('.passage')?.getAttribute('data-transition'),
    ).toBe('fade');
  });
});
