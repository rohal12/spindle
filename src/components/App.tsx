import { useEffect } from 'preact/hooks';
import { useStoryStore } from '../store';
import { useStoryFields } from '../hooks/use-story-fields';
import { NobrContext } from '../markup/render';
import { StoryInterface } from './StoryInterface';
import { TriggerDialogHost } from './TriggerDialogHost';
import { RuntimeErrors } from './RuntimeErrors';
import { quickLoad, quickSave } from '../quick-actions';
import { shadowActiveElement } from '../utils/shadow-attachments';

const nonTextInputs = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const selectNavigationKeys = new Set([
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'End',
  'Home',
  'PageDown',
  'PageUp',
  'Enter',
  'Escape',
  'F4',
]);

export function App() {
  const { storyData, currentPassage, nobr } = useStoryFields(
    'storyData',
    'currentPassage',
    'nobr',
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const { quickSaveKey, quickLoadKey } = useStoryStore.getState();
      if (e.defaultPrevented || e.isComposing) return;
      const action =
        e.key === quickSaveKey
          ? quickSave
          : e.key === quickLoadKey
            ? quickLoad
            : null;
      if (!action) return;
      const origin = e.composedPath()[0] ?? e.target;
      const target =
        origin instanceof Element
          ? (shadowActiveElement(origin) ?? origin)
          : origin;
      if (
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLSelectElement &&
          ([...e.key].length === 1 || selectNavigationKeys.has(e.key))) ||
        (target instanceof HTMLInputElement &&
          !nonTextInputs.has(target.type)) ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return;
      e.preventDefault();
      action().catch(() => {});
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!storyData || !currentPassage) {
    return <div class="loading">Loading...</div>;
  }

  const content = (
    <>
      <StoryInterface />
      <TriggerDialogHost />
      <RuntimeErrors />
    </>
  );

  // One provider whatever `nobr` is: a changing tree shape would remount the
  // passage and run its mount-only macros again
  return <NobrContext.Provider value={nobr}>{content}</NobrContext.Provider>;
}
