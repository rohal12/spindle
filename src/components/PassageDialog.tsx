import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'preact/hooks';
import { parseMarkup } from '../markup/parse';
import { parseGeneration } from '../markup/parse-generation';
import {
  renderNodes,
  FlowContext,
  InlineContext,
  StructuralContext,
  NobrContext,
  ViewScopeContext,
  InterfaceContext,
  useViewScope,
} from '../markup/render';
import { usePassageRenderOptions } from '../hooks/use-render-options';
import { useStoryFields } from '../hooks/use-story-fields';
import { emitFromRender } from '../event-emitter';
import { useModalFocus } from '../hooks/use-modal-focus';
import {
  openDialogPanels,
  registerOpenDialog,
  type DialogRequest,
} from '../triggers';
import {
  composedChildNodes,
  composedElements,
  composedParent,
  isReaderVisible,
} from '../utils/element-visibility';
import {
  attachedShadowRoot,
  watchShadowAttachments,
} from '../utils/shadow-attachments';
import { observableText, observationIndexes } from '../observe/observable-text';
import { watchStylesheetRuleChanges } from '../utils/stylesheet-rule-changes';
import { errorMessage } from '../utils/error-message';
import { actionAttributes, useControlAction } from '../hooks/use-action';

import { DialogCloseContext, DialogPanelContext } from './dialog-close-context';

export { DialogCloseContext };

/** A dialog that closed, by its passage and its place in the opening order. */
interface ClosedDialog {
  passage: string;
  opened: number;
}

/** How many dialogs have rendered: the place of the last in opening order. */
let dialogsOpened = 0;

/** The dialogs unmounted by the render pass under way, not announced yet. */
let closedDialogs: ClosedDialog[] = [];

/**
 * Emit `dialogclose` for a dialog that is unmounting, once the render pass
 * that unmounts it is over. The effect cleanups run before the dialog's DOM is
 * removed, and of dialogs closing together the lower one unmounts first,
 * while only the last restores focus (see useModalFocus): by the next
 * microtask the dialogs are gone, focus is back and `Story.isDialogOpen()`
 * tells the close. Dialogs that closed together are announced innermost
 * first.
 */
function announceDialogClose(closed: ClosedDialog): void {
  if (closedDialogs.length === 0) {
    queueMicrotask(() => {
      const dialogs = closedDialogs.sort((a, b) => b.opened - a.opened);
      closedDialogs = [];
      for (const { passage } of dialogs) emitFromRender('dialogclose', passage);
    });
  }
  closedDialogs.push(closed);
}

interface PassageDialogProps {
  passageName?: string;
  fallbackMarkup?: string;
  panelClass?: string;
  onClose?: () => void;
  request?: DialogRequest;
  /**
   * The dialog's accessible name. Without one, the first visible heading in
   * the dialog names it, or else its passage.
   */
  label?: string;
  /** Show the default `✕` button. Defaults to `dismissible`. */
  showCloseButton?: boolean;
  /**
   * When `false`, the player cannot dismiss the dialog: backdrop clicks are
   * ignored and the `✕` button is hidden (unless `showCloseButton` is set
   * explicitly). The dialog can still be closed programmatically.
   */
  dismissible?: boolean;
}

/** A directly referenced hidden label still contributes its contents. */
function hiddenLabelText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (!(node instanceof Element) || node.matches('style, script')) return '';
  if (node.matches('img')) {
    const alt = node.getAttribute('aria-label') || node.getAttribute('alt');
    return alt ? ` ${alt} ` : '';
  }
  return composedChildNodes(node).map(hiddenLabelText).join('');
}

function headingLabelReferences(heading: HTMLElement): (Element | null)[] {
  const scope = heading.getRootNode() as Document | ShadowRoot;
  return Array.from(
    heading.ariaLabelledByElements ??
      (heading.getAttribute('aria-labelledby') ?? '')
        .split(/[\t\n\f\r ]+/)
        .filter(Boolean)
        .map((id) => scope.getElementById(id)),
  );
}

