// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { bootStory } from '../../src/headless';
import { runAutomation } from '../../src/automation/runner';
import { getBackend } from '../../src/saves/storage';
import { clearRuntimeErrors, getRuntimeErrors } from '../../src/runtime-errors';
import { storyHtml } from './story-html';

it('rejects failed quick actions and reports failed automation steps (#844)', async () => {
  const Story = await bootStory({
    html: storyHtml({
      Start: 'Start',
      StoryVariables: '$n = 0',
      StoryInterface: '{quicksave}{quickload}{passage}',
    }),
  });
  await Story.save();
  await Story.waitForActions();
  const backend = await getBackend();

  for (const [action, method, message] of [
    ['save:quicksave', backend.editSlot ? 'editSlot' : 'putSave', 'Disk full'],
    [
      'load:quickload',
      backend.getSlotSave ? 'getSlotSave' : 'getSave',
      'Read failed',
    ],
  ] as const) {
    const failure = vi
      .spyOn(backend, method)
      .mockRejectedValue(new Error(message));
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      clearRuntimeErrors();
      await expect(Story.performAction(action)).rejects.toThrow(message);
      const result = await runAutomation(Story, {
        name: 'Failed storage',
        steps: [{ action }],
      });
      expect(result).toEqual({
        success: false,
        stepsRun: 0,
        errors: [{ step: 0, message }],
      });
      expect(Story.observe().errors).toEqual([
        expect.stringContaining(message),
      ]);
      expect(getRuntimeErrors()[0]?.count).toBe(2);

      // Native clicks and hotkeys still display failures without an unhandled
      // rejection (Vitest also reports unhandled rejections as test failures).
      vi.stubGlobal('confirm', () => true);
      document
        .querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!
        .click();
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: action.startsWith('save:') ? 'F6' : 'F9',
          bubbles: true,
        }),
      );
      await vi.waitFor(() => expect(getRuntimeErrors()[0]?.count).toBe(4));
    } finally {
      failure.mockRestore();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  }
});
