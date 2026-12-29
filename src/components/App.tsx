import { useEffect } from 'preact/hooks';
import { useStoryStore } from '../store';
import { useStoryFields } from '../hooks/use-story-fields';
import { NobrContext } from '../markup/render';
import { StoryInterface } from './StoryInterface';
import { TriggerDialogHost } from './TriggerDialogHost';
import { RuntimeErrors } from './RuntimeErrors';
import { quickLoad, quickSave } from '../quick-actions';
import { shadowActiveElement } from '../utils/shadow-attachments';

const arrowKeys = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']);
const rangeKeys = new Set([...arrowKeys, 'Home', 'End', 'PageDown', 'PageUp']);
const selectNavigationKeys = new Set([...rangeKeys, 'Enter', 'Escape', 'F4']);

function usesNativeControlKey(target: EventTarget | null, key: string) {
  const activates = key === ' ' || key === 'Enter';
  if (target instanceof HTMLInputElement) {
    switch (target.type) {
      case 'range':
        return rangeKeys.has(key);
      case 'radio':
        return key === ' ' || arrowKeys.has(key);
      case 'checkbox':
        return key === ' ';
      case 'button':
      case 'color':
      case 'file':
      case 'image':
      case 'reset':
      case 'submit':
        return activates;
      case 'hidden':
        return false;
      default:
        return true;
    }
  }
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLSelectElement &&
      ([...key].length === 1 || selectNavigationKeys.has(key))) ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    (target instanceof Element &&
      ((target.matches('button, summary') && activates) ||
        (target.matches('a[href], area[href]') && key === 'Enter')))
  );
}

export function App() {
  const { storyData, currentPassage, nobr } = useStoryFields(
    'storyData',
    'currentPassage',
    'nobr',
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      )
        return;
      const { quickSaveKey, quickLoadKey } = useStoryStore.getState();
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
      if (usesNativeControlKey(target, e.key)) return;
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
