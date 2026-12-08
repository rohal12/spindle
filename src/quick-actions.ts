import { useStoryStore } from './store';
import { showRuntimeError } from './runtime-errors';

/**
 * QuickSave and QuickLoad as the built-in buttons and hotkeys perform them:
 * a failure is shown on the page and still rejects for action/automation
 * callers. DOM event handlers consume the rejection after it is shown.
 */
export async function quickSave(): Promise<void> {
  try {
    await useStoryStore.getState().save();
  } catch (error) {
    showRuntimeError('The game could not be saved:', error);
    throw error;
  }
}

export async function quickLoad(): Promise<void> {
  try {
    await useStoryStore.getState().load();
  } catch (error) {
    showRuntimeError('The saved game could not be loaded:', error);
    throw error;
  }
}
