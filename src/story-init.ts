import { ActionsDisabledContext } from './hooks/use-action';
import { h, render } from 'preact';
import {
  useStoryStore,
  recordStoryInitState,
  settingUpStart,
  missingPassage,
} from './store';
import { parseMarkup } from './markup/parse';
import { registerWidgetDefinitions } from './widgets/register-widget-def';
import { renderNodes } from './markup/render';
import { setSaveTitlePassage } from './saves/save-manager';
import { emit } from './event-emitter';
import type { SavePayload } from './saves/types';

/** Hidden container holding the currently mounted StoryInit tree. */
let storyInitContainer: HTMLElement | null = null;

/**
 * Unmount the current StoryInit tree (running its effect cleanups, e.g.
 * pending {timed}/{repeat} timers) and remove its container.
 */
export function unmountStoryInit(): void {
  if (!storyInitContainer) return;
  render(null, storyInitContainer);
  storyInitContainer.remove();
  storyInitContainer = null;
}

/**
 * Execute the StoryInit passage: parse it and render all macros
 * into a detached DOM node so their side effects fire through the normal
 * Preact pipeline. This is macro-agnostic — any macro works in StoryInit.
 * Re-executing (on restart) first unmounts the previous StoryInit tree.
 */
export function executeStoryInit() {
  unmountStoryInit();

  const state = useStoryStore.getState();
  if (!state.storyData) return;

  const storyInit = state.storyData.passages.get('StoryInit');
  if (storyInit) {
    const ast = parseMarkup(storyInit.content);
    // Its own widgets are usable from the passage itself: the macros render
    // before the {widget} definitions' effects run.
    registerWidgetDefinitions(ast, 'StoryInit');

    // Mount into a persistent hidden container. It stays mounted until the
    // next execution (restart) — this lets async effects (useEffect,
    // setTimeout, etc.) inside StoryInit macros fire through the normal
    // Preact pipeline.
    const container = document.createElement('div');
    container.style.display = 'none';
    document.body.appendChild(container);
    storyInitContainer = container;
    settingUpStart(() =>
      render(
        h(
          ActionsDisabledContext.Provider,
          { value: true },
          h(() => renderNodes(ast), null),
        ),
        container,
      ),
    );

    // The start moment was recorded before StoryInit ran; its synchronous
    // changes ({set}, {do}) belong to it.
    recordStoryInitState();
  }

  // Register SaveTitle passage if it exists
  const saveTitlePassage = state.storyData.passages.get('SaveTitle');
  if (saveTitlePassage) {
    setSaveTitlePassage(saveTitlePassage.content);
  }
}

/**
 * Initialize a freshly booted story: run StoryInit, restore `session` (the
 * state a page refresh left behind) if there is one, then fire `storyinit`
 * once all state is settled. Without a session, what the `storyinit`
 * handlers set synchronously belongs to the start moment, like StoryInit's
 * changes; a restored session keeps the history it recorded.
 */
export function initializeStory(
  savedSession?: SavePayload | (() => SavePayload | undefined),
): void {
  executeStoryInit();
  // StoryInit can register the classes needed to revive saved variables.
  let session =
    typeof savedSession === 'function' ? savedSession() : savedSession;

  // A session that refers to a passage the story no longer has (it was
  // updated since) is dropped: the game starts from the beginning
  const missing = session
    ? missingPassage(useStoryStore.getState().storyData, session)
    : undefined;
  if (missing !== undefined) {
    console.warn(
      `spindle: discarding the saved session: the story no longer has the passage "${missing}"`,
    );
    session = undefined;
  }

  if (session) {
    useStoryStore.getState().loadFromPayload(session);
    emit('storyinit');
  } else {
    settingUpStart(() => emit('storyinit'));
    recordStoryInitState();
  }
}