function dialogHeadingName(
  heading: HTMLElement,
  references: (Element | null)[],
): string {
  const indexes = { ...observationIndexes(), imageAlternatives: true };
  const text = (element: Element) =>
    element.getAttribute('aria-label')?.trim() ||
    element.getAttribute('alt')?.trim() ||
    (isReaderVisible(element)
      ? observableText(element, undefined, undefined, indexes)
      : hiddenLabelText(element)) ||
    element.getAttribute('title') ||
    '';
  const name = [...new Set(references)]
    .map((reference) => (reference ? text(reference) : ''))
    .join(' ')
    .trim();
  return (name || text(heading)).replace(/\s+/g, ' ').trim();
}

const stylesheetElements = 'style, link';
const stylesheetAttributes = ['href', 'rel', 'media', 'disabled', 'type'];

function containsStylesheet(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.matches(stylesheetElements) ||
      node.querySelector(stylesheetElements) !== null)
  );
}

function changesStylesheet(record: MutationRecord): boolean {
  if (record.target instanceof Element) {
    if (record.target.matches(stylesheetElements)) return true;
  } else if (record.target.parentElement?.matches('style')) return true;
  return (
    Array.from(record.addedNodes).some(containsStylesheet) ||
    Array.from(record.removedNodes).some(containsStylesheet)
  );
}

