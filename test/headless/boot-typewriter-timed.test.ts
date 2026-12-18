// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('updates grapheme boundaries when a nested timed macro reveals text', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '',
        Start: '{type 100ms}{timed 500ms}🙃{/timed}ABC{/type}',
      }),
    });
    await vi.advanceTimersByTimeAsync(100);
    await Story.waitForActions();
    expect(Story.observe().text).toBe('A');
    const inner = document.querySelector('.macro-type-inner')!;
    await new Promise<void>((resolve) => {
      const check = () => {
        if (inner.textContent !== '🙃ABC') return;
        observer.disconnect();
        resolve();
      };
      const observer = new MutationObserver(check);
      observer.observe(inner, { childList: true, subtree: true });
      check();
    });
    await Story.waitForActions();
    expect(Story.observe().text).toBe('🙃');
  } finally {
    vi.useRealTimers();
  }
});
