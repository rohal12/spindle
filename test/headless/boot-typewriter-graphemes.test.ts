// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('reveals one complete grapheme per tick (#893)', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '',
        Start: '{type 100ms}A😊<span>e</span>\u0301👩‍👩‍👧‍👦!{/type}',
      }),
    });
    expect(Story.observe().text).toBe('');
    for (const prefix of ['A', 'A😊', 'A😊é', 'A😊é👩‍👩‍👧‍👦', 'A😊é👩‍👩‍👧‍👦!']) {
      await vi.advanceTimersByTimeAsync(100);
      await Story.waitForActions();
      expect(Story.observe().text).toBe(prefix);
    }
  } finally {
    vi.useRealTimers();
  }
});
