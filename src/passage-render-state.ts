import { createContext } from 'preact';
import { useStoryStore } from './store';
import { createListeners } from './utils/listeners';

/** Initial render of a deferred passage subtree, until its first commit. */
export const EntryRenderContext = createContext<{ pending: boolean } | null>(
  null,
);

// The last commit also marks the end of entry rendering for watcher replay.
let renderedNavigationId: number | null = null;
const mountedPassages = new Map<HTMLElement, number | undefined>();

export function markPassageRendered(
  navigationId: number | undefined,
  element: HTMLElement,
): () => void {
  if (navigationId !== undefined) renderedNavigationId = navigationId;
  mountedPassages.set(element, navigationId);
  return () => {
    mountedPassages.delete(element);
  };
}

export function getRenderedNavigationId(): number | null {
  return renderedNavigationId;
}

/** Current passage elements in document order, excluding transition copies. */
export function passageElements(
  navigationId: number | undefined,
): HTMLElement[] {
  return [...mountedPassages]
    .filter(([element, id]) => id === navigationId && element.isConnected)
    .map(([element]) => element)
    .sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
}

const lifecycleNavigation = { ready: -1, done: -1 };

/** Only the first display to reach each lifecycle stage runs its hidden code. */
export function claimPassageLifecycle(
  stage: keyof typeof lifecycleNavigation,
  navigationId: number,
): boolean {
  if (navigationId !== useStoryStore.getState().navigationId) return false;
  if (lifecycleNavigation[stage] === navigationId) return false;
  lifecycleNavigation[stage] = navigationId;
  return true;
}

// A live display with no passage yet records null, including during the
// outgoing part of a fade-through. An unmounted display leaves the map.
const shownNavigations = new Map<symbol, number | null>();
const shownListeners = createListeners();

export function recordPassageDisplay(key: symbol, navigationId: number | null) {
  shownNavigations.set(key, navigationId);
  shownListeners.notify();
}

export function removePassageDisplay(key: symbol) {
  shownNavigations.delete(key);
  shownListeners.notify();
}

/**
 * Wait until every live display has committed this navigation. Action waits
 * can finish during deliberate render deferral; story readiness waits for it.
 */
export function passageShown(allowDeferred = false): Promise<void> {
  const settled = () => {
    const { navigationId, renderDeferred } = useStoryStore.getState();
    return renderDeferred
      ? allowDeferred
      : [...shownNavigations.values()].every((id) => id === navigationId);
  };
  if (settled()) return Promise.resolve();
  return new Promise((resolve) => {
    let pending = false;
    const check = () => {
      if (pending) return;
      pending = true;
      // A restart can clear the flag and defer again in the same stack.
      queueMicrotask(() => {
        pending = false;
        if (!settled()) return;
        unsubscribeDisplay();
        unsubscribeStore();
        resolve();
      });
    };
    const unsubscribeDisplay = shownListeners.subscribe(check);
    const unsubscribeStore = useStoryStore.subscribe((state, previous) => {
      if (
        state.renderDeferred !== previous.renderDeferred ||
        state.navigationId !== previous.navigationId
      )
        check();
    });
  });
}