export function PassageDialog({
  passageName,
  fallbackMarkup,
  panelClass,
  onClose,
  request,
  label,
  dismissible = true,
  showCloseButton = dismissible,
}: PassageDialogProps) {
  // Stabilize onClose so DialogCloseContext value doesn't change identity
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const unregisterRef = useRef<(() => void) | undefined>(undefined);
  const stableOnClose = useCallback(() => {
    // Every close route advances the registry before Preact unmounts the
    // dialog, so a synchronous Story.closeDialog() reaches the next entry.
    unregisterRef.current?.();
    onCloseRef.current?.();
  }, []);

  const { storyData } = useStoryFields('storyData');

  const passage = passageName
    ? storyData?.passages.get(passageName)
    : undefined;
  const markup = passage?.content ?? fallbackMarkup;
  const missingContent = markup === undefined;
  const canDismiss = missingContent || dismissible;
  // A [nobr] passage renders without <p> wrapping in a dialog too, like
  // Passage and {include} (top-level text and nested content).
  const nobr = passage?.tags.includes('nobr') ?? false;

  const options = usePassageRenderOptions(nobr);

  const content = useMemo(() => {
    if (markup === undefined) {
      return (
        <div class="error">
          {passageName
            ? `Dialog: no passage named ${JSON.stringify(passageName)}`
            : 'Dialog: no content available'}
        </div>
      );
    }
    try {
      const ast = parseMarkup(markup);
      const nodes = renderNodes(ast, options);
      return nobr ? (
        <NobrContext.Provider value={true}>{nodes}</NobrContext.Provider>
      ) : (
        nodes
      );
    } catch (err) {
      return <div class="error">Error in dialog: {errorMessage(err)}</div>;
    }
  }, [markup, nobr, passageName, options.nobrBodies, parseGeneration()]);

  const panelRef = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const viewScope = useViewScope();

  // Focus into the dialog, trap Tab, Escape to close, restore focus on close.
  // Declared before the dialogrender effect so handlers can move focus.
  useModalFocus(panelRef, '.dialog-body', canDismiss, stableOnClose);

  // Be on the stack of displayed dialogs the Story dialog API works on.
  useLayoutEffect(() => {
    const unregister = registerOpenDialog(
      stableOnClose,
      panelRef.current,
      request,
    );
    unregisterRef.current = unregister;
    return unregister;
  }, [stableOnClose, request]);

  // Name the dialog after its first visible heading when no label is given
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const body = panel?.querySelector('.dialog-body');
    if (!panel || !body || label !== undefined) return;
    const doc = panel.ownerDocument;
    const generatedId = `${labelId}-heading`;
    let namedHeading: HTMLElement | undefined;
    let shadowRoots = new Set<ShadowRoot>();
    let queued = false;
    let disposed = false;
    let resetTask: ReturnType<typeof setTimeout> | undefined;
    const clearGeneratedId = () => {
      if (namedHeading?.id === generatedId) namedHeading.removeAttribute('id');
      namedHeading = undefined;
    };
    const schedule = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!disposed) sync();
      });
    };
    const observer = new MutationObserver(schedule);
    const stylesheetObserver = new MutationObserver((records) => {
      if (records.some(changesStylesheet)) schedule();
    });
    const afterReset = () => {
      // A trusted reset can run microtasks before restoring control defaults.
      resetTask ??= setTimeout(() => {
        resetTask = undefined;
        schedule();
      }, 0);
    };
    const stylesheetLoaded = ({ target }: Event) => {
      if (target instanceof Element && target.matches(stylesheetElements))
        schedule();
    };
    const subtree: MutationObserverInit = {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: [
        'id',
        'hidden',
        'aria-hidden',
        'aria-label',
        'aria-labelledby',
        'alt',
        'title',
        'inert',
        'class',
        'style',
        'open',
        'slot',
        'name',
        ...stylesheetAttributes,
      ],
    };
    const controlEvents = ['input', 'change', 'slotchange'];
    const watchEvents = (root: EventTarget, add: boolean) => {
      const listen = add ? root.addEventListener : root.removeEventListener;
      for (const type of controlEvents) listen.call(root, type, schedule, true);
      listen.call(root, 'reset', afterReset, true);
      listen.call(root, 'load', stylesheetLoaded, true);
      listen.call(root, 'error', stylesheetLoaded, true);
    };
    const sync = () => {
      observer.disconnect();
      const nestedPanels = new Set(openDialogPanels());
      const roots = new Set<ShadowRoot>();
      let heading: HTMLElement | undefined;
      for (const candidate of composedElements(body)) {
        const root = attachedShadowRoot(candidate);
        if (root) roots.add(root);
        if (heading || !candidate.matches('h1, h2, h3, h4, h5, h6')) continue;
        let at: Element | null = candidate;
        while (at && at !== body && !nestedPanels.has(at))
          at = composedParent(at);
        if (at === body && isReaderVisible(candidate)) heading = candidate;
      }
      if (heading !== namedHeading) clearGeneratedId();
      const scope = panel.getRootNode() as Document | ShadowRoot;
      const sameScope = heading?.getRootNode() === scope;
      const references = heading ? headingLabelReferences(heading) : [];
      const useHeadingReference = sameScope && !references.some(Boolean);
      let name = passageName;
      // An element reference preserves the authored ID even when it is reused
      // in another passage. Resolve the text directly if the heading itself
      // names another element, since browsers don't follow the second reference.
      if (
        heading &&
        useHeadingReference &&
        heading.id &&
        heading.id !== generatedId &&
        'ariaLabelledByElements' in panel
      ) {
        if (panel.ariaLabelledByElements?.[0] !== heading)
          panel.ariaLabelledByElements = [heading];
      } else if (
        heading &&
        useHeadingReference &&
        (heading.id
          ? scope.getElementById(heading.id) === heading
          : !scope.getElementById(generatedId))
      ) {
        if (!heading.id) {
          heading.id = generatedId;
          namedHeading = heading;
        }
        if (panel.getAttribute('aria-labelledby') !== heading.id)
          panel.setAttribute('aria-labelledby', heading.id);
      } else {
        if (panel.hasAttribute('aria-labelledby'))
          panel.removeAttribute('aria-labelledby');
        if (heading) name = dialogHeadingName(heading, references) || name;
      }
      if (name === undefined) panel.removeAttribute('aria-label');
      else if (panel.getAttribute('aria-label') !== name)
        panel.setAttribute('aria-label', name);

      observer.observe(panel, subtree);
      if (heading && references.length) {
        // Referenced labels may be outside the panel or be replaced by ID.
        observer.observe(heading.getRootNode(), subtree);
        for (const reference of references) {
          if (reference && reference.getRootNode() !== heading.getRootNode())
            observer.observe(reference, subtree);
        }
      }
      for (const root of shadowRoots) {
        if (!roots.has(root)) watchEvents(root, false);
      }
      for (const root of roots) {
        if (!shadowRoots.has(root)) watchEvents(root, true);
        observer.observe(root, subtree);
      }
      shadowRoots = roots;
      // An ancestor's attributes can change which heading the dialog shows.
      for (
        let ancestor = composedParent(panel);
        ancestor;
        ancestor = composedParent(ancestor)
      )
        observer.observe(ancestor, { attributes: true });
    };
    sync();
    stylesheetObserver.observe(doc, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: stylesheetAttributes,
    });
    watchEvents(doc, true);
    const stopWatchingAttachments = watchShadowAttachments(schedule);
    const stopWatchingRules = doc.defaultView
      ? watchStylesheetRuleChanges(doc.defaultView, schedule)
      : undefined;
    return () => {
      disposed = true;
      observer.disconnect();
      stylesheetObserver.disconnect();
      clearTimeout(resetTask);
      stopWatchingAttachments();
      stopWatchingRules?.();
      watchEvents(doc, false);
      for (const root of shadowRoots) watchEvents(root, false);
      clearGeneratedId();
      panel.removeAttribute('aria-labelledby');
    };
  }, [label, labelId, passageName]);

  // Signal that the dialog's DOM is committed (once per open), and that the
  // dialog has closed (once for each dialogrender, with the same passage).
  useLayoutEffect(() => {
    if (!panelRef.current) return;
    const closed = { passage: passageName ?? '', opened: ++dialogsOpened };
    emitFromRender('dialogrender', closed.passage, panelRef.current);
    return () => announceDialogClose(closed);
  }, []);

  const handleBackdrop = (e: MouseEvent) => {
    if (!canDismiss) return;
    // Only a click on this overlay itself: a nested dialog's backdrop click
    // bubbles through the outer overlay, whose target is not its own.
    if (e.target === e.currentTarget) stableOnClose();
  };

  const cls = panelClass ? `dialog-panel ${panelClass}` : 'dialog-panel';

  return (
    <InterfaceContext.Provider value={false}>
      <DialogCloseContext.Provider value={stableOnClose}>
        <DialogPanelContext.Provider value={panelRef}>
          <div
            class="dialog-overlay"
            onClick={handleBackdrop}
          >
            <div
              ref={panelRef}
              class={cls}
              role="dialog"
              data-dialog-passage={passageName}
              aria-modal="true"
              aria-label={label ?? passageName}
              tabIndex={-1}
            >
              {(missingContent || showCloseButton) && (
                <DialogCloseButton
                  dialogName={passageName ?? label ?? 'dialog'}
                  passageName={passageName}
                  onClose={stableOnClose}
                />
              )}
              <div class="dialog-body">
                <ViewScopeContext.Provider value={viewScope}>
                  {/* Not part of the sentence its button stands in */}
                  <InlineContext.Provider value={false}>
                    <StructuralContext.Provider value={false}>
                      <FlowContext.Provider value="prose">
                        {content}
                      </FlowContext.Provider>
                    </StructuralContext.Provider>
                  </InlineContext.Provider>
                </ViewScopeContext.Provider>
              </div>
            </div>
          </div>
        </DialogPanelContext.Provider>
      </DialogCloseContext.Provider>
    </InterfaceContext.Provider>
  );
}

/**
 * The `✕` button, registered as a `close-dialog` action while the dialog is
 * shown, so whatever opened it through the API can close it too (#540).
 */
function DialogCloseButton({
  dialogName,
  passageName,
  onClose,
}: {
  dialogName: string;
  passageName?: string;
  onClose: () => void;
}) {
  const action = useControlAction({
    type: 'close-dialog',
    key: dialogName,
    label: 'Close',
    target: passageName,
    perform: onClose,
  });

  return (
    <button
      type="button"
      {...actionAttributes(action, { cls: 'dialog-close' })}
      aria-label="Close"
      onClick={onClose}
    >
      ✕
    </button>
  );
}
