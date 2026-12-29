// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('paces visible text from the first tick when hidden markup precedes it (#1182)', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '',
        Start:
          '{type 100ms}<span hidden>Hidden</span><span style="display:none">Invisible</span>Hi{/type}',
      }),
    });
    expect(Story.observe().text).toBe('');
    await vi.advanceTimersByTimeAsync(100);
    await Story.waitForActions();
    expect(Story.observe().text).toBe('H');
    await vi.advanceTimersByTimeAsync(100);
    await Story.waitForActions();
    expect(Story.observe().text).toBe('Hi');
  } finally {
    vi.useRealTimers();
  }
});
