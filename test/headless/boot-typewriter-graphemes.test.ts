// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('reveals one complete grapheme per tick (#893)', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '$first = "A"',
        Start: '{type 100ms}{$first}😊<span>e</span>\u0301👩‍👩‍👧‍👦!{/type}',
      }),
    });
    expect(Story.observe().text).toBe('');
    await vi.advanceTimersByTimeAsync(100);
    await Story.waitForActions();
    expect(Story.observe().text).toBe('A');

    Story.set('first', '🙃');
    await Story.waitForActions();
    expect(Story.observe().text).toBe('🙃');

    for (const prefix of ['🙃😊', '🙃😊é', '🙃😊é👩‍👩‍👧‍👦', '🙃😊é👩‍👩‍👧‍👦!']) {
      await vi.advanceTimersByTimeAsync(100);
      await Story.waitForActions();
      expect(Story.observe().text).toBe(prefix);
    }
  } finally {
    vi.useRealTimers();
  }
});
