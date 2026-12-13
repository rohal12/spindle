// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { Passage } from '../../src/components/Passage';
import { TriggerDialogHost } from '../../src/components/TriggerDialogHost';
import { useStoryStore } from '../../src/store';
import { installStoryAPI } from '../../src/story-api';
import { resetTriggers } from '../../src/triggers';
import {
  clearActions,
  getAction,
  getActions,
  resetIdCounters,
} from '../../src/action-registry';
import type { StoryData, Passage as PassageData } from '../../src/parser';

const passage = (pid: number, name: string, content: string): PassageData => ({
  pid,
  name,
  tags: [],
  metadata: {},
  content,
});

function makeStoryData(passages: PassageData[]): StoryData {
  return {
    name: 'Dialog Actions Test',
    startNode: 1,
    ifid: 'dialog-actions-test',
    format: 'spindle',
    formatVersion: '0.1.0',
    passages: new Map(passages.map((p) => [p.name, p])),
    passagesById: new Map(passages.map((p) => [p.pid, p])),
    userCSS: '',
    userScript: '',
  };
}

describe('dialog open and close actions (#540)', () => {
  let container: HTMLElement;

  beforeEach(() => {
    resetTriggers();
    clearActions();
    resetIdCounters();
    useStoryStore
      .getState()
      .init(
        makeStoryData([
          passage(1, 'Start', ''),
          passage(2, 'Inventory', 'Inventory content'),
        ]),
      );
    installStoryAPI();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => render(null, container));
    container.remove();
  });

  const show = (content: string) =>
    act(() => {
      render(
        <>
          <TriggerDialogHost />
          <Passage passage={passage(1, 'Start', content)} />
        </>,
        container,
      );
    });
  const panels = () => container.querySelectorAll('.dialog-panel');
  const ofType = (type: string) => getActions().filter((a) => a.type === type);

  it('registers {dialog} as an open-dialog action that opens it', () => {
    show('{dialog "View Inventory"}Inventory{/dialog}');
    const action = getAction('open-dialog:"View Inventory"');
    expect(action).toMatchObject({
      type: 'open-dialog',
      label: 'View Inventory',
      target: 'Inventory',
    });
    expect(ofType('close-dialog')).toEqual([]);

    act(() => action!.perform());
    expect(panels()).toHaveLength(1);
  });

  it('uses the author #id for the open action', () => {
    show('{#inv dialog "View Inventory"}Inventory{/dialog}');
    expect(getAction('inv')?.type).toBe('open-dialog');
  });

  it('registers the close button while the dialog is shown', () => {
    show('{dialog "View Inventory"}Inventory{/dialog}');
    act(() => getAction('open-dialog:"View Inventory"')!.perform());
    const close = getAction('close-dialog:Inventory');
    expect(close).toMatchObject({
      type: 'close-dialog',
      label: 'Close',
      target: 'Inventory',
    });

    act(() => close!.perform());
    expect(panels()).toHaveLength(0);
    expect(ofType('close-dialog')).toEqual([]);
  });

  it('registers no close action for a noclose dialog', () => {
    show('{dialog "View Inventory" noclose}Inventory{/dialog}');
    act(() => getAction('open-dialog:"View Inventory" noclose')!.perform());
    expect(panels()).toHaveLength(1);
    expect(ofType('close-dialog')).toEqual([]);
  });

  it('closes a dialog opened through Story.openDialog()', () => {
    show('');
    act(() => window.Story.openDialog('Inventory'));
    expect(panels()).toHaveLength(1);
    act(() => getAction('close-dialog:Inventory')!.perform());
    expect(panels()).toHaveLength(0);
    expect(window.Story.isDialogOpen()).toBe(false);
  });

  it('closes the requested underlying dialog and keeps the top dialog mounted (#866)', () => {
    show('');
    act(() => {
      window.Story.openDialog('Inventory');
      window.Story.openDialog('Start');
    });
    const top = panels()[1];

    act(() => window.Story.performAction('close-dialog:Inventory'));

    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toBe(top);
    expect(ofType('close-dialog').map((action) => action.target)).toEqual([
      'Start',
    ]);

    act(() => window.Story.closeDialog());
    expect(panels()).toHaveLength(0);
    expect(window.Story.isDialogOpen()).toBe(false);
  });

  it('keeps duplicate passage dialogs independent when the first closes (#866)', () => {
    show('');
    act(() => {
      window.Story.openDialog('Inventory', { panelClass: 'first' });
      window.Story.openDialog('Inventory', { panelClass: 'second' });
    });
    const second = container.querySelector('.second');

    act(() => window.Story.performAction('close-dialog:Inventory'));

    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toBe(second);
    expect(container.querySelector('.first')).toBeNull();

    act(() => window.Story.performAction('close-dialog:Inventory:2'));
    expect(panels()).toHaveLength(0);
  });

  it('closes the next dialog when an action and the public API close synchronously (#866)', () => {
    show('');
    act(() => {
      window.Story.openDialog('Inventory');
      window.Story.openDialog('Start');
    });

    act(() => {
      window.Story.performAction('close-dialog:Start');
      window.Story.closeDialog();
    });

    expect(panels()).toHaveLength(0);
    expect(window.Story.isDialogOpen()).toBe(false);
  });

  it('ignores a closed dialog callback after another instance opens (#866)', () => {
    show('');
    act(() => window.Story.openDialog('Inventory'));
    const close = getAction('close-dialog:Inventory')!.perform;
    act(() => close());
    act(() => window.Story.openDialog('Inventory'));
    const reopened = panels()[0];

    act(() => close());

    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toBe(reopened);
    expect(window.Story.isDialogOpen()).toBe(true);
  });
});
