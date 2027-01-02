// @vitest-environment node
/**
 * The play entry as published (`dist/pkg/play.js`): sessions run the story
 * in a worker on happy-dom. Requires `bun run build` first.
 */
import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { Worker } from 'worker_threads';
import type * as Play from '../../types/play';
import type * as Tooling from '../../types/tooling';
import { storyHtml } from '../headless/story-html';
import * as prettier from 'prettier';
import { formatPassage } from '../../src/format/format-passage';

const projectRoot = resolve(import.meta.dirname!, '../..');
const playUrl = pathToFileURL(resolve(projectRoot, 'dist/pkg/play.js')).href;
const { openPlaySession, resolveStoryHtml } = (await import(
  playUrl
)) as typeof Play;

const html = storyHtml({
  StoryVariables: '$name = ""\n$weapon = ""',
  StoryInit: '{set $name = "?"}{set $weapon = "sword"}',
  StoryContext: 'Name: {$name}',
  Start: [
    'The start.',
    '{listbox $weapon}{option "sword"}{option "axe"}{/listbox}',
    '[[Hall]]',
    '{dialog "Open map"}Map{/dialog}',
  ].join('\n'),
  Hall: 'A hall.',
  Map: 'A map.',
});

describe('package: @rohal12/spindle/play (dist/pkg/play.js)', () => {
  it('preserves rendered line breaks in a formatted passage with an interpolated style (#1257)', async () => {
    const source = '<div style="{$css}">a\n   b</div>';
    const formatted = await formatPassage(source, { prettier });
    for (const Start of [source, formatted]) {
      const session = await openPlaySession({
        trusted: true,
        html: storyHtml({
          StoryVariables: '$css = "white-space: pre"',
          Start,
        }),
      });
      try {
        expect((await session.observe()).text).toBe('a\nb');
      } finally {
        await session.close();
      }
    }
  });

  it('focuses native dialogs, restores focus and applies modal state (#1281, #1282)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<button id="opener">Open</button><button id="outside">Outside</button>' +
          '<svg><a id="svg-opener" href="#open"><text>Open</text></a></svg>' +
          '<dialog><input id="first"><input id="preferred" autofocus></dialog>' +
          '<dialog id="empty">Empty</dialog>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const [opener, outside] = element.querySelectorAll('button');
          const [dialog, empty] = element.querySelectorAll('dialog');
          const preferred = element.querySelector('#preferred');
          const result = [];
          const read = () => result.push([document.activeElement.id,
            dialog.matches(':modal'), element.querySelector(':modal') === dialog]);
          for (const method of ['show', 'showModal']) {
            document.activeElement.blur();
            dialog[method]();
            read();
            dialog.close();
            result.push(document.activeElement === document.body);
          }
          element.querySelector('#svg-opener').focus();
          dialog.showModal();
          dialog.close();
          read();
          opener.focus();
          dialog.showModal();
          read();
          outside.focus();
          read();
          empty.showModal();
          preferred.focus();
          result.push(document.activeElement.id, empty.matches(':modal'));
          empty.close();
          read();
          dialog.close();
          read();
          outside.focus();
          read();
          dialog.show();
          read();
          opener.focus();
          dialog.close();
          read();
          preferred.removeAttribute('autofocus');
          dialog.show();
          read();
          dialog.close();
          read();
          dialog.style.display = 'none';
          for (const method of ['show', 'showModal']) {
            opener.focus();
            dialog[method]();
            result.push(document.activeElement === document.body);
            dialog.close();
            result.push(document.activeElement === (method === 'showModal' ? opener : document.body));
          }
          const detached = document.createElement('dialog');
          detached.show();
          result.push(document.activeElement === opener);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['preferred', false, false],
          true,
          ['preferred', true, true],
          true,
          ['svg-opener', false, false],
          ['preferred', true, true],
          ['preferred', true, true],
          'empty',
          true,
          ['preferred', true, true],
          ['opener', false, false],
          ['outside', false, false],
          ['preferred', false, false],
          ['opener', false, false],
          ['first', false, false],
          ['opener', false, false],
          true,
          true,
          true,
          true,
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('dismisses unrelated auto and hint popovers when opening dialogs (#1283)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<div popover><dialog>Nested</dialog></div><div popover="hint">Hint</div>' +
          '<div popover="manual">Manual</div><dialog>Sibling</dialog>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const popovers = [...element.querySelectorAll('[popover]')];
          const [auto, hint, manual] = popovers;
          const [nested, sibling] = element.querySelectorAll('dialog');
          const result = [];
          const read = () => result.push(popovers.map(item => item.matches(':popover-open')));
          manual.showPopover();
          for (const method of ['show', 'showModal']) {
            auto.showPopover();
            hint.showPopover();
            nested[method]();
            read();
            nested.close();
            hint.showPopover();
            sibling[method]();
            read();
            sibling.close();
          }
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [true, false, true],
          [false, false, true],
          [true, false, true],
          [false, false, true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('focuses SVG content in a modal inside an inert ancestor (#1281, #1282)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<button id="outside">Outside</button><section inert><dialog>' +
          '<div inert><input id="blocked"></div>' +
          '<svg><a id="inside" href="#inside"><text>Inside</text></a></svg>' +
          '</dialog></section>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const outside = element.querySelector('#outside');
          const dialog = element.querySelector('dialog');
          outside.focus();
          dialog.showModal();
          const result = [document.activeElement.id];
          element.querySelector('#blocked').focus();
          result.push(document.activeElement.id);
          outside.focus();
          result.push(document.activeElement.id);
          dialog.close();
          result.push(document.activeElement.id);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: ['inside', 'inside', 'inside', 'outside'],
      });
    } finally {
      await session.close();
    }
  });

  it('dispatches through form and control slots with listener-specific paths (#1284)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<div></div>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const result = [];
          for (const [mode, slottedForm] of [['open', true], ['closed', true], ['closed', false]]) {
            const host = document.createElement('div');
            element.append(host);
            host.innerHTML = slottedForm ? '<form><input name="parentNode"></form>' : '<input>';
            const root = host.attachShadow({ mode });
            root.innerHTML = slottedForm ? '<section><slot></slot></section>' : '<form><slot></slot></form>';
            const input = host.querySelector('input');
            for (const node of [root.querySelector('slot'), root.querySelector('*'), root, host]) {
              node.addEventListener('change', event => {
                result.push([event.target === input,
                  event.composedPath().slice(0, event.composedPath().indexOf(host) + 1)
                    .map(item => item === root ? '#shadow-root' : item.nodeName)]);
              });
            }
            input.dispatchEvent(new Event('change', { bubbles: true, composed: mode === 'open' }));
          }
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      const slottedForm = [
        'INPUT',
        'FORM',
        'SLOT',
        'SECTION',
        '#shadow-root',
        'DIV',
      ];
      const slottedInput = ['INPUT', 'SLOT', 'FORM', '#shadow-root', 'DIV'];
      expect(await session.get(['result'])).toEqual({
        result: [
          ...Array.from({ length: 4 }, () => [true, slottedForm]),
          ...Array.from({ length: 3 }, () => [true, slottedForm]),
          [true, ['INPUT', 'FORM', 'DIV']],
          ...Array.from({ length: 3 }, () => [true, slottedInput]),
          [true, ['INPUT', 'DIV']],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('clears both propagation flags on redispatch while preserving cancellation (#1285)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<form><input></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const input = element.querySelector('input');
          const form = element.querySelector('form');
          const result = [];
          for (const type of ['stopPropagation', 'stopImmediatePropagation']) {
            const event = new Event(type, { bubbles: true, cancelable: true });
            input.addEventListener(type, event => {
              event[type]();
              event.preventDefault();
              result.push('stop');
            }, { once: true });
            input.addEventListener(type, () => result.push('input'));
            form.addEventListener(type, () => result.push('form'));
            for (let i = 0; i < 2; i++) {
              result.push(input.dispatchEvent(event), event.cancelBubble, event.defaultPrevented);
            }
          }
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'stop',
          'input',
          false,
          false,
          true,
          'input',
          'form',
          false,
          false,
          true,
          'stop',
          false,
          false,
          true,
          'input',
          'form',
          false,
          false,
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('activates label controls from label text and leaves links and buttons independent (#1286)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><label><input type="checkbox"><span>Accept</span> <a href="#terms"><em>Terms</em></a>' +
          '<svg><a href="#terms"><text>Terms</text></a>' +
          '<a xlink:href="#terms"><text>More terms</text></a></svg></label>' +
          '<label for="other"><span>Enable</span> <button type="button"><strong>Help</strong></button></label>' +
          '<input id="other" type="checkbox"></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const result = [];
          const boxes = [...element.querySelectorAll('input')];
          element.querySelector('button').addEventListener('click', () => result.push('help'));
          for (const selector of ['em', 'strong', 'label span', 'label[for] span']) {
            element.querySelector(selector).click();
            result.push(boxes.map(box => box.checked));
          }
          for (const text of element.querySelectorAll('text')) {
            text.dispatchEvent(new MouseEvent('click', {
              bubbles: true, cancelable: true, composed: true
            }));
            result.push(boxes.map(box => box.checked));
          }
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, false],
          'help',
          [false, false],
          [true, false],
          [true, true],
          [true, true],
          [true, true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('honors dialog toggle and cancel events and preserves scripted results (#1269, #1270, #1276)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<dialog id="panel">Panel</dialog><dialog id="other">Other</dialog><button commandfor="panel" command="show-modal">Open</button>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const panel = element.querySelector('#panel');
          const other = element.querySelector('#other');
          const button = element.querySelector('button');
          const result = [];
          const closes = [];
          other.addEventListener('toggle', event => {
            result.push(['other toggle', event.oldState, event.newState]);
          });
          for (const type of ['beforetoggle', 'toggle', 'cancel', 'close']) {
            panel.addEventListener(type, event => {
              const events = type === 'close' ? closes : result;
              events.push([type, event.oldState ?? null, event.newState ?? null,
                event.cancelable, event.source === button, panel.open, panel.returnValue]);
              if (type === 'beforetoggle' && (event.source === button || event.newState === 'closed'))
                event.preventDefault();
            });
          }
          button.click();
          result.push(panel.open);
          panel.showModal();
          panel.addEventListener('cancel', event => event.preventDefault(), { once: true });
          panel.requestClose('ignored');
          result.push(panel.open, panel.returnValue);
          panel.requestClose('confirmed');
          result.push(panel.open, panel.returnValue);
          other.show();
          panel.show();
          panel.close();
          panel.close('ignored');
          result.push(panel.open, panel.returnValue);
          panel.requestClose('ignored again');
          result.push('sync', closes.length);
          setTimeout(() => Story.set('result', [...result, ...closes]), 0);
        });{/do}`,
      }),
    });
    try {
      await expect
        .poll(() => session.get(['result']))
        .toEqual({
          result: [
            ['beforetoggle', 'closed', 'open', true, true, false, ''],
            false,
            ['beforetoggle', 'closed', 'open', true, false, false, ''],
            ['cancel', null, null, true, false, true, ''],
            true,
            '',
            ['cancel', null, null, true, false, true, ''],
            ['beforetoggle', 'open', 'closed', false, false, true, ''],
            false,
            'confirmed',
            ['beforetoggle', 'closed', 'open', true, false, false, 'confirmed'],
            ['beforetoggle', 'open', 'closed', false, false, true, 'confirmed'],
            false,
            'confirmed',
            'sync',
            0,
            ['other toggle', 'closed', 'open'],
            ['toggle', 'closed', 'closed', false, false, false, 'confirmed'],
            ['close', null, null, false, false, false, 'confirmed'],
            ['close', null, null, false, false, false, 'confirmed'],
          ],
        });
    } finally {
      await session.close();
    }
  });

  it('reports at-target phases and retargets form events through shadow hosts (#1271, #1273)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<form><input></form><div id="host"></div>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const phases = [];
          const lightInput = element.querySelector('input');
          const logPhase = event => phases.push(event.eventPhase);
          lightInput.addEventListener('sample', logPhase, true);
          lightInput.addEventListener('sample', logPhase);
          lightInput.dispatchEvent(new Event('sample', { bubbles: true }));
          lightInput.removeEventListener('sample', logPhase, true);
          lightInput.dispatchEvent(new Event('sample'));
          const host = element.querySelector('#host');
          const root = host.attachShadow({ mode: 'open' });
          root.innerHTML = '<div></div>';
          const innerHost = root.querySelector('div');
          const innerRoot = innerHost.attachShadow({ mode: 'closed' });
          innerRoot.innerHTML = '<form><input></form>';
          const input = innerRoot.querySelector('input');
          const seen = [];
          for (const [name, node, target] of [
            ['outer', element, host], ['host', host, host],
            ['innerHost', innerHost, innerHost], ['input', input, input],
          ]) {
            for (const capture of [true, false]) {
              node.addEventListener('change', event => seen.push([
                name, capture, event.target === target, event.eventPhase,
                event.composedPath()[0] === (name === 'input' ? input : innerHost),
              ]), capture);
            }
          }
          input.dispatchEvent(new Event('change', { composed: true }));
          Story.set('result', [phases, seen]);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          [2, 2, 2],
          [
            ['outer', true, true, 1, true],
            ['host', true, true, 2, true],
            ['innerHost', true, true, 2, true],
            ['input', true, true, 2, true],
            ['input', false, true, 2, true],
            ['innerHost', false, true, 2, true],
            ['host', false, true, 2, true],
          ],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('dispatches and cancels button commands before applying native actions (#1260)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<button commandfor="panel" command="--Advance">Next</button>
          <dialog id="panel">Panel</dialog>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const button = element.querySelector('button');
          const panel = element.querySelector('dialog');
          const result = [];
          panel.addEventListener('command', event => {
            result.push([event.command, event.source === button, event instanceof CommandEvent,
              event.cancelable, event.bubbles, event.composed]);
            if (event.command === 'show-modal' && !panel.dataset.allow) event.preventDefault();
          });
          button.click();
          button.command = 'SHOW-MODAL';
          button.click();
          result.push(panel.open);
          panel.dataset.allow = 'yes';
          button.click();
          result.push(panel.open);
          panel.addEventListener('cancel', event => event.preventDefault(), { once: true });
          button.command = 'request-close';
          button.value = 'saved';
          button.click();
          result.push(panel.open, panel.returnValue);
          panel.addEventListener('cancel', () => { button.value = 'changed'; }, { once: true });
          button.click();
          result.push(panel.open, panel.returnValue);
          panel.showModal();
          button.command = 'close';
          button.removeAttribute('value');
          button.click();
          result.push(panel.open, panel.returnValue);
          panel.showModal();
          button.value = '';
          button.click();
          result.push(panel.open, panel.returnValue);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          ['--Advance', true, true, true, false, true],
          ['show-modal', true, true, true, false, true],
          false,
          ['show-modal', true, true, true, false, true],
          true,
          ['request-close', true, true, true, false, true],
          true,
          '',
          ['request-close', true, true, true, false, true],
          false,
          'saved',
          ['close', true, true, true, false, true],
          false,
          'saved',
          ['close', true, true, true, false, true],
          false,
          '',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps dialog and popover transitions, reflection, and focus in sync (#1261, #1262, #1263)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<input id="prior"><button popovertarget="a">Show</button>
          <div id="a" popover><input id="editor" autofocus></div>
          <dialog id="b" popover="manual">Panel</dialog>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const [a, b] = element.querySelectorAll('[popover]');
          const button = element.querySelector('button');
          const prior = element.querySelector('#prior');
          const result = [button.popoverTargetElement === a];
          prior.focus();
          a.showPopover();
          result.push(document.activeElement.id);
          a.hidePopover();
          result.push(document.activeElement.id);
          button.popoverTargetElement = b;
          result.push(button.getAttribute('popovertarget'), button.popoverTargetElement === b);
          button.setAttribute('popovertarget', 'a');
          button.click();
          result.push(a.matches(':popover-open'), b.matches(':popover-open'));
          a.hidePopover();
          button.popoverTargetElement = b;
          button.removeAttribute('popovertarget');
          result.push(button.popoverTargetElement);
          b.showPopover();
          try { b.showModal(); } catch (error) { result.push(error.name); }
          result.push(b.matches(':popover-open'), b.open);
          b.hidePopover();
          b.remove();
          try { b.showModal(); } catch (error) { result.push(error.name); }
          element.append(b);
          b.showPopover();
          result.push(b.matches(':popover-open'), b.open);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          true,
          'editor',
          'prior',
          '',
          true,
          true,
          false,
          null,
          'InvalidStateError',
          true,
          false,
          'InvalidStateError',
          true,
          false,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('uses submit input defaults and exposes fieldset custom errors (#1264, #1265)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form><fieldset><input name="ok" type="submit">
          <input name="empty" type="submit" value=""></fieldset></form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const fieldset = form.querySelector('fieldset');
          const validity = fieldset.validity;
          const controls = Array.from(form.querySelectorAll('input'));
          fieldset.setCustomValidity('No');
          const result = controls.map(control => Array.from(new FormData(form, control)));
          result.push(validity === fieldset.validity, validity.customError, validity.valid,
            fieldset.willValidate, fieldset.validationMessage, form.checkValidity());
          fieldset.setCustomValidity('');
          result.push(validity.customError, validity.valid);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          [['ok', 'Submit']],
          [['empty', '']],
          true,
          true,
          false,
          false,
          '',
          true,
          false,
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('uses native popover methods, event ordering and selector state (#1251)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<button id="source">Open</button><div id="panel" popover>Hint</div>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const source = element.querySelector('#source');
          const panel = element.querySelector('#panel');
          const result = [];
          panel.addEventListener('beforetoggle', event => event.preventDefault(), { once: true });
          result.push(panel.togglePopover(true), panel.matches(':popover-open'));
          for (const type of ['beforetoggle', 'toggle']) {
            panel.addEventListener(type, event => {
              result.push([type, event.oldState, event.newState, event.cancelable,
                event.source === source, event instanceof ToggleEvent]);
              Story.set('result', [...result]);
            });
          }
          panel.showPopover({ source });
          result.push(panel.matches(':popover-open'), panel.togglePopover({ force: true }));
          panel.hidePopover();
          result.push(panel.matches(':popover-open'));
          const detached = document.createElement('div');
          try { detached.showPopover(); } catch(error) { result.push(error.name); }
          detached.popover = 'auto';
          try { detached.showPopover(); } catch(error) { result.push(error.name); }
        });{/do}`,
      }),
    });
    try {
      await expect
        .poll(() => session.get(['result']))
        .toEqual({
          result: [
            false,
            false,
            ['beforetoggle', 'closed', 'open', true, true, true],
            true,
            true,
            ['beforetoggle', 'open', 'closed', false, false, true],
            false,
            'NotSupportedError',
            'InvalidStateError',
            ['toggle', 'closed', 'closed', false, false, true],
          ],
        });
    } finally {
      await session.close();
    }
  });

  it('revalidates a popover after beforetoggle listeners change it (#1251)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<div id="first" popover></div><div id="next" popover></div><dialog popover="manual"></dialog>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const first = element.querySelector('#first');
          const next = element.querySelector('#next');
          const result = [];
          const read = callback => {
            try { result.push(callback()); }
            catch (error) { result.push(error.name); }
          };
          const detached = document.createElement('div');
          detached.popover = 'auto';
          read(() => { detached.hidePopover(); return 'hidden'; });
          read(() => detached.togglePopover(false));
          read(() => first.togglePopover(0));
          first.addEventListener('beforetoggle', () => {
            read(() => first.showPopover());
            first.popover = 'manual';
          }, { once: true });
          read(() => first.togglePopover(true));
          first.hidePopover();
          first.popover = 'auto';
          first.showPopover();
          first.addEventListener('beforetoggle', () => {
            const third = document.createElement('div');
            third.popover = 'auto';
            element.append(third);
            read(() => third.togglePopover(true));
            next.remove();
          }, { once: true });
          read(() => next.togglePopover(true));
          result.push(first.matches(':popover-open'), next.matches(':popover-open'));
          element.append(next);
          next.addEventListener('beforetoggle', () => next.removeAttribute('popover'), { once: true });
          read(() => next.togglePopover(true));
          result.push(next.matches(':popover-open'));
          first.showPopover();
          first.addEventListener('beforetoggle', () => first.removeAttribute('popover'), { once: true });
          read(() => first.togglePopover(false));
          result.push(first.matches(':popover-open'));
          const dialog = element.querySelector('dialog');
          dialog.show();
          read(() => dialog.togglePopover(true));
          dialog.hidePopover();
          dialog.close();
          dialog.showModal();
          read(() => dialog.togglePopover(true));
          dialog.close();
          read(() => dialog.togglePopover(true));
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'hidden',
          'InvalidStateError',
          false,
          'InvalidStateError',
          true,
          'InvalidStateError',
          'InvalidStateError',
          false,
          false,
          'NotSupportedError',
          false,
          'NotSupportedError',
          false,
          true,
          'InvalidStateError',
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('restores empty dropdowns when options become available (#1252)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<select required>
          <optgroup disabled><option>A</option></optgroup><option disabled>B</option>
        </select><select size="2"><option disabled>C</option></select>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const [dropdown, listbox] = element.querySelectorAll('select');
          const read = () => [dropdown.selectedIndex, dropdown.value, dropdown.checkValidity()];
          const initial = read();
          dropdown.options[1].disabled = false;
          const enabled = read();
          dropdown.querySelector('optgroup').disabled = false;
          const preserved = read();
          dropdown.selectedIndex = -1;
          dropdown.querySelector('optgroup').disabled = true;
          dropdown.options[1].disabled = true;
          dropdown.selectedIndex = -1;
          dropdown.querySelector('optgroup').removeAttribute('disabled');
          listbox.options[0].disabled = false;
          Story.set('result', [initial, enabled, preserved, read(), listbox.selectedIndex]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [-1, '', false],
          [1, 'B', true],
          [1, 'B', true],
          [0, 'A', true],
          -1,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('reports missing values only for applicable required states (#1253)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><input required readonly><textarea required readonly></textarea></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const read = control => [control.validity.valueMissing, control.validity.valid];
          const result = [...form.elements].map(read);
          result.push(form.checkValidity());
          for (const type of ['hidden', 'submit', 'reset', 'button', 'number', 'checkbox', 'file', 'text']) {
            const input = document.createElement('input');
            input.type = type;
            input.required = true;
            input.readOnly = type !== 'text';
            result.push(read(input));
          }
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, true],
          [false, true],
          true,
          [false, true],
          [false, true],
          [false, true],
          [false, true],
          [false, true],
          [true, false],
          [true, false],
          [true, false],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('resolves named controls ahead of inherited form properties while activating the form (#1254, #1259)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<div dir="auto"><form id="search" action="/search">א<input name="action" value="explore">
          <input name="submit"><input name="reset"><input name="requestSubmit">
          <input name="checkValidity"><input name="elements"><input name="length">
          <input name="getAttribute"><input name="dispatchEvent"><input name="noValidate">
          <input name="id" value="authored-id"><input name="querySelector"><input name="parentNode">
          <input name="matches" dirname="direction">
          <input id="required" required>
          <button type="reset">Reset</button><button type="submit">Submit</button></form></div>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const input = element.querySelector('[name="action"]');
          const [reset, submit] = element.querySelectorAll('button');
          const result = [form.action.value, form[0] === input, input.form === form,
            form.submit.localName, form.reset.localName, form.elements.localName,
            form.length.localName, Object.hasOwn(form, 'action')];
          form.addEventListener('reset', event => result.push(event.target === form));
          let submitEvent;
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push(event.target === form, event.submitter === submit);
            submitEvent = event;
          });
          input.value = 'changed';
          reset.click();
          result.push(input.value);
          submit.click();
          result.push(result.length);
          element.querySelector('#required').value = 'valid';
          submit.click();
          const copy = form.cloneNode(true);
          result.push(copy.action.value, copy.action.form === copy);
          input.name = 'location';
          result.push(form.action === input);
          input.remove();
          result.push(typeof form.action, form.id.value, form.querySelector.localName,
            form.getAttribute.localName, form.dispatchEvent.localName, form.parentNode.localName,
            form.matches.localName, element.querySelector('#search') === form,
            submitEvent.composedPath().length, new FormData(form).get('direction'));
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          'explore',
          true,
          true,
          'input',
          'input',
          'input',
          'input',
          true,
          true,
          'explore',
          10,
          true,
          true,
          'explore',
          true,
          true,
          'string',
          'authored-id',
          'input',
          'input',
          'input',
          'input',
          'input',
          true,
          0,
          'rtl',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('activates the clicked button once after listeners run (#1238)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><label><button><span>Continue</span></button></label></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const button = form.querySelector('button');
          const child = button.querySelector('span');
          const result = [];
          form.addEventListener('click', event => result.push(event.target.localName));
          form.addEventListener('submit', event => {
            result.push(event.submitter === button);
            event.preventDefault();
          });
          child.click();
          form.addEventListener('click', event => event.preventDefault(), { once: true });
          child.click();
          child.addEventListener('click', event => event.stopPropagation(), { once: true });
          child.click();
          button.disabled = true;
          child.click();
          button.disabled = false;
          child.addEventListener('click', () => child.remove(), { once: true });
          child.click();
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: ['span', true, 'span', true, 'span', 'span', true],
      });
    } finally {
      await session.close();
    }
  });

  it('sanitizes live input values on a type change and keeps their defaults (#1239)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<form><input value="authored"><input value="pristine"></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const [edited, clean] = form.querySelectorAll('input');
          edited.value = 'edited';
          const result = [];
          for (const input of [edited, clean]) {
            input.type = 'number';
            const number = input.value;
            input.removeAttribute('type');
            result.push([number, input.value, input.defaultValue]);
          }
          clean.defaultValue = 'new default';
          result.push([edited.value, clean.value]);
          form.reset();
          result.push([edited.value, clean.value]);
          edited.value = '12';
          edited.type = 'number';
          edited.type = 'text';
          result.push(edited.value);
          const detached = document.createElement('input');
          detached.defaultValue = 'not numeric';
          detached.setAttribute('type', 'range');
          detached.max = '200';
          detached.type = 'text';
          result.push([detached.value, detached.defaultValue]);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['', '', 'authored'],
          ['', '', 'pristine'],
          ['', 'new default'],
          ['authored', 'new default'],
          '12',
          ['50', 'not numeric'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('uses explicit form owners for fieldsets, outputs and objects (#1241)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="first">
          <fieldset form="second" name="group"></fieldset>
          <output form="second" name="score">0</output>
          <object form="second" name="asset"></object>
        </form><form id="second"></form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const [first, second] = element.querySelectorAll('form');
          const controls = [...first.querySelectorAll('[form]')];
          const read = () => controls.map(control => control.form?.id ?? null);
          const result = [read(), Array.from(second.elements, control => control.name)];
          second.id = 'renamed';
          result.push(read());
          for (const control of controls) control.removeAttribute('form');
          result.push(read());
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['second', 'second', 'second'],
          ['group', 'score', 'asset'],
          [null, null, null],
          ['first', 'first', 'first'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('observes native popovers only when displayed and updates their selectors (#1243)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: `<button type="button" popovertarget="hint"><span>Hint</span></button>
          <div id="hint" popover>Hidden answer</div>
          <div id="shown" popover style="display: block">Author override</div>
          <span id="indicator">Popover opened</span>
          <style>
          #indicator { display: none }
          #hint:popover-open ~ #indicator { display: inline }
          </style>
          {button "Toggle hint"}{do}document.querySelector('button[popovertarget] span').click();{/do}{/button}`,
      }),
    });
    try {
      const initial = await session.observe();
      expect(initial.text).toContain('Author override');
      expect(initial.text).not.toContain('Hidden answer');
      expect(initial.text).not.toContain('Popover opened');
      const toggle = initial.actions.find(
        ({ label }) => label === 'Toggle hint',
      )!;
      const opened = await session.step(toggle.id);
      expect(opened.text).toContain('Hidden answer');
      expect(opened.text).toContain('Popover opened');
      const closed = await session.step(toggle.id);
      expect(closed.text).not.toContain('Hidden answer');
      expect(closed.text).not.toContain('Popover opened');
    } finally {
      await session.close();
    }
  });

  it('keeps nested and manual popovers visible until their own close conditions', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<button type="button" popovertarget="first">First</button>
          <button type="button" popovertarget="second">Second</button>
          <button type="button" popovertarget="manual">Manual</button>
          <div id="first" popover>First hint
            <button type="button" popovertarget="nested">Nested</button>
          </div>
          <div id="nested" popover>Nested hint</div>
          <div id="second" popover>Second hint</div>
          <div id="manual" popover="manual">Manual hint</div>
          <dialog open popover>Open dialog</dialog>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const click = id => element.querySelector('[popovertarget="' + id + '"]').click();
          const read = () => [...element.querySelectorAll(':popover-open')].map(popover => popover.id);
          click('manual');
          click('first');
          click('nested');
          const result = [read()];
          element.querySelector('#first').setAttribute('popover', 'AUTO');
          result.push(read());
          click('second');
          result.push(read());
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['first', 'nested', 'manual'],
          ['first', 'nested', 'manual'],
          ['second', 'manual'],
        ],
      });
      const { text } = await session.observe();
      expect(text).toContain('Second hint');
      expect(text).toContain('Manual hint');
      expect(text).toContain('Open dialog');
      expect(text).not.toContain('First hint');
      expect(text).not.toContain('Nested hint');
    } finally {
      await session.close();
    }
  });

  it('refreshes indeterminate checkboxes in selectors and observations (#1244)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<input type="checkbox" id="check"><span id="mixed">Mixed selection</span>
          <style>
          #mixed { display: none }
          #check:indeterminate + #mixed { display: inline }
          </style>
          {button "Mix"}{do}
            const checkbox = document.getElementById('check');
            const before = checkbox.matches(':indeterminate');
            checkbox.indeterminate = true;
            Story.set('result', [before, checkbox.matches(':indeterminate'),
              document.querySelector(':indeterminate') === checkbox]);
          {/do}{/button}
          {button "Clear"}{do}document.getElementById('check').click();{/do}{/button}`,
      }),
    });
    try {
      const initial = await session.observe();
      expect(initial.text).not.toContain('Mixed selection');
      const mix = initial.actions.find(({ label }) => label === 'Mix')!;
      const clear = initial.actions.find(({ label }) => label === 'Clear')!;
      expect((await session.step(mix.id)).text).toContain('Mixed selection');
      expect(await session.get(['result'])).toEqual({
        result: [false, true, true],
      });
      expect((await session.step(clear.id)).text).not.toContain(
        'Mixed selection',
      );
    } finally {
      await session.close();
    }
  });

  it('uses browser option text, selectedness and construction (#1227, #1228, #1233)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = {}',
        Start: `<form>
          <select name="city"><option>  New
          York    City  </option></select>
          <select name="required" required><option>    </option></select>
          <select name="listbox" size="3"><option>X</option><option>Y</option></select>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const [city, required, listbox] = form.querySelectorAll('select');
          const implicit = city.options[0];
          const authored = [
            implicit.text, implicit.label, city.value, new FormData(form).get('city'),
            required.value, required.validity.valueMissing, form.checkValidity(),
          ];
          listbox.options[1].selected = true;
          const before = listbox.selectedIndex;
          listbox.options[1].selected = false;
          const selection = [before, listbox.selectedIndex, listbox.value, listbox.options[1].selected];
          const forest = new Option(' Forest  Trail ', '  forest  ', true);
          const inherited = new Option('Old  Mill', undefined, false, true);
          const changed = new Option('Changed', undefined, true);
          changed.defaultSelected = false;
          changed.defaultSelected = true;
          const pristine = changed.selected;
          const flags = [
            forest instanceof Option, forest instanceof HTMLOptionElement, window.Option === Option,
            forest.textContent, forest.text, forest.label, forest.value, forest.defaultSelected, forest.selected,
            inherited.hasAttribute('value'), inherited.defaultSelected, inherited.selected,
          ];
          city.add(forest);
          city.add(inherited);
          const constructed = [city.value, city.selectedIndex];
          forest.selected = true;
          constructed.push(city.value, new FormData(form).get('city'));
          city.multiple = true;
          city.add(new Option('New York City'));
          city.value = 'New York City';
          const duplicates = [city.selectedIndex, new FormData(form).getAll('city')];
          Story.set('result', { authored, selection, flags, constructed, pristine, duplicates });
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: {
          authored: [
            'New York City',
            'New York City',
            'New York City',
            'New York City',
            '',
            true,
            false,
          ],
          selection: [1, -1, '', false],
          flags: [
            true,
            true,
            true,
            ' Forest  Trail ',
            'Forest Trail',
            'Forest Trail',
            '  forest  ',
            true,
            false,
            false,
            false,
            true,
          ],
          constructed: ['Old Mill', 2, '  forest  ', '  forest  '],
          pristine: true,
          duplicates: [0, ['New York City']],
        },
      });
    } finally {
      await session.close();
    }
  });

  it('uses named images and effective disabledness for packaged forms (#1229, #1232)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = {}',
        Start: `<form>
          <style>input:disabled { --state: disabled } input:enabled { --state: enabled }</style>
          <img name="picture" alt="">
          <fieldset disabled>
            <legend><input name="legend" type="checkbox" checked></legend>
            <input name="outside" type="checkbox" checked>
            <fieldset><input name="nested" type="checkbox" checked></fieldset>
          </fieldset>
          <select name="choice"><optgroup disabled><option>Unavailable</option></optgroup><option>Available</option></select>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const image = form.querySelector('img');
          const named = [
            form.picture === image, form.elements.namedItem('picture'), new FormData(form).has('picture'),
          ];
          const duplicate = image.cloneNode();
          form.append(duplicate);
          const images = form.picture;
          named.push(images instanceof RadioNodeList, images.length);
          duplicate.remove();
          named.push(images.length);
          image.setAttribute('name', 'preview');
          named.push(form.picture === image, form.preview === image);
          const inputs = [...form.querySelectorAll('input')];
          const initial = inputs.map(input => [
            input.matches(':enabled'), input.matches(':disabled'),
            getComputedStyle(input).getPropertyValue('--state').trim(),
          ]);
          const options = [...form.querySelectorAll('option')];
          const disabled = [options[0].matches(':disabled'), options[1].matches(':enabled')];
          const unrelated = [image.matches(':enabled'), image.matches(':disabled')];
          const enabled = [...form.querySelectorAll('input:enabled')].map(input => input.name);
          form.querySelector('fieldset').disabled = false;
          const updated = [...form.querySelectorAll('input:enabled')].map(input => input.name);
          Story.set('result', { named, initial, disabled, unrelated, enabled, updated });
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: {
          named: [true, null, false, true, 2, 1, true, true],
          initial: [
            [true, false, 'enabled'],
            [false, true, 'disabled'],
            [false, true, 'disabled'],
          ],
          disabled: [true, true],
          unrelated: [false, false],
          enabled: ['legend'],
          updated: ['legend', 'outside', 'nested'],
        },
      });
    } finally {
      await session.close();
    }
  });

  it('converts clock values and clears edited text through file mode (#1230, #1231, #1234)', async ({
    onTestFinished,
  }) => {
    vi.stubEnv('TZ', 'America/New_York');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<input type="time"><input type="datetime-local"><input value="A">',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const [time, local, text] = element.querySelectorAll('input');
          const clocks = [-1, -1.25, -0.75, 1.25, 86400000, NaN].map(value => {
            time.valueAsNumber = value;
            return time.value;
          });
          local.value = '2026-03-08T02:30';
          text.value = 'B';
          text.type = 'file';
          const fileValue = text.value;
          text.type = 'text';
          Story.set('result', [clocks, local.valueAsNumber, fileValue, text.value]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [
            '23:59:59.999',
            '23:59:59.998',
            '23:59:59.999',
            '00:00:00.001',
            '00:00',
            '',
          ],
          Date.UTC(2026, 2, 8, 2, 30),
          '',
          'A',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps edited values when inputs switch to attribute-backed types (#1216)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><input name="choice" value="first"><input name="empty" value="default"></form>',
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const choice = form.elements.namedItem('choice');
          const empty = form.elements.namedItem('empty');
          choice.value = 'second';
          choice.type = 'hidden';
          empty.value = '';
          empty.setAttribute('type', 'hidden');
          const result = [choice.value, choice.defaultValue, [...new FormData(form)]];
          choice.value = 'third';
          choice.removeAttribute('type');
          result.push(choice.value);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'second',
          'second',
          [
            ['choice', 'second'],
            ['empty', 'default'],
          ],
          'third',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('normalizes textarea values and wraps only hard-wrapped form entries (#1218, #1222)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <textarea name="soft" cols="3"></textarea>
          <textarea name="hard" cols="3" wrap="HARD">abcdefghij</textarea>
        </form>`,
        StoryInit: String.raw`{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const soft = form.elements.namedItem('soft');
          const hard = form.elements.namedItem('hard');
          soft.value = 'a\rb\r\ncdefghij';
          const data = new FormData(form);
          const result = [soft.value, soft.textLength, data.get('soft'), hard.value, data.get('hard')];
          form.addEventListener('formdata', event => result.push(event.formData.get('hard')));
          hard.value = 'ab cd ef\r\n123456';
          new FormData(form);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'a\nb\ncdefghij',
          12,
          'a\nb\ncdefghij',
          'abcdefghij',
          'abcd\nefgh\nij',
          'ab \ncd \nef\n1234\n56',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps form selectors and computed styles live as field state changes (#1219, #1221)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="state"><fieldset>
          <input required placeholder="Hint"><p class="ready">Ready</p>
          <textarea placeholder=""></textarea><p class="notes">Notes entered</p>
        </fieldset></form>
        <input form="state" required disabled>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const fieldset = form.querySelector('fieldset');
          const input = form.querySelector('input');
          const textarea = form.querySelector('textarea');
          const ready = form.querySelector('.ready');
          const notes = form.querySelector('.notes');
          const read = () => [
            form.matches(':valid'), fieldset.matches(':invalid'),
            form.querySelectorAll(':is(input, textarea):placeholder-shown').length,
            form.querySelector('input:invalid') === input,
            getComputedStyle(ready).display, getComputedStyle(notes).display,
          ];
          const result = [read()];
          input.value = 'ok';
          textarea.value = 'text';
          result.push(read());
          input.setCustomValidity('Try again');
          result.push(read());
          input.setCustomValidity('');
          element.querySelector('[form=state]').disabled = false;
          result.push(read());
          form.reset();
          result.push(read());
          textarea.removeAttribute('placeholder');
          result.push(read());
          Story.set('result', result);
        });{/do}`,
      }).replace(
        '<body>',
        `<head><style>
        input:invalid + .ready, textarea:placeholder-shown + .notes { display: none; }
      </style></head><body>`,
      ),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, true, 2, true, 'none', 'none'],
          [true, false, 0, false, 'block', 'block'],
          [false, true, 0, true, 'none', 'block'],
          [false, false, 0, false, 'block', 'block'],
          [false, true, 2, true, 'none', 'none'],
          [false, true, 1, true, 'none', 'block'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('classifies command buttons consistently for activation and requestSubmit (#1220)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <button commandfor="help" command="toggle-popover">Help</button>
          <button command="">Command</button>
          <button commandfor="help" type="invalid">Auto</button>
          <button commandfor="help" type="SUBMIT">Send</button>
          <div id="help" popover>Help text</div>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const submitted = [];
          form.addEventListener('submit', event => {
            submitted.push(event.submitter.textContent);
            event.preventDefault();
          });
          const result = Array.from(form.querySelectorAll('button'), button => {
            button.click();
            let error;
            try { form.requestSubmit(button); } catch (caught) { error = caught.name; }
            let formDataError;
            try { new FormData(form, button); } catch (caught) { formDataError = caught.name; }
            return [button.type, error ?? null, formDataError ?? null];
          });
          Story.set('result', [result, submitted]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [
            ['button', 'TypeError', 'TypeError'],
            ['button', 'TypeError', 'TypeError'],
            ['button', 'TypeError', 'TypeError'],
            ['submit', null, null],
          ],
          ['Send', 'Send'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('uses authored form controls in multipart request bodies (#1098)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('#sheet');
          const data = new FormData(form, form.querySelector('button'));
          const request = new Request('/submit', { method: 'POST', body: data });
          const file = data.get('upload');
          request.formData().then(decoded => Story.set('result', [
            decoded.getAll('name'), decoded.get('action'), file instanceof File,
            file.size, request.headers.get('content-type').startsWith('multipart/form-data;'),
          ]));
        });{/do}`,
        Start: `<form id="sheet">
          <input name="name" value="Ada"><input name="name" value="Grace">
          <input name="name" value="ignored" disabled><input name="upload" type="file">
          <button name="action" value="send">Send</button>
        </form>`,
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['result'])).toEqual({
          result: [['Ada', 'Grace'], 'send', true, 0, true],
        });
      });
    } finally {
      await session.close();
    }
  });

  it('accepts authored files from DataTransfer in multipart requests (#1132)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', async (name, element) => {
          const form = element.querySelector('form');
          const transfer = new DataTransfer();
          const file = new File([new Blob([new Uint8Array([0, 128, 255])])], 'photo.bin', {
            type: 'application/x-photo',
          });
          const item = transfer.items.add(file);
          form.querySelector('input').files = transfer.files;
          const data = new FormData(form);
          const request = new Request('/submit', { method: 'POST', body: data });
          const decoded = (await request.formData()).get('upload');
          Story.set('result', [
            item.getAsFile() === file, data.get('upload') instanceof File,
            decoded.name, decoded.type, [...new Uint8Array(await decoded.arrayBuffer())],
          ]);
        });{/do}`,
        Start: '<form><input name="upload" type="file"></form>',
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['result'])).toEqual({
          result: [
            true,
            true,
            'photo.bin',
            'application/x-photo',
            [0, 128, 255],
          ],
        });
      });
    } finally {
      await session.close();
    }
  });

  it('uses the DOM CloseEvent constructor and delivers its fields (#1101)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `{do}
          const target = new EventTarget();
          target.addEventListener('close', event => Story.set('result', [
            event instanceof Event, event.code, event.reason, event.wasClean,
          ]));
          target.dispatchEvent(new CloseEvent('close', { code: 1000, reason: 'done', wasClean: true }));
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [true, 1000, 'done', true],
      });
    } finally {
      await session.close();
    }
  });

  it('serializes successful controls in document order (#1107)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const submitter = form.querySelector('button');
          const connected = [...new FormData(form, submitter)];
          form.remove();
          const detached = [...new FormData(form, submitter)];
          Story.set('result', [connected, detached]);
        });{/do}`,
        Start: `<input form="123" name="sizes" value="external">
        <form id="123">
          <select name="sizes" multiple>
            <option selected>Small</option>
            <option selected disabled>Disabled option</option>
            <optgroup disabled><option selected>Disabled group</option></optgroup>
            <option selected>Large</option>
          </select>
          <select name="skip" disabled><option selected>Disabled select</option></select>
          <fieldset disabled>
            <legend><input name="included" value="First legend"></legend>
            <legend><input name="skip" value="Second legend"></legend>
            <input name="skip" value="Disabled fieldset">
          </fieldset>
          <textarea name="skip" disabled>Disabled textarea</textarea>
          <button form="123" name="action">Send</button>
        </form>`,
      }),
    });
    try {
      const formEntries = [
        ['sizes', 'Small'],
        ['sizes', 'Large'],
        ['included', 'First legend'],
        ['action', ''],
      ];
      expect(await session.get(['result'])).toEqual({
        result: [[['sizes', 'external'], ...formEntries], formEntries],
      });
    } finally {
      await session.close();
    }
  });

  it('copies synchronous formdata mutations into an independent result (#1108, #1122)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          let eventData;
          let observed;
          form.addEventListener('formdata', event => {
            eventData = event.formData;
            eventData.set('chapter', 'intro');
          });
          element.addEventListener('formdata', event => {
            observed = [event instanceof FormDataEvent, event.target === form, event.cancelable];
            event.formData.append('scene', 'opening');
          });
          const data = new FormData(form);
          eventData.append('event-only', 'yes');
          data.append('caller-only', 'yes');
          const request = new Request('/submit', { method: 'POST', body: data });
          request.formData().then(decoded => Story.set('result', [
            observed, eventData === data, [...decoded],
            eventData.has('event-only'), eventData.has('caller-only'),
          ]));
        });{/do}`,
        Start: '<form><input name="chapter" value="placeholder"></form>',
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['result'])).toEqual({
          result: [
            [true, true, false],
            false,
            [
              ['chapter', 'intro'],
              ['scene', 'opening'],
              ['caller-only', 'yes'],
            ],
            true,
            false,
          ],
        });
      });
    } finally {
      await session.close();
    }
  });

  it.each([
    {
      name: 'numeric steps and bases (#1179)',
      cases: [
        ['number', { min: '0.1', step: '0.2' }, '0.3', []],
        ['number', { step: '0.1' }, '0.3', []],
        ['number', { min: '', step: '0.1' }, '-0.3', []],
        ['number', { value: '0.1', step: '0.2' }, '0.4', ['stepMismatch']],
        ['number', { value: '0.1', step: '0.2' }, '0.5', []],
        ['number', { step: '0' }, '0.3', ['stepMismatch']],
        ['number', { step: '0' }, '', []],
        ['number', { step: 'any' }, '0.3', []],
        ['number', { min: '-2e-1', step: '1e-1' }, '-1e-1', []],
        ['number', {}, '1.', []],
        ['number', { required: '' }, '+1', ['valueMissing']],
        ['range', { min: '0.1', step: '0.2' }, '0.3', []],
      ],
    },
    {
      name: 'HTML patterns (#1180)',
      cases: [
        ['text', { pattern: '[[A-Z]&&[^AEIOU]]+' }, 'BCD', []],
        ['text', { pattern: '[[A-Z]&&[^AEIOU]]+' }, 'BAC', ['patternMismatch']],
        ['text', { pattern: 'a|ab' }, 'ab', []],
        ['text', { pattern: 'a|ab' }, 'abc', ['patternMismatch']],
        ['text', { pattern: '[' }, 'BCD', []],
        ['text', { pattern: '' }, 'BCD', ['patternMismatch']],
        ['text', { pattern: '' }, '', []],
        ['number', { pattern: '[a-z]+' }, '123', []],
        [
          'email',
          { multiple: '', pattern: '.+@example[.]com' },
          'a@example.com, b@example.com',
          [],
        ],
        [
          'email',
          { multiple: '', pattern: '.+@example[.]com' },
          'a@example.com, b@example.net',
          ['patternMismatch'],
        ],
      ],
    },
    {
      name: 'single email addresses (#1202)',
      cases: [
        ['email', { required: '' }, 'a..b@example.com', []],
        ['email', { required: '' }, 'a@a-.co', ['typeMismatch']],
        [
          'email',
          { required: '' },
          'a@example.com,b@example.com',
          ['typeMismatch'],
        ],
      ],
    },
    {
      name: 'internationalized email domains (#1217)',
      cases: [
        [
          'email',
          { required: '' },
          'a@éxample.org',
          [],
          'a@xn--xample-9ua.org',
        ],
        ['email', { value: 'a@éxample.org' }, null, [], 'a@xn--xample-9ua.org'],
        [
          'email',
          { multiple: '' },
          ' a@éxample.org, b@EXAMPLE.org ',
          [],
          'a@xn--xample-9ua.org,b@EXAMPLE.org',
        ],
        [
          'email',
          {},
          'a@éxample.org/path',
          ['typeMismatch'],
          'a@éxample.org/path',
        ],
        ['email', {}, 'é@éxample.org', ['typeMismatch'], 'é@éxample.org'],
      ],
    },
    {
      name: 'date bounds (#1181)',
      cases: [
        ['date', { max: '2026-12-31' }, '2027-01-01', ['rangeOverflow']],
        ['date', { min: '2026-01-02' }, '2026-01-01', ['rangeUnderflow']],
        ['date', { min: '2026-01-02', max: '2026-12-31' }, '2026-12-31', []],
        ['date', { min: '2026-01-02', max: '2026-12-31' }, '2026-01-02', []],
        ['date', { min: '2026-02-29', max: 'invalid' }, '2026-01-01', []],
        ['date', { max: '10000-01-01' }, '2027-01-01', []],
        ['date', { max: '10000-01-01' }, '10000-01-02', ['rangeOverflow']],
        ['date', { min: '0096-03-01' }, '0096-02-29', ['rangeUnderflow']],
        ['date', { min: '2026-01-02' }, '', []],
      ],
    },
    {
      name: 'temporal bounds and steps (#1185)',
      cases: [
        [
          'date',
          { min: '2026-12-01', step: '7', value: '2026-12-02' },
          null,
          ['stepMismatch'],
        ],
        ['date', { value: '2024-02-28', step: '2' }, '2024-03-01', []],
        [
          'datetime-local',
          { min: '2026-12-01 08:00' },
          '2026-12-01T07:00',
          ['rangeUnderflow'],
        ],
        [
          'datetime-local',
          { min: '2026-12-01T23:59:45', step: '30' },
          '2026-12-02T00:00:15',
          [],
        ],
        ['datetime-local', {}, '2026-12-02T00:00:15', ['stepMismatch']],
        ['month', { min: '2026-12' }, '2026-11', ['rangeUnderflow']],
        ['month', { value: '1969-12', step: '2' }, '1970-01', ['stepMismatch']],
        ['time', { min: '08:00' }, '07:00', ['rangeUnderflow']],
        ['time', { min: '23:00', max: '02:00' }, '01:00', []],
        [
          'time',
          { min: '23:00', max: '02:00' },
          '22:00',
          ['rangeUnderflow', 'rangeOverflow'],
        ],
        ['time', {}, '08:00:00.123', ['stepMismatch']],
        ['time', { step: '0.001' }, '08:00:00.123', []],
        ['time', { step: 'any' }, '08:00:00.123', []],
        ['week', { step: '2' }, '1970-W02', ['stepMismatch']],
        ['week', { min: '2020-W53', step: '2' }, '2021-W02', []],
        ['week', { max: '2020-W53' }, '2021-W01', ['rangeOverflow']],
        ['week', { required: '' }, '2021-W53', ['valueMissing']],
      ],
    },
    {
      name: 'range sanitization (#1186)',
      cases: [
        ['range', { min: '0', max: '10', step: '2' }, '3', [], '4'],
        [
          'range',
          { min: '0', max: '10', step: '3', value: '11' },
          null,
          [],
          '9',
        ],
        ['range', { min: '-0.5', max: '0.5', step: '0.2' }, '-0.2', [], '-0.1'],
        ['range', { max: '0' }, '3', [], '0'],
        ['range', { max: '10', step: '2' }, 'invalid', [], '6'],
        ['range', { max: '10', step: 'any' }, '3.25', [], '3.25'],
        ['range', {}, '1.e1', [], '10'],
      ],
    },
    {
      name: 'absolute URLs (#1188)',
      cases: [
        ['url', { value: 'mailto:person@example.org' }, null, []],
        ['url', { value: ' \t ' }, null, [], ''],
        [
          'url',
          { value: ' \nmailto:person@example.org ' },
          null,
          [],
          'mailto:person@example.org',
        ],
        ['url', {}, 'urn:isbn:9780141036144', []],
        [
          'url',
          {},
          '\xa0https://example.org',
          ['typeMismatch'],
          '\xa0https://example.org',
        ],
        ['url', {}, '/contact', ['typeMismatch']],
        ['url', {}, 'https://', ['typeMismatch']],
        ['url', {}, '', []],
      ],
    },
  ])('applies $name to validity and submission', async ({ cases }) => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<div id="forms"></div>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const result = ${JSON.stringify(cases)}.map(([type, attributes, value]) => {
            const form = document.createElement('form');
            const input = document.createElement('input');
            input.type = type;
            for (const [name, attribute] of Object.entries(attributes))
              input.setAttribute(name, attribute);
            if (value !== null) input.value = value;
            input.name = "field";
            form.append(input);
            element.querySelector('#forms').append(form);
            let submitted = false;
            form.addEventListener('submit', event => {
              submitted = true;
              event.preventDefault();
            });
            const flags = ['badInput', 'stepMismatch', 'typeMismatch', 'patternMismatch', 'rangeUnderflow', 'rangeOverflow', 'valueMissing']
              .filter(flag => input.validity[flag]);
            const controlValid = input.checkValidity();
            const formValid = form.checkValidity();
            form.requestSubmit();
            const data = new FormData(form);
            form.remove();
            return [flags, input.validity.valid, controlValid, formValid, submitted, input.value, data.get("field")];
          });
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      const { result } = await session.get(['result']);
      expect(result).toEqual(
        cases.map(([, , , flags, value]) => {
          const valid = (flags as string[]).length === 0;
          const content = value ?? expect.any(String);
          return [flags, valid, valid, valid, valid, content, content];
        }),
      );
    } finally {
      await session.close();
    }
  });

  it('sanitizes authored multiple addresses on load and reset (#1195)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><input name="to" type="email" required multiple value="ada@example.com, grace@example.org"></form>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const input = form.querySelector('input');
          const snapshot = () => [input.value, input.defaultValue, form.checkValidity(), new FormData(form).get('to')];
          const initial = snapshot();
          input.value = 'ada@example.com,\\u00a0grace@example.org';
          const invalid = snapshot();
          form.reset();
          Story.set('result', [initial, invalid, snapshot()]);
        });{/do}`,
      }),
    });
    try {
      const authored = 'ada@example.com, grace@example.org';
      const sanitized = 'ada@example.com,grace@example.org';
      const invalid = 'ada@example.com,\u00a0grace@example.org';
      expect(await session.get(['result'])).toEqual({
        result: [
          [sanitized, authored, true, sanitized],
          [invalid, authored, false, invalid],
          [sanitized, authored, true, sanitized],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('reflects scripted select sizes in form validation and reset (#1196)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><select required><option value="">None</option><option value="yes">Yes</option></select></form>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const select = form.querySelector('select');
          const initial = [select.size, select.getAttribute('size'), form.checkValidity()];
          select.size = 3.5;
          select.selectedIndex = 0;
          const listbox = [select.size, select.getAttribute('size'), form.checkValidity()];
          form.reset();
          const resetIndex = select.selectedIndex;
          select.setAttribute('size', '1');
          const dropdown = [select.size, select.selectedIndex, form.checkValidity()];
          select.size = 3;
          form.reset();
          select.size = -1;
          Story.set('result', [initial, listbox, resetIndex, dropdown, select.size, select.getAttribute('size'), select.selectedIndex]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [0, null, false],
          [3, '3', true],
          -1,
          [1, 0, false],
          0,
          '0',
          0,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('updates selectedness after removing multiple (#1203)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <select multiple required name="choice">
            <optgroup label="Disabled" disabled><option value="no">No</option></optgroup>
            <option value="yes">Yes</option>
          </select>
          <select multiple required name="choice" size="3">
            <option value="one" selected>One</option><option value="two">Two</option>
            <option value="three" selected>Three</option>
          </select>
          <select multiple required name="choice" size="2"><option>Empty listbox</option></select>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const [dropdown, selected, listbox] = form.querySelectorAll('select');
          const live = selected.selectedOptions;
          const snapshot = select => [select.selectedIndex, Array.from(select.selectedOptions, o => o.value), select.validity.valueMissing];
          const initial = [snapshot(dropdown), Array.from(live, o => o.value)];
          dropdown.multiple = false;
          selected.removeAttribute('multiple');
          listbox.multiple = false;
          Story.set('result', [initial, snapshot(dropdown), snapshot(selected), live.length, snapshot(listbox), new FormData(form).getAll('choice')]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [
            [-1, [], true],
            ['one', 'three'],
          ],
          [1, ['yes'], false],
          [2, ['three'], false],
          1,
          [-1, [], true],
          ['yes', 'three'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('validates calendar bounds and reads calendar and padded color values (#1274, #1275, #1277)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <input required type="date" value="275760-09-14">
          <input required type="datetime-local" value="275760-09-13T00:01">
          <input type="date" value="00001-01-01">
          <input type="month" value="00001-01">
          <input name="color" type="color" value=" #abc ">
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (_, element) => {
          const form = element.querySelector('form');
          const [largeDate, largeTime, date, month, color] = form.querySelectorAll('input');
          const invalid = [largeDate, largeTime].map(input => [
            input.value, input.validity.valueMissing, Number.isNaN(input.valueAsNumber),
          ]);
          largeDate.value = '275760-09-13';
          largeTime.value = '275760-09-13T00:00';
          const valid = [largeDate, largeTime].map(input => [
            input.value, input.validity.valueMissing, input.valueAsNumber,
          ]);
          const authored = [color.value, new FormData(form).get('color')];
          color.value = '\\t#1A2B3C\\n';
          Story.set('result', [invalid, valid, date.valueAsNumber, date.valueAsDate.toISOString(),
            month.valueAsNumber, month.valueAsDate.toISOString(), authored, new FormData(form).get('color')]);
        });{/do}`,
      }),
    });
    try {
      expect((await session.observe()).errors).toEqual([]);
      expect(await session.get(['result'])).toEqual({
        result: [
          [
            ['', true, true],
            ['', true, true],
          ],
          [
            ['275760-09-13', false, 8640000000000000],
            ['275760-09-13T00:00', false, 8640000000000000],
          ],
          -62135596800000,
          '0001-01-01T00:00:00.000Z',
          -23628,
          '0001-01-01T00:00:00.000Z',
          ['#aabbcc', '#aabbcc'],
          '#1a2b3c',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('serializes packaged input conversions in forms (#1206–#1210)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <input name="week" type="week" value="2026-W09">
          <input name="month" type="month" required>
          <input name="time" type="time" step="any">
          <input name="number" type="number" value="42">
          <input name="paint" type="color" value="red">
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const [week, month, time, number, paint] = form.querySelectorAll('input');
          const weeks = [week.value, '2021-W01', '2020-W53', '1970-W01', '0099-W01'].map(value => {
            week.value = value;
            return [week.valueAsNumber, week.valueAsDate.toISOString()];
          });
          month.valueAsNumber = -23628;
          const firstMonth = [month.value, month.valueAsNumber];
          month.valueAsNumber = -1;
          time.valueAsDate = new Date('1970-01-01T04:15:30.125Z');
          const numeric = [month.valueAsNumber, time.valueAsNumber];
          const infinite = [Infinity, -Infinity].map(value => {
            try { number.valueAsNumber = value; }
            catch (error) { return [error.name, number.value]; }
          });
          number.valueAsNumber = NaN;
          const authored = [paint.value, new FormData(form).get('paint')];
          paint.value = 'rebeccapurple';
          const submitted = Object.fromEntries(new FormData(form));
          const valid = form.checkValidity();
          paint.value = 'invalid';
          const invalidColor = paint.value;
          paint.value = 'rgb(1 2 3 / 50%)';
          const rgb = paint.value;
          paint.value = ' red ';
          const paddedColor = paint.value;
          time.valueAsDate = undefined;
          const clearedTime = time.value;
          const invalidTemporal = ['275760-W38', '275760-10'].map((value, index) => {
            const input = [week, month][index];
            input.value = value;
            return [input.value, Number.isNaN(input.valueAsNumber), input.valueAsDate];
          });
          form.reset();
          Story.set('result', [weeks, firstMonth, numeric, infinite, authored, submitted, valid, invalidColor, rgb, paddedColor, clearedTime, invalidTemporal, paint.value]);
        });{/do}`,
      }),
    });
    try {
      const mondays = [
        '2026-02-23',
        '2021-01-04',
        '2020-12-28',
        '1969-12-29',
        '0098-12-29',
      ];
      expect(await session.get(['result'])).toEqual({
        result: [
          mondays.map((day) => [Date.parse(day), `${day}T00:00:00.000Z`]),
          ['0001-01', -23628],
          [-1, 15330125],
          [
            ['TypeError', '42'],
            ['TypeError', '42'],
          ],
          ['#ff0000', '#ff0000'],
          {
            week: '0099-W01',
            month: '1969-12',
            time: '04:15:30.125',
            number: '',
            paint: '#663399',
          },
          true,
          '#000000',
          '#010203',
          '#000000',
          '',
          [
            ['', true, null],
            ['', true, null],
          ],
          '#ff0000',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('preserves CSS whitespace in packaged observations (#1205)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: `<style>
            .poem { white-space-collapse: preserve-breaks }
            .prose { white-space-collapse: preserve }
            .prose { white-space: normal }
          </style>
          <p style="white-space-collapse: preserve">one    <b>two\nthree</b>   four</p>
          <p class="poem">one    <b>two\nthree</b>   four</p>
          <p style="white-space: normal; white-space-collapse: preserve">five    <b>six\nseven</b>   eight</p>
          <p style="white-space-collapse: preserve; white-space: normal">nine    <b>ten\neleven</b></p>
          <p style="white-space: pre !important; white-space-collapse: collapse">twelve    <b>thirteen\nfourteen</b></p>
          <p class="prose">fifteen    <b>sixteen\nseventeen</b></p>`,
      }),
    });
    try {
      expect((await session.observe()).text).toBe(
        'one    two\nthree   four\none two\nthree four\n' +
          'five    six\nseven   eight\nnine ten eleven\n' +
          'twelve    thirteen\nfourteen\nfifteen sixteen seventeen',
      );
    } finally {
      await session.close();
    }
  });

  it('steps numeric and temporal controls via the packaged input methods (#1197)', async () => {
    const cases = [
      [
        'range',
        { min: '0', max: '10', step: '2', value: '4' },
        null,
        'stepUp',
        null,
        '6',
      ],
      [
        'range',
        { min: '0', max: '10', step: '3', value: '6' },
        null,
        'stepUp',
        4,
        '9',
      ],
      [
        'number',
        { min: '0.1', step: '0.2', value: '0.3' },
        null,
        'stepDown',
        null,
        '0.1',
      ],
      ['number', { min: '0', step: '2' }, '3', 'stepDown', -2, '6'],
      ['number', { min: '3', step: '2' }, null, 'stepUp', 2, '3'],
      ['number', { max: '10', step: '2' }, '14', 'stepUp', 1, '14'],
      ['number', { min: '0', step: '2' }, '-4', 'stepDown', 1, '-4'],
      ['number', { max: '9', step: '2' }, '11', 'stepUp', 1, '8'],
      ['number', { max: '9', step: '2' }, '11', 'stepUp', 2, '11'],
      ['number', { max: '9', step: '2' }, '11', 'stepUp', 0, '8'],
      ['number', { min: '0', step: '2' }, '1.99999999', 'stepUp', 1, '4'],
      [
        'number',
        { step: 'any', value: '1' },
        null,
        'stepUp',
        null,
        '1',
        'InvalidStateError',
      ],
      [
        'text',
        { value: '1' },
        null,
        'stepDown',
        null,
        '1',
        'InvalidStateError',
      ],
      ['date', { value: '2026-12-30' }, null, 'stepUp', null, '2026-12-31'],
      ['date', { value: '2024-03-01' }, null, 'stepDown', null, '2024-02-29'],
      ['date', { value: '275760-09-12' }, null, 'stepUp', 2, '275760-09-13'],
      ['month', { value: '2026-12' }, null, 'stepUp', null, '2027-01'],
      ['week', { value: '2020-W53' }, null, 'stepUp', null, '2021-W01'],
      ['week', {}, null, 'stepDown', null, '1970-W01'],
      [
        'time',
        { step: '0.5', value: '00:00:00.500' },
        null,
        'stepUp',
        null,
        '00:00:01.000',
      ],
      [
        'datetime-local',
        { step: '30', value: '2026-12-31T23:59:45' },
        null,
        'stepUp',
        null,
        '2027-01-01T00:00:15',
      ],
    ] as const;
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: '<form></form>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const result = ${JSON.stringify(cases)}.map(([type, attributes, value, method, count]) => {
            const input = document.createElement('input');
            input.type = type;
            input.name = 'field';
            for (const [name, value] of Object.entries(attributes)) input.setAttribute(name, value);
            if (value !== null) input.value = value;
            form.replaceChildren(input);
            let error = null;
            try { input[method](count ?? undefined); } catch (e) { error = e.name; }
            const submitted = new FormData(form).get('field');
            form.reset();
            return [submitted, input.value, error];
          });
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: cases.map(([, attributes, , , , stepped, error]) => [
          stepped,
          'value' in attributes ? attributes.value : '',
          error ?? null,
        ]),
      });
    } finally {
      await session.close();
    }
  });

  it('keeps sanitized slider values through bound changes and resets (#1186)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<form><input type="range" min="0" max="10" step="2" value="3"></form>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const input = form.querySelector('input');
          const result = [input.value];
          input.max = '2';
          result.push(input.value);
          input.max = '10';
          result.push(input.value);
          result.push(input.cloneNode().value);
          form.reset();
          result.push(input.value);
          input.type = 'text';
          result.push(input.value);
          input.value = '5';
          input.type = 'range';
          input.type = 'text';
          result.push(input.value);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: ['4', '2', '2', '2', '4', '4', '6'],
      });
    } finally {
      await session.close();
    }
  });

  it('validates length only after a user edit of text fields (#1187)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <input minlength="5" value="a">
          <textarea maxlength="2">abcd</textarea>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const input = form.querySelector('input');
          const textarea = form.querySelector('textarea');
          const result = [];
          let submitted;
          form.addEventListener('submit', event => {
            submitted = true;
            event.preventDefault();
          });
          const record = () => {
            submitted = false;
            form.requestSubmit();
            result.push([input.validity.tooShort, textarea.validity.tooLong, submitted]);
          };
          record();
          for (const field of [input, textarea]) {
            field.value = 'abc';
            field.dispatchEvent(new InputEvent('input', { bubbles: true }));
          }
          record();
          // Happy DOM has no native text editor. Simulate its notification
          // after committing the user edit, before dispatching to listeners.
          for (const field of [input, textarea]) {
            const event = new InputEvent('input', { bubbles: true });
            Object.defineProperty(event, 'isTrusted', { value: true });
            field.dispatchEvent(event);
          }
          record();
          input.value = input.value;
          record();
          form.reset();
          record();
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, false, true],
          [false, false, true],
          [true, true, false],
          [false, true, false],
          [false, false, true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('exposes the requestSubmit submitter to FormData and respects cancellation (#1112)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const field = form.querySelector('input');
          const button = form.querySelector('button');
          const result = [];
          form.addEventListener('formdata', () => result.push('formdata'));
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push(event.submitter === null ? 'null' : event.submitter === button);
            result.push([...new FormData(form, event.submitter)]);
          });
          form.requestSubmit(); // Invalid: no submit or formdata event.
          field.value = 'Ada';
          form.requestSubmit();
          form.requestSubmit(null);
          form.requestSubmit(button);
          Story.set('result', result);
        });{/do}`,
        Start:
          '<form><input required name="name"><button name="action" value="send">Send</button></form>',
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'null',
          'formdata',
          [['name', 'Ada']],
          'null',
          'formdata',
          [['name', 'Ada']],
          true,
          'formdata',
          [
            ['name', 'Ada'],
            ['action', 'send'],
          ],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('checks explicit submitters and fieldset-disabled form controls (#1120, #1121)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const legend = form.querySelector('legend input');
          const button = element.querySelector('#external');
          const result = [];
          form.addEventListener('invalid', event => result.push(event.target.name), true);
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push(event.submitter === button ? 'external' : event.submitter);
          });
          for (const selector of ['#non-submit', '#foreign']) {
            try {
              form.requestSubmit(element.querySelector(selector));
            } catch (error) {
              result.push(error.name);
            }
          }
          form.requestSubmit();
          form.requestSubmit(button);
          legend.value = 'yes';
          form.requestSubmit();
          form.requestSubmit(button);
          Story.set('result', result);
        });{/do}`,
        Start: `<form id="owner">
          <fieldset disabled>
            <legend><input name="legend" required></legend>
            <legend><input name="second" required></legend>
            <input name="disabled" required>
            <select name="select" required><option value="">Choose</option></select>
            <textarea name="textarea" required></textarea>
          </fieldset>
          <button type="BUTTON" id="non-submit">Ordinary</button>
        </form>
        <button id="foreign">Foreign</button>
        <button id="external" form="owner">External</button>`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'TypeError',
          'NotFoundError',
          'legend',
          'legend',
          null,
          'external',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('validates required radio groups across the form owner (#1128)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const external = element.querySelector('#external');
          const result = [];
          element.addEventListener('invalid', event => {
            result.push([event.target.id, event.bubbles]);
          }, true);
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push([...new FormData(form)]);
          });
          form.requestSubmit();
          external.checked = true;
          form.requestSubmit();
          form.querySelector('#first').setCustomValidity('Choose again');
          form.requestSubmit();
          Story.set('result', result);
        });{/do}`,
        Start: `<form id="owner">
          <input id="first" type="radio" name="score" value="1">
          <input id="required" type="radio" name="score" value="2" required>
        </form>
        <input id="external" type="radio" name="score" value="3" form="owner">
        <input type="radio" name="score" value="4" checked>`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['first', false],
          ['required', false],
          ['external', false],
          [['score', '3']],
          ['first', false],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('honors disabled fieldsets and explicit owners during submit clicks (#1129, #1135)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const result = [];
          for (const form of element.querySelectorAll('form')) {
            form.addEventListener('submit', event => {
              event.preventDefault();
              result.push([form.id, event.submitter.id]);
            });
          }
          for (const control of element.querySelectorAll('button, input')) {
            control.addEventListener('click', () => result.push(control.id));
            control.click();
          }
          result.push(element.querySelector('#foreign').form.id);
          element.querySelector('#second').requestSubmit(element.querySelector('#disabled'));
          Story.set('result', result);
        });{/do}`,
        Start: `<form id="first">
          <fieldset disabled>
            <legend><button id="legend" form="second">Send</button></legend>
            <legend><input type="submit" id="later" form="second"></legend>
            <button id="disabled" form="second">Disabled</button>
            <input type="submit" id="disabled-input">
          </fieldset>
          <button id="foreign" form="second">Send to second form</button>
          <input type="submit" id="foreign-input" form="second">
        </form><form id="second"></form>`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'legend',
          ['second', 'legend'],
          'foreign',
          ['second', 'foreign'],
          'foreign-input',
          ['second', 'foreign-input'],
          'second',
          ['second', 'disabled'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('guards validation, submit and formdata against reentrant requests (#1130, #1131)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('#main');
          const other = element.querySelector('#other');
          const input = form.querySelector('input');
          const button = form.querySelector('button');
          const result = [];
          input.addEventListener('invalid', () => {
            result.push('invalid');
            form.requestSubmit();
          }, { once: true });
          other.addEventListener('submit', event => {
            event.preventDefault();
            result.push('other');
          });
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push('submit');
          });
          form.addEventListener('submit', () => {
            form.requestSubmit();
            other.requestSubmit();
            form.submit();
          }, { once: true });
          form.addEventListener('formdata', () => {
            result.push('formdata');
            form.requestSubmit();
          }, { once: true });
          form.requestSubmit();
          input.value = 'yes';
          form.requestSubmit();
          form.addEventListener('formdata', () => form.requestSubmit(), { once: true });
          new FormData(form);
          form.requestSubmit(); // The canceled request must not retain the guard.
          form.remove();
          form.requestSubmit(button);
          try {
            form.requestSubmit(input);
          } catch (error) {
            result.push(error.name);
          }
          Story.set('result', result);
        });{/do}`,
        Start: `<form id="main" target="_blank" action="about:blank">
          <input required><button>Send</button>
        </form><form id="other"></form>`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          'invalid',
          'submit',
          'other',
          'formdata',
          'submit',
          'TypeError',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('activates image submitters and includes their coordinate entries (#1124, #1136)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const image = element.querySelector('#image');
          const result = [];
          form.addEventListener('submit', event => {
            event.preventDefault();
            result.push([event.submitter === image, [...new FormData(form, event.submitter)]]);
          });
          image.addEventListener('click', event => event.preventDefault(), { once: true });
          image.click();
          image.click();
          image.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, clientX: 23, clientY: 34,
          }));
          image.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, offsetX: 7, offsetY: 9,
          }));
          form.requestSubmit(image);
          form.querySelector('#disabled').click();
          Story.set('result', result);
        });{/do}`,
        Start: `<form id="map">
          <input name="place" value="Hall">
          <fieldset disabled><input type="image" id="disabled" alt="Disabled"></fieldset>
        </form>
        <input type="image" id="image" name="map" form="map" alt="Map">`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['0', '0'],
          ['23', '34'],
          ['7', '9'],
          ['0', '0'],
        ].map(([x, y]) => [
          true,
          [
            ['place', 'Hall'],
            ['map.x', x],
            ['map.y', y],
          ],
        ]),
      });
    } finally {
      await session.close();
    }
  });

  it('sends formdata edits using the settings captured for each submission (#1113, #1118, #1145)', async ({
    onTestFinished,
  }) => {
    const received = new Map<string, unknown>();
    const server = createServer(async (request, response) => {
      const url = new URL(request.url!, 'http://localhost');
      try {
        let entries;
        if (request.method === 'GET') {
          entries = [...url.searchParams];
        } else {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(chunk);
          const body = new Response(Buffer.concat(chunks), {
            headers: { 'content-type': request.headers['content-type']! },
          });
          const type = body.headers.get('content-type')?.split(';')[0];
          entries = [
            type,
            type === 'text/plain'
              ? await body.text()
              : await Promise.all(
                  [...(await body.formData())].map(async ([key, value]) => [
                    key,
                    typeof value === 'string'
                      ? value
                      : [value.name, await value.text()],
                  ]),
                ),
          ];
        }
        received.set(url.pathname, entries);
        if (url.pathname === '/post') {
          response.writeHead(307, { location: '/redirected' }).end();
        } else {
          response.writeHead(204).end();
        }
      } catch (error) {
        received.set(url.pathname, String(error));
        response.writeHead(400).end();
      }
    });
    onTestFinished(() => server[Symbol.asyncDispose]());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const session = await openPlaySession({
      trusted: true,
      documentUrl: `http://127.0.0.1:${port}/story`,
      html: storyHtml({
        StoryVariables: '',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const get = element.querySelector('#get');
          const post = element.querySelector('#post');
          element.addEventListener('formdata', event => {
            event.formData.set('name', 'Grace');
            if (event.target === post)
              event.formData.append('upload', new File(['notes'], 'notes.txt'));
          });
          get.requestSubmit();
          post.querySelector('button').click();
          const defaultPost = element.querySelector('#default-post');
          defaultPost.addEventListener('formdata', () => {
            defaultPost.action = '/next-post';
            defaultPost.enctype = 'text/plain';
          }, { once: true });
          defaultPost.requestSubmit();
          defaultPost.requestSubmit();
          element.querySelector('#plain button').click();
          element.querySelector('#invalid-method button').click();
        });{/do}`,
        Start: `<form id="get" action="/get" method="GET" target="_blank">
          <input name="name" value="Ada">
        </form>
        <form id="post" action="/post" enctype="multipart/form-data" target="_blank">
          <input name="name" value="Ada"><input name="ignored" disabled>
          <button name="action" value="send" formmethod="POST">Send</button>
        </form>
        <form id="default-post" action="/default-post" method="POST" target="_blank">
          <input name="name" value="Ada">
        </form>
        <form id="plain" action="/plain" method="post" enctype="multipart/form-data" target="_blank">
          <input name="name" value="Ada"><button formenctype="text/plain">Send</button>
        </form>
        <form id="invalid-method" action="/invalid-method" method="POST" target="_blank">
          <input name="name" value="Ada"><button formmethod="invalid">Send</button>
        </form>`,
      }),
    });
    try {
      await vi.waitFor(() => {
        expect(received.get('/get')).toEqual([['name', 'Grace']]);
        expect(received.get('/invalid-method')).toEqual([['name', 'Grace']]);
        const multipart = [
          'multipart/form-data',
          [
            ['name', 'Grace'],
            ['action', 'send'],
            ['upload', ['notes.txt', 'notes']],
          ],
        ];
        expect(received.get('/post')).toEqual(multipart);
        expect(received.get('/redirected')).toEqual(multipart);
        expect(received.get('/default-post')).toEqual([
          'application/x-www-form-urlencoded',
          [['name', 'Grace']],
        ]);
        expect(received.get('/next-post')).toEqual([
          'text/plain',
          'name=Grace\r\n',
        ]);
        expect(received.get('/plain')).toEqual([
          'text/plain',
          'name=Grace\r\n',
        ]);
      });
    } finally {
      await session.close();
    }
  });

  it('resolves live base URLs and submits into the named iframe (#1119, #1125)', async ({
    onTestFinished,
  }) => {
    const received: [string, string, string][] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      received.push([
        request.method!,
        request.url!,
        Buffer.concat(chunks).toString(),
      ]);
      response.setHeader('content-type', 'text/html');
      response.end('<p id="destination">Destination loaded</p>');
    });
    onTestFinished(() => server[Symbol.asyncDispose]());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const documentUrl = `${origin}/story/index.html`;
    const session = await openPlaySession({
      trusted: true,
      documentUrl,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const base = document.createElement('base');
          base.href = '/base/';
          document.head.append(base);
          const iframe = element.querySelector('iframe');
          const form = element.querySelector('form');
          const button = form.querySelector('button');
          const result = [];
          iframe.addEventListener('load', () => {
            const { href, pathname } = iframe.contentWindow.location;
            const marker = iframe.contentDocument.querySelector('#destination')?.textContent;
            result.push([href, location.href, marker]);
            Story.set('result', result);
            if (pathname === '/original') form.requestSubmit();
            if (pathname === '/base/answer') {
              iframe.contentWindow.name = 'renamed';
              form.action = '/former-target';
              form.requestSubmit();
              base.href = '/changed/';
              button.formTarget = 'renamed';
              form.requestSubmit(button);
            }
            if (pathname === '/changed/override') {
              button.setAttribute('formaction', '');
              form.requestSubmit(button);
            }
          });
        });{/do}`,
        Start: `<iframe name="sink" src="/original"></iframe>
        <form action="answer" target="sink">
          <input name="answer" value="42">
          <button formaction="override" formmethod="POST" formtarget="sink">Send</button>
        </form>`,
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['result'])).toEqual({
          result: [
            [`${origin}/original`, documentUrl, 'Destination loaded'],
            [
              `${origin}/base/answer?answer=42`,
              documentUrl,
              'Destination loaded',
            ],
            [`${origin}/changed/override`, documentUrl, 'Destination loaded'],
            [documentUrl, documentUrl, 'Destination loaded'],
          ],
        });
        expect(received).toHaveLength(5);
      });
      expect(received.slice(0, 2)).toEqual([
        ['GET', '/original', ''],
        ['GET', '/base/answer?answer=42', ''],
      ]);
      expect(received.slice(2)).toEqual(
        expect.arrayContaining([
          ['GET', '/former-target?answer=42', ''],
          ['POST', '/changed/override', 'answer=42'],
          ['POST', '/story/index.html', 'answer=42'],
        ]),
      );
    } finally {
      await session.close();
    }
  });

  it('keeps the first-attached named form target across srcdoc changes (#1146, #1161, #1162)', async ({
    onTestFinished,
  }) => {
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<p id="destination">Destination loaded</p>');
    });
    onTestFinished(() => server[Symbol.asyncDispose]());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const session = await openPlaySession({
      trusted: true,
      documentUrl: `http://127.0.0.1:${port}/story`,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start:
          '<iframe name="preview" srcdoc="<p>Original</p>"></iframe><form target="preview" action="/answer"></form>',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const original = element.querySelector('iframe');
          const child = original.contentWindow;
          original.name = 'markup-only';
          const duplicate = document.createElement('iframe');
          duplicate.name = 'preview';
          duplicate.srcdoc = '<p>Duplicate</p>';
          original.before(duplicate);
          original.srcdoc = '<p>Updated original</p>';
          for (const frame of [original, duplicate]) {
            frame.addEventListener('load', () => {
              if (!frame.contentDocument.querySelector('#destination')) return;
              Story.set('result', [frame === original, window.preview === child,
                original.contentWindow === child, window.frames[0] === child,
                child.name, child.document.querySelector('p').textContent,
                duplicate.contentDocument.querySelector('p').textContent]);
            });
          }
          element.querySelector('form').requestSubmit();
        });{/do}`,
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['result'])).toEqual({
          result: [
            true,
            true,
            true,
            true,
            'preview',
            'Destination loaded',
            'Duplicate',
          ],
        });
      });
    } finally {
      await session.close();
    }
  });

  it('generates ordered direction and encoding entries before formdata (#1114, #1247)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          form.addEventListener('formdata', ({ formData }) => Story.set('result', [...formData]));
          new FormData(form, form.querySelector('[type=submit]'));
        });{/do}`,
        Start: `<form>
          <input type="hidden" name="_CHARSET_" value="authored">
          <input name="_charset_" value="ordinary input">
          <div dir="rtl"><input name="note" dirname="note.dir" value="text"></div>
          <textarea name="summary" dirname="summary.dir">hello</textarea>
          <textarea dir="auto" name="auto" dirname="auto.dir">123 שלום</textarea>
          <input dir="auto" name="latin" dirname="latin.dir" value="hello שלום">
          <input disabled name="disabled" dirname="disabled.dir">
          <input type="number" name="number" value="123" dirname="number.dir">
          <input type="submit" name="go" value="Go" dir="rtl" dirname="go.dir">
        </form>`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['_CHARSET_', 'UTF-8'],
          ['_charset_', 'ordinary input'],
          ['note', 'text'],
          ['note.dir', 'rtl'],
          ['summary', 'hello'],
          ['summary.dir', 'ltr'],
          ['auto', '123 שלום'],
          ['auto.dir', 'rtl'],
          ['latin', 'hello שלום'],
          ['latin.dir', 'ltr'],
          ['number', '123'],
          ['go.dir', 'rtl'],
          ['go', 'Go'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('runs the authored body load handler in window registration order (#1100, #1102)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: '{do}Story.deferRender();{/do}',
        Start: 'Ready',
      }).replace(
        '<body>',
        `<head><script>
        const observed = [];
        window.addEventListener('load', event => {
          observed.push(['head', event.target === document, event.currentTarget === window]);
        }, { once: true });
        document.addEventListener('DOMContentLoaded', () => {
          window.addEventListener('load', () => {
            document.body.dispatchEvent(new Event('load'));
            observed.push(['after']);
            Story.set('result', observed);
            const original = document.body.onload;
            document.body.setAttribute('onload', 'window.replacementRan = true;');
            observed.push(['replacement', document.body.onload === window.onload, window.onload !== original]);
            document.body.dispatchEvent(new Event('load'));
            document.body.removeAttribute('onload');
            window.addEventListener('load', event => {
              Story.set('result', [...observed, ['synthetic', event.target === window, window.replacementRan === undefined]]);
            }, { once: true });
            queueMicrotask(() => window.dispatchEvent(new Event('load')));
          }, { once: true });
        });
        </script></head>
        <body onload="observed.push(['body', this === window, event.target === document]); Story.ready();">`,
      ),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['head', true, true],
          ['body', true, true],
          ['after'],
          ['replacement', true, true],
          ['synthetic', true, true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('reflects programmatic load handlers on a plain body (#1106)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        StoryInit: '{do}Story.deferRender();{/do}',
        Start: 'Ready',
      }).replace(
        '<body>',
        `<head><script>
        const observed = [];
        window.addEventListener('load', () => observed.push('first'));
        window.onload = () => observed.push('programmatic');
        window.addEventListener('load', () => {
          observed.push('last');
          Story.set('result', observed);
        });
        document.addEventListener('DOMContentLoaded', () => {
          observed.push(document.body.onload === window.onload);
          window.dispatchEvent(new Event('load'));
          const bodyHandler = () => observed.push('body property');
          document.body.onload = bodyHandler;
          observed.push(window.onload === bodyHandler);
          document.body.setAttribute('onload', 'observed.push("body attribute"); Story.ready();');
        });
        </script></head><body>`,
      ),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          true,
          'first',
          'programmatic',
          'last',
          true,
          'first',
          'body attribute',
          'last',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('uses the DOM MessageEvent constructor for dispatch and receipt (#1091)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$messages = []',
        Start: `{do}
          const receive = event => Story.set('messages', [
            ...Story.get('messages'), [event.data, event instanceof MessageEvent]
          ]);
          document.addEventListener('message', receive, { once: true });
          window.addEventListener('message', receive, { once: true });
          document.dispatchEvent(new MessageEvent('message', { data: 'authored' }));
          window.postMessage('posted', '*');
        {/do}`,
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await session.get(['messages'])).toEqual({
          messages: [
            ['authored', true],
            ['posted', true],
          ],
        });
      });
    } finally {
      await session.close();
    }
  });

  it('rejects inert action activation through a shadow slot (#1095)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: `<div id="gate">{#locked link "Locked door" "Next"}{/link}</div>
          {#unlock button "Unlock"}{do}
            document.querySelector('#gate').shadowRoot.querySelector('section').removeAttribute('inert');
          {/do}{/button}
          {do}
            Story.on('passagerender', (passage, element) => {
              const gate = element.querySelector('#gate');
              if (gate && !gate.shadowRoot) {
                gate.attachShadow({ mode: 'open' }).innerHTML =
                  '<section inert><slot></slot></section>';
              }
            });
          {/do}`,
        Next: 'Next',
      }),
    });
    try {
      expect((await session.observe()).actions.map(({ id }) => id)).toEqual([
        'unlock',
      ]);
      await expect(session.step('locked')).rejects.toThrow('is disabled');
      expect((await session.step('unlock')).passage).toBe('Start');
      expect((await session.step('locked')).passage).toBe('Next');
    } finally {
      await session.close();
    }
  });

  it.each([
    { move: 'restart', intro: false },
    { move: 'restart', intro: true },
    { move: 'back', intro: false },
  ])(
    'discards a watcher redirect on $move (with intro: $intro) (#1070)',
    async ({ move, intro }) => {
      const session = await openPlaySession({
        trusted: true,
        html: storyHtml({
          StoryVariables: '$events = []',
          Start: '[[Next]]',
          Next: 'Next',
          Else: 'Else',
          Intro: 'Intro',
        }).replace(
          '</tw-storydata>',
          `<script type="text/twine-javascript">
          let restarting = false;
          Story.on('beforerestart', () => { restarting = true; });
          Story.on('storyinit', () => { if (${intro} && restarting) Story.goto('Intro'); });
          Story.watch('hasVisited("Next")', { goto: 'Else' });
          Story.watch('hasVisited("Next")', () => Story.${move}());
          Story.on('afternavigate', (to, _from, kind) => {
            Story.set('events', [...Story.get('events'), [to, kind, Story.passage]]);
          });
          </script></tw-storydata>`,
        ),
      });
      try {
        expect((await session.step('link:Next')).passage).toBe(
          intro ? 'Intro' : 'Start',
        );
        expect(await session.get(['events'])).toEqual({
          events: intro
            ? [['Intro', 'navigate', 'Intro']]
            : move === 'back'
              ? [['Start', 'back', 'Start']]
              : [],
        });
      } finally {
        await session.close();
      }
    },
  );

  it('observes SVG containing foreign slot elements and keeps actions usable (#1071)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: '<svg><slot></slot><text>Map</text></svg>[[Next]]',
        Next: 'Next passage',
      }),
    });
    try {
      expect((await session.observe()).text).toContain('Map');
      expect((await session.step('link:Next')).passage).toBe('Next');
    } finally {
      await session.close();
    }
  });

  it('rejects invalid numberbox actions before writing the binding (#1073)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$n = 7',
        Start: `{numberbox $n}
          {button "Type overflow"}{do}
            const input = document.querySelector('input[type="number"]');
            input.value = '1e400';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          {/do}{/button}`,
      }),
    });
    try {
      for (const input of ['not a number', '1e400', Infinity, NaN, '0x10']) {
        await expect(session.step('numberbox:$n', input)).rejects.toThrow(
          'A numberbox value must be a finite decimal number',
        );
        expect(await session.get(['n'])).toEqual({ n: 7 });
      }
      expect((await session.observe()).text).toContain('[numberbox $n: 7]');
      await session.step('numberbox:$n', '-.25');
      expect(await session.get(['n'])).toEqual({ n: -0.25 });
      const overflow = (await session.observe()).actions.find(
        ({ label }) => label === 'Type overflow',
      )!;
      await session.step(overflow.id);
      expect(await session.get(['n'])).toEqual({ n: 0 });
      await session.step('numberbox:$n', 2);
      await session.step('numberbox:$n', '');
      expect(await session.get(['n'])).toEqual({ n: 0 });
    } finally {
      await session.close();
    }
  });

  it('resets a textbox associated with a form in the same script (#1038)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$name = "Alice"',
        Start: `{#name textbox $name}<form id="controls"></form>
          {button "Reset"}{do}
            document.querySelector('#name').setAttribute('form', 'controls');
            document.querySelector('#controls').reset();
          {/do}{/button}`,
      }),
    });
    try {
      const { actions } = await session.observe();
      const textbox = actions.find(({ type }) => type === 'textbox')!;
      const reset = actions.find(({ label }) => label === 'Reset')!;
      await session.step(textbox.id, 'Bob');
      expect((await session.step(reset.id)).text).toContain(
        '[textbox $name: "Alice"]',
      );
      expect(await session.get(['name'])).toEqual({ name: 'Alice' });
    } finally {
      await session.close();
    }
  });

  it('preserves a binding write from a document reset capture handler (#1033)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$name = "Alice"',
        Start: `<form id="controls">{textbox $name}</form>
          {button "Reset"}{do}
            document.addEventListener('reset', () => Story.set('name', 'Carol'), {
              capture: true,
              once: true,
            });
            document.querySelector('#controls').reset();
          {/do}{/button}`,
      }),
    });
    try {
      const { actions } = await session.observe();
      const textbox = actions.find(({ type }) => type === 'textbox')!;
      expect((await session.step(textbox.id, 'Bob')).text).toContain(
        '[textbox $name: "Bob"]',
      );
      const reset = actions.find(({ label }) => label === 'Reset')!;
      expect((await session.step(reset.id)).text).toContain(
        '[textbox $name: "Carol"]',
      );
      expect(await session.get(['name'])).toEqual({ name: 'Carol' });
    } finally {
      await session.close();
    }
  });

  it('keeps an unmatched listbox blank while preserving its binding (#1027)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$weapon = "retired"',
        Start: `<form>
          {listbox $weapon}{option "Sword"}{option "Bow"}{/listbox}
          {button "Reset"}{do}document.querySelector('form').reset();{/do}{/button}
        </form>`,
      }),
    });
    try {
      const { actions, text } = await session.observe();
      expect(text).toContain('[listbox $weapon: ""]');
      const listbox = actions.find(({ type }) => type === 'listbox')!;
      expect(listbox.value).toBe('retired');
      expect((await session.step(listbox.id, 'Bow')).text).toContain(
        '[listbox $weapon: "Bow"]',
      );
      const reset = actions.find(({ label }) => label === 'Reset')!;
      expect((await session.step(reset.id)).text).toContain(
        '[listbox $weapon: ""]',
      );
      expect(await session.get(['weapon'])).toEqual({ weapon: 'retired' });
    } finally {
      await session.close();
    }
  });

  it('installs the body between parser-blocking and deferred head scripts (#1021)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$phases = window.phases',
        Start: 'Ready',
      }).replace(
        '<body>',
        `<head>
        <script>
          window.phases = [];
          window.recordPhase = () => window.phases.push([
            document.readyState, document.body?.id ?? null,
            !!document.querySelector('tw-storydata')
          ]);
          window.recordPhase();
        </script>
        <script defer src="data:text/javascript,window.recordPhase()"></script>
        <script type="module">window.recordPhase();</script>
      </head><body id="story-body">`,
      ),
    });
    try {
      expect(await session.get(['phases'])).toEqual({
        phases: [
          ['loading', null, false],
          ['interactive', 'story-body', true],
          ['interactive', 'story-body', true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps a replacement body installed by a deferred head script (#1021)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$bodies = 0',
        Start: `{button "Count bodies"}{do}
          Story.set('bodies', document.querySelectorAll('body').length);
        {/do}{/button}`,
      }).replace(
        '<body>',
        `<head><script type="module">
          const previous = document.body;
          const replacement = document.createElement('body');
          replacement.append(...previous.childNodes);
          previous.replaceWith(replacement);
        </script></head><body>`,
      ),
    });
    try {
      const { actions } = await session.observe();
      await session.step(
        actions.find(({ label }) => label === 'Count bodies')!.id,
      );
      expect(await session.get(['bodies'])).toEqual({ bodies: 1 });
    } finally {
      await session.close();
    }
  });

  it('uses explicit owners and browser constraint validation in packaged forms (#1150–#1152)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="first">
          <select form="second" required>
            <optgroup label="Values"><option value="">None</option></optgroup>
          </select>
          <textarea form="second" required></textarea>
          <input required>
        </form>
        <form id="second">
          <select required><option value="">Placeholder</option><option value="">Valid empty value</option></select>
          <select required multiple><option selected value="">Empty choice</option></select>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const first = element.querySelector('#first');
          const second = element.querySelector('#second');
          const grouped = first.querySelector('select');
          const textarea = first.querySelector('textarea');
          const [single, multiple] = second.querySelectorAll('select');
          const invalid = [];
          first.addEventListener('invalid', () => invalid.push('bubbled'));
          second.addEventListener('invalid', () => invalid.push('bubbled'));
          let submitted = 0;
          second.addEventListener('submit', event => {
            event.preventDefault();
            submitted++;
          });
          const result = [grouped.form === second, textarea.form === second,
            grouped.validity.valueMissing, single.validity.valueMissing,
            multiple.validity.valueMissing, first.checkValidity()];
          element.addEventListener('invalid', event => {
            invalid.push([event.target.localName, event.bubbles, event.cancelable]);
          }, true);
          second.requestSubmit();
          textarea.value = 'text';
          single.selectedIndex = 1;
          result.push(single.validity.valueMissing, second.checkValidity());
          second.requestSubmit();
          multiple.selectedIndex = -1;
          result.push(multiple.validity.valueMissing, submitted, invalid);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          true,
          true,
          false,
          true,
          false,
          false,
          false,
          true,
          true,
          1,
          [
            ['textarea', false, true],
            ['select', false, true],
          ],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('closes dialogs with the submitter value or image coordinates (#1153, #1245)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<dialog><form method="dialog"><input type="image" name="go">
          <button>Keep</button><input type="submit"><button value="">Clear</button>
          </form></dialog>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const dialog = element.querySelector('dialog');
          const image = dialog.querySelector('input');
          dialog.show();
          image.click();
          const first = [dialog.open, dialog.returnValue];
          dialog.show();
          image.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 4, clientY: 8 }));
          const form = image.form;
          const result = [first, dialog.open, dialog.returnValue];
          for (const submitter of form.querySelectorAll('button, input[type=submit]')) {
            dialog.returnValue = 'previous';
            dialog.show();
            submitter.click();
            result.push([dialog.open, dialog.returnValue]);
          }
          dialog.returnValue = 'previous';
          dialog.show();
          form.requestSubmit();
          result.push([dialog.open, dialog.returnValue]);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, '0,0'],
          false,
          '4,8',
          [false, 'previous'],
          [false, 'previous'],
          [false, ''],
          [false, ''],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('activates shadow checkboxes with browser event flags (#1178)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<div id="host"></div>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const host = element.querySelector('#host');
          const shadow = host.attachShadow({ mode: 'open' });
          shadow.innerHTML = '<input type="checkbox">';
          const checkbox = shadow.querySelector('input');
          const state = () => [checkbox.checked, checkbox.indeterminate];
          const result = [];
          for (const [scope, target] of [['inside', shadow], ['outside', host]]) {
            for (const type of ['input', 'change']) {
              target.addEventListener(type, event => result.push([
                scope, event.type, event.bubbles, event.cancelable, event.composed,
                event.composedPath().includes(checkbox),
              ]));
            }
          }
          checkbox.indeterminate = true;
          checkbox.addEventListener('click', event => {
            result.push(state());
            event.preventDefault();
          }, { once: true });
          checkbox.click();
          result.push(state());
          checkbox.click();
          result.push(state());
          checkbox.remove();
          checkbox.click();
          result.push(state());
          checkbox.type = 'text';
          shadow.append(checkbox);
          checkbox.addEventListener('click', () => { checkbox.type = 'checkbox'; }, { once: true });
          checkbox.click();
          result.push(state());
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [true, false],
          [false, true],
          ['inside', 'input', true, false, true, true],
          ['outside', 'input', true, false, true, true],
          ['inside', 'change', true, false, false, true],
          [true, false],
          [false, false],
          [false, false],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('groups radios by form owner and preserves selection across clicks and resets (#1154–#1156)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="first">
          <input type="radio" name="choice" value="a" checked>
          <input type="radio" name="choice" value="b" checked>
        </form>
        <form id="second">
          <input type="radio" name="choice" value="other" checked>
          <input type="radio" name="choice" value="c" form="first">
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const first = element.querySelector('#first');
          const [a, b, other, external] = element.querySelectorAll('input');
          const checked = () => [a.checked, b.checked, other.checked, external.checked];
          const result = [checked()];
          const events = [];
          external.addEventListener('input', () => events.push('input'));
          external.addEventListener('change', () => events.push('change'));
          external.addEventListener('click', event => {
            result.push(checked());
            event.preventDefault();
          }, { once: true });
          external.click();
          result.push(checked(), events.length);
          external.click();
          result.push(checked(), [...events], [...new FormData(first).values()]);
          first.reset();
          result.push(checked());
          external.checked = true;
          result.push(checked());
          b.addEventListener('click', () => { external.checked = true; }, { once: true });
          b.addEventListener('change', () => events.push('b change'));
          b.click();
          result.push(checked(), [...events]);
          b.addEventListener('click', event => {
            b.type = 'checkbox';
            event.preventDefault();
          }, { once: true });
          b.click();
          result.push(checked());
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [false, true, true, false],
          [false, false, true, true],
          [false, true, true, false],
          0,
          [false, false, true, true],
          ['input', 'change'],
          ['c'],
          [false, true, true, false],
          [false, false, true, true],
          [false, false, true, true],
          ['input', 'change'],
          [false, false, true, false],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps named radio lists live and remembers accessed form names (#1157–#1160)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="first">
          <input id="" name="">
          <input name="original">
          <input type="radio" name="choice" value="a">
          <input type="radio" name="choice" value="b">
        </form><form id="second"></form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const first = element.querySelector('#first');
          const group = first.elements.namedItem('choice');
          const original = first.original;
          const result = [first.elements.namedItem(''), group.value, group instanceof RadioNodeList];
          original.name = 'renamed';
          result.push(first.original === original, first.renamed === original,
            first.elements.namedItem('original'));
          group.value = 'b';
          result.push(group.value, group[1].checked, first.choice.value);
          const option = document.createElement('input');
          option.type = 'radio';
          option.name = 'choice';
          option.value = 'c';
          option.checked = true;
          first.append(option);
          result.push(group.length, group.item(2) === option, group.value, [...group].map(item => item.value));
          option.setAttribute('form', 'second');
          group[1].name = 'renamed-radio';
          original.setAttribute('form', 'second');
          original.removeAttribute('form');
          first.renamed;
          original.remove();
          first.append(original);
          original.name = 'new-name';
          result.push(group.length, group.value, first.original === undefined,
            first.renamed === undefined);
          original.setAttribute('form', 'first');
          original.name = 'explicit';
          result.push(first.explicit === original);
          original.name = 'new-name';
          first.id = 'temporary';
          first.id = 'first';
          result.push(first.explicit === undefined);
          element.append(original);
          result.push(first['new-name'] === original);
          original.name = 'outside';
          const next = first.nextSibling;
          first.remove();
          element.insertBefore(first, next);
          result.push(first['new-name'] === undefined, first.outside === original);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          null,
          '',
          true,
          true,
          true,
          null,
          'b',
          true,
          'b',
          3,
          true,
          'c',
          ['a', 'b', 'c'],
          1,
          '',
          true,
          true,
          true,
          true,
          true,
          true,
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('activates an external reset button on its current owner (#1167)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `{do}
          const region = document.createElement('div');
          region.innerHTML = '<form id="one"><input value="first"></form>' +
            '<form id="two"><input value="second"></form>' +
            '<button type="reset" form="one">Reset</button>';
          document.body.append(region);
          const [first, second] = region.querySelectorAll('input');
          const reset = region.querySelector('button');
          first.value = second.value = 'edited';
          reset.click();
          const values = [first.value, second.value];
          reset.addEventListener('click', () => reset.setAttribute('form', 'two'), { once: true });
          reset.addEventListener('click', event => event.preventDefault(), { once: true });
          reset.click();
          values.push(second.value);
          reset.click();
          Story.set('result', [...values, second.value]);
          region.remove();
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: ['first', 'edited', 'edited', 'second'],
      });
    } finally {
      await session.close();
    }
  });

  it('activates reset controls in a detached ancestor form (#1167)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `{do}
          const form = document.createElement('form');
          form.innerHTML = '<input value="initial"><button type="RESET">Reset</button><input type="reset">';
          const [field, button, input] = form.children;
          field.value = 'edited';
          button.click();
          const detached = field.value;
          document.body.append(form);
          field.value = 'edited';
          input.addEventListener('click', () => form.remove());
          input.click();
          Story.set('result', [detached, field.value]);
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: ['initial', 'initial'],
      });
    } finally {
      await session.close();
    }
  });

  it('updates radio groups and past names on indirect owner changes (#1168, #1171)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `{do}
          const region = document.createElement('div');
          region.innerHTML = '<form id="old"><input type="radio" name="choice" value="a" checked></form>' +
            '<input type="radio" form="new" name="choice" value="b" checked>' +
            '<input name="first" form="new">';
          document.body.append(region);
          const form = region.querySelector('form');
          const [internal, external, field] = region.querySelectorAll('input');
          form.id = 'new';
          const radios = [internal.checked, external.checked, new FormData(form).getAll('choice')];
          const remembered = form.first === field;
          field.name = 'second';
          const duplicate = document.createElement('form');
          duplicate.id = 'new';
          form.before(duplicate);
          const switched = field.form === duplicate;
          duplicate.remove();
          Story.set('result', [radios, remembered, switched, form.first === undefined, form.second === field]);
          region.remove();
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [[false, true, ['b']], true, true, true, true],
      });
    } finally {
      await session.close();
    }
  });

  it('reports whether a control participates in validation (#1172)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `{do}
          const region = document.createElement('div');
          region.innerHTML = '<fieldset disabled><legend><input required></legend>' +
            '<input required></fieldset><datalist><input required></datalist>' +
            '<button type="RESET">Reset</button><button>Submit</button>';
          document.body.append(region);
          const controls = [...region.querySelectorAll('input, button')];
          Story.set('result', controls.map(el => [el.willValidate, el.checkValidity()]));
          region.remove();
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [true, false],
          [false, true],
          [false, true],
          [false, true],
          [true, true],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('resets only owned controls and keeps the live elements collection in tree order (#1144)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `
          <input name="external" form="second" value="External">
          <form id="first">
            <input name="local" value="Local">
            <input name="field" form="second" value="Initial">
            <textarea name="unowned" form="missing">Unowned</textarea>
            <input type="IMAGE" name="image">
          </form>
          <form id="second"></form>`,
        StoryInit: `{do}Story.on('passagerender', () => {
          const first = document.getElementById('first');
          const second = document.getElementById('second');
          const local = first.querySelector('[name="local"]');
          const field = first.querySelector('[name="field"]');
          const unowned = first.querySelector('textarea');
          const external = document.querySelector('[name="external"]');
          const elements = first.elements;
          for (const control of [local, field, unowned, external]) control.value = 'Edited';
          first.reset();
          const result = [
            Array.from(elements, control => control.name),
            elements.namedItem('field'),
            Array.from(second.elements, control => control.name),
            [local.value, field.value, unowned.value, external.value],
          ];
          second.reset();
          result.push([field.value, unowned.value, external.value]);
          field.removeAttribute('form');
          result.push(elements.namedItem('field') === field, second.elements.length);
          field.setAttribute('form', 'second');
          first.remove();
          field.value = 'Detached edit';
          first.reset();
          result.push(Array.from(elements, control => control.name), field.form === first, field.value);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['local'],
          null,
          ['external', 'field'],
          ['Local', 'Edited', 'Edited', 'Edited'],
          ['Initial', 'Edited', 'External'],
          true,
          1,
          ['local', 'field', 'unowned'],
          true,
          'Initial',
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('restores native single-select defaults after reset (#1148)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form>
          <select name="dropdown">
            <option disabled>Choose</option>
            <optgroup label="Disabled" disabled><option>Unavailable</option></optgroup>
            <option>A</option><option>B</option>
          </select>
          <select name="list" size="4"><option>A</option><option>B</option></select>
          <select name="explicit" size="4">
            <option selected>A</option><option>B</option><option selected disabled>C</option>
          </select>
          <select name="disabled"><option disabled>A</option></select>
          <select name="overflow" size="4294967296"><option>A</option><option>B</option></select>
        </form>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const selects = Array.from(form.querySelectorAll('select'));
          for (const select of selects) select.selectedIndex = 1;
          form.reset();
          const result = [selects.map(select => [
            select.selectedIndex,
            Array.from(select.selectedOptions, option => option.value),
          ]), [...new FormData(form)]];
          selects[2].options[2].removeAttribute('selected');
          result.push(selects[2].options[2].selected);
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          [
            [2, ['A']],
            [-1, []],
            [2, ['C']],
            [-1, []],
            [0, ['A']],
          ],
          [
            ['dropdown', 'A'],
            ['overflow', 'A'],
          ],
          false,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('restores multi-select defaults and clears files only on a successful reset (#1139, #1141)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$states = []',
        Start: `<form id="controls">
          <select name="choices" multiple>
            <option value="c">C</option>
            <optgroup label="Defaults"><option value="a" selected>A</option><option value="b" selected>B</option></optgroup>
          </select>
          <select name="empty" multiple><option value="d">D</option></select>
          <select name="elsewhere" form="other" multiple>
            <option value="e" selected>E</option><option value="f">F</option>
          </select>
        </form>
        <form id="other"></form>
        <input name="attachment" type="file" form="controls">`,
        StoryInit: `{do}Story.on('passagerender', () => {
          const form = document.getElementById('controls');
          const choices = form.querySelector('[name="choices"]');
          const empty = form.querySelector('[name="empty"]');
          const elsewhere = form.querySelector('[name="elsewhere"]');
          const file = document.querySelector('input[type=file]');
          const transfer = new DataTransfer();
          transfer.items.add(new File(['contents'], 'fixture.txt', { type: 'text/plain' }));
          file.files = transfer.files;
          choices.selectedIndex = 0;
          empty.selectedIndex = 0;
          elsewhere.selectedIndex = 1;
          const snapshot = () => {
            const data = new FormData(form);
            const attachment = data.get('attachment');
            return [Array.from(choices.selectedOptions, option => option.value), choices.selectedIndex,
              data.getAll('choices'), data.getAll('empty'), Array.from(file.files, item => item.name),
              attachment.name, attachment.size, attachment.type,
              new FormData(document.getElementById('other')).getAll('elsewhere')];
          };
          let notifications = 0;
          form.addEventListener('reset', () => notifications++);
          form.addEventListener('reset', event => event.preventDefault(), { once: true });
          form.reset();
          const cancelled = snapshot();
          form.reset();
          const restored = snapshot();
          choices.options[1].removeAttribute('selected');
          document.getElementById('other').reset();
          Story.set('states', [cancelled, restored, notifications, choices.options[1].selected,
            Array.from(elsewhere.selectedOptions, option => option.value)]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['states'])).toEqual({
        states: [
          [
            ['c'],
            0,
            ['c'],
            ['d'],
            ['fixture.txt'],
            'fixture.txt',
            8,
            'text/plain',
            ['f'],
          ],
          [
            ['a', 'b'],
            1,
            ['a', 'b'],
            [],
            [],
            '',
            0,
            'application/octet-stream',
            ['f'],
          ],
          2,
          false,
          ['e'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('resets authored output values and restores default mode (#1183)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$result = []',
        Start: `<form id="order">
          <output name="subtotal"><b>0.00</b></output>
          <button type="reset">Reset</button>
        </form><output form="order">External</output>`,
        StoryInit: `{do}Story.on('passagerender', (name, element) => {
          const form = element.querySelector('form');
          const [output, external] = element.querySelectorAll('output');
          const reset = form.querySelector('button');
          const state = () => [output.value, output.defaultValue, external.value];
          const result = [state()];
          reset.click();
          result.push(output.firstElementChild?.localName);
          output.value = '12.00';
          external.value = 'Changed';
          form.addEventListener('reset', event => event.preventDefault(), { once: true });
          reset.click();
          result.push(state());
          reset.click();
          result.push(state());
          output.textContent = '2.00';
          output.value = '15.00';
          result.push(state());
          output.defaultValue = '3.00';
          result.push(state());
          reset.click();
          result.push(state());
          output.defaultValue = '4.00';
          result.push(state());
          Story.set('result', result);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['result'])).toEqual({
        result: [
          ['0.00', '0.00', 'External'],
          'b',
          ['12.00', '0.00', 'Changed'],
          ['0.00', '0.00', 'External'],
          ['15.00', '2.00', 'External'],
          ['15.00', '3.00', 'External'],
          ['3.00', '3.00', 'External'],
          ['4.00', '4.00', 'External'],
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('honors cancelled and uncancelled native form resets in packaged play (#1022)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$name = "Alice"\n$beforeReset = []',
        Start: `<form id="controls">{textbox $name}<input value="Alice"></form>
          {button "Cancel reset"}{do}
            const form = document.querySelector('#controls');
            const native = form.querySelector('input:last-child');
            native.value = 'Bob';
            form.addEventListener('reset', (event) => {
              Story.set('beforeReset', Array.from(form.elements, el => el.value));
              event.preventDefault();
            }, { once: true });
            form.reset();
          {/do}{/button}
          {button "Reset"}{do}document.querySelector('#controls').reset();{/do}{/button}`,
      }),
    });
    try {
      const { actions } = await session.observe();
      await session.step(
        actions.find(({ type }) => type === 'textbox')!.id,
        'Bob',
      );
      const cancelled = await session.step(
        actions.find(({ label }) => label === 'Cancel reset')!.id,
      );
      expect(await session.get(['name', 'beforeReset'])).toEqual({
        name: 'Bob',
        beforeReset: ['Bob', 'Bob'],
      });
      expect(cancelled.text).toContain('[textbox $name: "Bob"]');
      expect(cancelled.text).toContain('[input: "Bob"]');
      const reset = await session.step(
        actions.find(({ label }) => label === 'Reset')!.id,
      );
      expect(await session.get(['name'])).toEqual({ name: 'Alice' });
      expect(reset.text).toContain('[textbox $name: "Alice"]');
      expect(reset.text).toContain('[input: "Alice"]');
    } finally {
      await session.close();
    }
  });

  it('only exposes earlier head assets to classic scripts (#941)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-head-order-'));
    try {
      const cssValue =
        "getComputedStyle(document.documentElement).getPropertyValue('--score').trim()";
      writeFileSync(join(dir, 'setup.js'), `window.early = ${cssValue};`);
      mkdirSync(join(dir, 'other'));
      writeFileSync(
        join(dir, 'other', 'setup.js'),
        `window.later = ${cssValue};`,
      );
      const session = await openPlaySession({
        trusted: true,
        documentUrl: pathToFileURL(join(dir, 'story.html')).href,
        html: storyHtml({
          StoryVariables: '$early = window.early\n$later = window.later',
          Start: 'Ready',
        }).replace(
          '<body>',
          `<head>
            <script src="setup.js"></script>
            <base href="other/">
            <style>:root { --score: 73; }</style>
            <script src="setup.js"></script>
          </head><body>`,
        ),
      });
      try {
        expect(await session.get(['early', 'later'])).toEqual({
          early: '',
          later: '73',
        });
      } finally {
        await session.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves relative head assets from a compiled HTML path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle local assets-'));
    try {
      const path = join(dir, 'game.html');
      writeFileSync(
        path,
        storyHtml({
          StoryVariables: '$value = window.fromModule + window.fromClassic',
          Start: 'Visible {$value}. <span class="secret">Hidden</span>',
        }).replace(
          '<body>',
          '<head><link rel="stylesheet" href="./theme.css"><script src="./classic.js"></script><script type="module" src="./setup.mjs"></script></head><body>',
        ),
      );
      writeFileSync(join(dir, 'classic.js'), 'window.fromClassic = 2');
      writeFileSync(
        join(dir, 'setup.mjs'),
        'import value from "./value.mjs"; window.fromModule = value',
      );
      writeFileSync(join(dir, 'value.mjs'), 'export default 40');
      writeFileSync(join(dir, 'theme.css'), '.secret { display: none }');
      const session = await openPlaySession({
        ...(await resolveStoryHtml({ path })),
        trusted: true,
      });
      try {
        expect((await session.observe()).text).toBe('Visible 42.');
      } finally {
        await session.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'loads local .js browser modules as ESM (CommonJS manifest: %s, #1166)',
    async (commonJS) => {
      const dir = mkdtempSync(join(tmpdir(), 'spindle-browser-module-'));
      try {
        const path = join(dir, 'game.html');
        writeFileSync(
          path,
          storyHtml({
            StoryVariables: '$module = window.browserModule',
            Start: 'Start',
          }).replace(
            '<body>',
            '<head><script type="module" src="./setup.js"></script></head><body>',
          ),
        );
        if (commonJS)
          writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
        writeFileSync(
          join(dir, 'setup.js'),
          'window.browserModule = this === undefined;',
        );
        const session = await openPlaySession({
          ...(await resolveStoryHtml({ path })),
          trusted: true,
        });
        try {
          expect(await session.get(['module'])).toEqual({ module: true });
        } finally {
          await session.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('loads nested stylesheet imports before scripts and story defaults (#911)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-imported-styles-'));
    try {
      const path = join(dir, 'game.html');
      writeFileSync(
        path,
        storyHtml({
          StoryVariables: '$score = window.headScore',
          Start: 'Visible {$score}. <span class="secret">Hidden</span>',
        }).replace(
          '<body>',
          `<head>
        <link rel="stylesheet" href="./main.css">
        <script>window.headScore = getComputedStyle(document.documentElement).getPropertyValue('--score').trim();</script>
      </head><body>`,
        ),
      );
      mkdirSync(join(dir, 'theme'));
      writeFileSync(
        join(dir, 'main.css'),
        '@import "./theme/base.css"; :root { --score: 42; }',
      );
      writeFileSync(
        join(dir, 'theme/base.css'),
        '@import url("colors.css") screen; :root { --score: 0; }',
      );
      writeFileSync(
        join(dir, 'theme/colors.css'),
        '@import url(../main.css); .secret { display: none; }',
      );
      const session = await openPlaySession({
        ...(await resolveStoryHtml({ path })),
        trusted: true,
      });
      try {
        expect((await session.observe()).text).toBe('Visible 42.');
      } finally {
        await session.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'emits readiness after restarting deferred boot (new deferral: %s)',
    async (deferAgain) => {
      const deferred = storyHtml({
        StoryVariables: '$released = false',
        Start: 'Started',
        StoryLoading: 'Loading',
      }).replace(
        '</tw-storydata>',
        `<script role="script" type="text/twine-javascript">
      Story.deferRender();
      Story.on('beforerestart', () => {
        if (${deferAgain}) {
          Story.deferRender();
          setTimeout(() => { Story.set('released', true); Story.ready(); }, 50);
        }
      });
      setTimeout(() => Story.restart(), 50);
    </script></tw-storydata>`,
      );
      const session = await openPlaySession({
        html: deferred,
        trusted: true,
        stepTimeoutMs: 3000,
      });
      try {
        expect((await session.observe()).text).toBe('Started');
        expect(await session.get(['released'])).toEqual({
          released: deferAgain,
        });
      } finally {
        await session.close();
      }
    },
  );

  it('agrees with tooling after compiling widgets and local assignments (#838–840)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-widget-contract-'));
    const declarations =
      '{widget "box" @children @label}{@label}:{@children}{/widget}\n{widget "do"}{@children}{/widget}';
    const source =
      '{box "Title"}Body{/box} {do}{print "Hello"}{/do} {for @item of $items}{set @copy = @item}{print @item === $items[0]} / {print @copy === $items[0]}{/for}';
    try {
      const tooling = (await import(
        pathToFileURL(resolve(projectRoot, 'dist/pkg/tooling.js')).href
      )) as typeof Tooling;
      const definitions = tooling.widgetDefinitions(
        [{ name: 'Widgets', tags: ['widget'], content: declarations }],
        tooling.builtinMacros,
      );
      expect(tooling.widgetInvocation(definitions[0]!).params).toEqual([
        '@label',
      ]);
      const macros = [
        ...tooling.builtinMacros,
        ...definitions.map((def) => ({
          name: def.name,
          block: def.block,
          subMacros: [],
          widget: tooling.widgetInvocation(def),
        })),
      ];
      expect(
        tooling.pairMarkup(
          tooling.tokenizeMarkupTolerant(source, { macros }).tokens,
          { macros, source },
        ).errors,
      ).toEqual([]);
      const path = join(dir, 'story.twee');
      writeFileSync(
        path,
        [
          ':: StoryData',
          '{"ifid":"D674C58C-DEFA-4F70-B7A2-27742230C0FC"}',
          ':: StoryTitle',
          'Widget contract',
          ':: StoryVariables',
          '$items = [{name: "sword"}]',
          ':: Widgets [widget]',
          declarations,
          ':: Start',
          source,
        ].join('\n\n'),
      );
      const compiled = await resolveStoryHtml({ path });
      const session = await openPlaySession({
        trusted: true,
        html: compiled.html,
      });
      try {
        const observation = await session.observe();
        expect(observation.errors).toEqual([]);
        expect(observation.text).toMatch(
          /Title:\s*Body\s+Hello\s+true \/ true/,
        );
      } finally {
        await session.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires explicit trust before authored code can touch host files (#583)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-trust-'));
    const marker = join(dir, 'executed');
    const untrusted = storyHtml({
      StoryVariables: '',
      StoryInit: `{do}process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed'){/do}`,
      Start: 'Hi',
    });
    try {
      for (const trusted of [undefined, false]) {
        await expect(
          openPlaySession({ html: untrusted, trusted }),
        ).rejects.toThrow(/trusted: true/);
        expect(existsSync(marker)).toBe(false);
      }
      const session = await openPlaySession({ html: untrusted, trusted: true });
      try {
        expect(existsSync(marker)).toBe(true);
      } finally {
        await session.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('plays a story: observe, step, goto, get/set, transcript, close', async () => {
    const s = await openPlaySession({ trusted: true, html });
    const first = await s.observe();
    expect(first.passage).toBe('Start');
    expect(first.context).toBe('Name: ?');
    const link = first.actions.find((a) => a.type === 'link')!;
    const hall = await s.step(link.id);
    expect(hall.passage).toBe('Hall');
    expect((await s.transcript()).map((e) => e.passage)).toEqual(['Start']);
    await s.set({ name: 'Ada' });
    expect(await s.get(['$name', 'weapon'])).toEqual({
      name: 'Ada',
      weapon: 'sword',
    });
    expect(await s.get()).toMatchObject({ name: 'Ada', weapon: 'sword' });
    expect((await s.goto('Start')).context).toBe('Name: Ada');
    expect(await s.transcript()).toHaveLength(1); // goto not recorded
    await s.close();
    expect(s.closed).toBe(true);
  });

  it('steps with a value', async () => {
    const s = await openPlaySession({ trusted: true, html });
    const listbox = (await s.observe()).actions.find(
      (a) => a.type === 'listbox',
    )!;
    await s.step(listbox.id, 'axe');
    expect(await s.get(['weapon'])).toEqual({ weapon: 'axe' });
    expect((await s.transcript())[0]!.chose.value).toBe('axe');
    await s.close();
  });

  it('runs two sessions in isolation', async () => {
    const [a, b] = await Promise.all([
      openPlaySession({ trusted: true, html }),
      openPlaySession({ trusted: true, html }),
    ]);
    await a.set({ name: 'Ada' });
    await b.set({ $name: 'Bo' });
    expect(await a.get(['name'])).toEqual({ name: 'Ada' });
    expect(await b.get(['name'])).toEqual({ name: 'Bo' });
    await Promise.all([a.close(), b.close()]);
  });

  it('snapshots queued requests before values are reused (#710)', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        Start: '{$score.value}',
        StoryVariables: '$score = {"value": 0}\n$other = 10',
      }),
    });
    try {
      const pending = s.observe();
      const values = { score: { value: 1 } };
      const first = s.set(values);
      const names = ['score'];
      const firstRead = s.get(names);
      values.score.value = 2;
      names[0] = 'other';
      const second = s.set(values);
      const secondRead = s.get(['score']);
      values.score.value = 3;
      const results = await Promise.all([
        pending,
        first,
        firstRead,
        second,
        secondRead,
      ]);
      expect(results[2]).toEqual({ score: { value: 1 } });
      expect(results[4]).toEqual({ score: { value: 2 } });
    } finally {
      await s.close();
    }
  });

  it('records the object choices requested before queue mutations (#710)', async () => {
    const html = storyHtml({
      Start: '{color-choice}',
      StoryVariables: '$chosen = {"color": ""}',
    }).replace(
      '</tw-storydata>',
      `<script type="text/twine-javascript">
        Story.defineMacro({ name: 'color-choice', render(props, ctx) {
          const id = ctx.useAction({ type: 'color', key: 'choice', label: 'Color',
            perform(value) { Story.set('chosen', value); } });
          return ctx.h('button', { 'data-action': id }, 'Color');
        } });
      </script></tw-storydata>`,
    );
    const s = await openPlaySession({ trusted: true, html });
    try {
      const action = (await s.observe()).actions[0]!;
      const pending = s.observe();
      const value = { color: 'Red' };
      const red = s.step(action.id, value);
      const first = s.get(['chosen']);
      value.color = 'Blue';
      const blue = s.step(action.id, value);
      value.color = 'Green';
      await Promise.all([pending, red, blue]);
      expect(await first).toEqual({ chosen: { color: 'Red' } });
      expect(await s.get(['chosen'])).toEqual({ chosen: { color: 'Blue' } });
      expect((await s.transcript()).map((entry) => entry.chose.value)).toEqual([
        { color: 'Red' },
        { color: 'Blue' },
      ]);
    } finally {
      await s.close();
    }
  });

  it('shares window properties with bare globals in scripts and passages (#635)', async () => {
    const compiled = storyHtml({
      StoryVariables: '$greeting = ""\n$same = false\n$keys = []',
      Start: `{do}
        Story.set('greeting', api.hello());
        api = { hello: () => 'updated' };
        Story.set('same', window === globalThis && self === window && window.api === api);
        Object.defineProperty(window, 'defined', { configurable: true, get: () => api.hello() });
        Story.set('keys', [defined, delete window.api, typeof api]);
      {/do}Greeting: {$greeting}`,
    }).replace(
      '</tw-storydata>',
      `<script type="text/twine-javascript">
      window.api = { hello: () => 'hi' };
    </script></tw-storydata>`,
    );
    const s = await openPlaySession({ trusted: true, html: compiled });
    try {
      expect(await s.get()).toMatchObject({
        greeting: 'hi',
        same: true,
        keys: ['updated', true, 'undefined'],
      });
      expect((await s.observe()).text).toContain('Greeting: hi');
    } finally {
      await s.close();
    }
  });

  it('exposes live iframe references and the same-origin story parent (#1142, #1162)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$frames = []',
        Start: `<iframe name="preview" srcdoc="<p>Preview</p>"></iframe>`,
        StoryInit: `{do}Story.on('passagerender', () => {
            const iframe = document.querySelector('iframe');
            const child = iframe.contentWindow;
            window.storyMarker = 'Spindle';
            const initial = [window.frames === window, window.frames.length,
              window.frames[0] === child, window.frames.preview === child,
              child.parent === window, child.top === window, child.parent.storyMarker,
              iframe.contentDocument.defaultView === child];
            const second = document.createElement('iframe');
            second.name = 'second';
            iframe.before(second);
            child.name = 'renamed';
            const updated = [window.frames.length, window.frames[0] === child,
              window.frames[1] === second.contentWindow,
              window.frames.renamed === child, window.frames.preview === undefined];
            iframe.srcdoc = '<p>Changed</p>';
            const navigated = [window.frames[0] === child,
              window.frames[1] === second.contentWindow,
              window.frames.renamed === child, iframe.contentWindow === child,
              child.parent === window, child.self === child, child.document.querySelector('p').textContent,
              iframe.contentDocument.defaultView === child];
            iframe.remove();
            const removed = [window.frames.length, window.frames[0] === second.contentWindow,
              window.frames.renamed === undefined];
            iframe.name = 'reconnected';
            second.after(iframe);
            removed.push(iframe.contentWindow !== child, child.closed,
              window.frames.reconnected === iframe.contentWindow);
            window.length = 42;
            Story.set('frames', [initial, updated, navigated, removed, window.frames.length]);
        });{/do}`,
      }),
    });
    try {
      expect(await session.get(['frames'])).toEqual({
        frames: [
          [true, 1, true, true, true, true, 'Spindle', true],
          [2, true, true, true, true],
          [true, true, true, true, true, true, 'Changed', true],
          [1, true, true, true, true, true],
          42,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('exposes live nested iframe windows with consistent parents (#1169)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$frames = []',
        Start: `{do}
          const outer = document.createElement('iframe');
          document.body.append(outer);
          const parent = outer.contentWindow;
          const inner = outer.contentDocument.createElement('iframe');
          inner.name = 'inner';
          outer.contentDocument.body.append(inner);
          const child = inner.contentWindow;
          const before = [parent.frames === parent, parent.length,
            parent[0] === child, parent.frames.inner === child,
            child.parent === parent, child.top === window,
            inner.contentDocument.defaultView === child];
          inner.srcdoc = '<p>Changed</p>';
          const after = [parent.length, parent[0] === child, child.parent === parent,
            child.document.querySelector('p').textContent];
          inner.remove();
          Story.set('frames', [before, after, parent.length, parent[0] === undefined]);
          outer.remove();
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['frames'])).toEqual({
        frames: [
          [true, 1, true, true, true, true, true],
          [1, true, true, 'Changed'],
          0,
          true,
        ],
      });
    } finally {
      await session.close();
    }
  });

  it('keeps DOM window accessors and the DOM view Story API live (#635)', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$resizes = 0\n$size = []\n$domStory = false',
        Start: `{do}
          window.onresize = function () {
            this.Story.set('resizes', this.Story.get('resizes') + 1);
          };
          window.dispatchEvent(new Event('resize'));
          window.onresize = null;
          window.dispatchEvent(new Event('resize'));
          window.happyDOM.setViewport({ width: 900, height: 700 });
          Story.set('size', [window.innerWidth, innerHeight]);
          Story.set('domStory', document.defaultView.Story === Story);
        {/do}`,
      }),
    });
    try {
      expect(await s.get()).toMatchObject({
        resizes: 1,
        size: [900, 700],
        domStory: true,
      });
    } finally {
      await s.close();
    }
  });

  it('exposes the story window through the top-level document (#1086)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$view = window.viewResult',
        Start: 'Start',
      }).replace(
        '<body>',
        `<head><script>
          window.formatScore = value => 'Score ' + value;
          const view = document.createElement('div').ownerDocument.defaultView;
          let eventUsesView = false;
          view.addEventListener('probe', function (event) {
            eventUsesView = this === view && event.currentTarget === view;
          }, { once: true });
          window.dispatchEvent(new Event('probe'));
          window.viewResult = [
            view === window, view === globalThis, view.formatScore?.(5),
            view.requestIdleCallback === window.requestIdleCallback,
            view.cancelIdleCallback === window.cancelIdleCallback,
            eventUsesView,
          ];
        </script></head><body>`,
      ),
    });
    try {
      expect(await session.get(['view'])).toEqual({
        view: [true, true, 'Score 5', true, true, true],
      });
    } finally {
      await session.close();
    }
  });

  it('removes only the requested window listener phase (#1075)', async () => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$phases = []',
        Start: `{do}
          const phases = [];
          const target = document.body.appendChild(document.createElement('span'));
          const fire = () => target.dispatchEvent(new Event('probe', { bubbles: true }));
          const callback = event => phases.push(event.eventPhase);
          window.addEventListener('probe', callback);
          window.addEventListener('probe', callback, true);
          window.removeEventListener('probe', callback, { capture: true });
          fire();
          window.addEventListener('probe', callback, true);
          window.removeEventListener('probe', callback);
          fire();
          window.removeEventListener('probe', callback, true);

          const listener = { handleEvent: callback };
          const controller = new AbortController();
          window.addEventListener('probe', listener);
          window.addEventListener('probe', listener, {
            capture: true, signal: controller.signal,
          });
          controller.abort();
          fire();
          window.addEventListener('probe', listener, { capture: true, once: true });
          fire();
          fire();

          const replaced = new AbortController();
          window.addEventListener('probe', listener, { capture: true, signal: replaced.signal });
          window.removeEventListener('probe', listener, true);
          window.addEventListener('probe', listener, true);
          replaced.abort();
          fire();
          Story.set('phases', phases);
        {/do}`,
      }),
    });
    try {
      expect(await session.get(['phases'])).toEqual({
        phases: [3, 1, 3, 1, 3, 3, 1, 3],
      });
    } finally {
      await session.close();
    }
  });

  it('uses the story window in event callbacks without changing event identity (#635)', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables:
          '$events = []\n$objectCalls = 0\n$abortCalls = 0\n$handlerSame = false',
        Start: `{do}
          window.api = { hello: () => 'hi' };
          const results = [];
          let activeEvent;
          let activeTarget;
          function callback(event) {
            'use strict';
            results.push([
              this === window, this?.api?.hello() ?? 'missing',
              event === activeEvent, event.target === activeTarget,
              event.currentTarget === window,
              event.composedPath().at(-1) === window,
            ]);
          }
          activeTarget = window;
          activeEvent = new CustomEvent('probe');
          window.addEventListener('probe', callback);
          window.addEventListener('probe', callback);
          window.dispatchEvent(activeEvent);
          window.removeEventListener('probe', callback);
          window.dispatchEvent(activeEvent);

          const button = document.createElement('button');
          document.body.append(button);
          activeTarget = button;
          activeEvent = new Event('probe', { bubbles: true });
          addEventListener('probe', callback, { once: true, capture: true });
          button.dispatchEvent(activeEvent);
          button.dispatchEvent(activeEvent);
          button.remove();

          activeTarget = window;
          activeEvent = new Event('resize');
          window.onresize = callback;
          Story.set('handlerSame', window.onresize === callback);
          window.dispatchEvent(activeEvent);
          window.onresize = null;
          window.dispatchEvent(activeEvent);
          const object = { handleEvent(event) {
            if (this === object && event.currentTarget === window) {
              Story.set('objectCalls', Story.get('objectCalls') + 1);
            }
          } };
          window.addEventListener('probe', object);
          window.dispatchEvent(new Event('probe'));
          window.removeEventListener('probe', object);
          window.dispatchEvent(new Event('probe'));
          const controller = new AbortController();
          window.addEventListener('probe', () => {
            Story.set('abortCalls', Story.get('abortCalls') + 1);
          }, { signal: controller.signal });
          window.dispatchEvent(new Event('probe'));
          controller.abort();
          window.dispatchEvent(new Event('probe'));
          Story.set('events', results);
        {/do}`,
      }),
    });
    try {
      expect(await s.get()).toMatchObject({
        events: [
          [true, 'hi', true, true, true, true],
          [true, 'hi', true, true, true, true],
          [true, 'hi', true, true, true, true],
        ],
        handlerSame: true,
        objectCalls: 1,
        abortCalls: 1,
      });
    } finally {
      await s.close();
    }
  });

  it('runs and cancels idle callbacks through window and bare globals (#635)', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables:
          '$idle = false\n$cancelled = false\n$deadline = []\n$expired = []\n$handle = 0',
        StoryInit: `{do}
          Story.set('handle', window.requestIdleCallback((deadline) => {
            Story.set('idle', true);
            Story.set('deadline', [deadline.didTimeout, deadline.timeRemaining() >= 0, deadline.timeRemaining() <= 50]);
          }, { timeout: 1000 }));
          const cancelled = requestIdleCallback(() => Story.set('cancelled', true));
          window.cancelIdleCallback(cancelled);
          const alsoCancelled = window.requestIdleCallback(() => Story.set('cancelled', true));
          cancelIdleCallback(alsoCancelled);
          requestIdleCallback((deadline) => {
            Story.set('expired', [deadline.didTimeout, deadline.timeRemaining()]);
          }, { timeout: 0 });
          cancelIdleCallback(-1);
        {/do}`,
        Start: 'Idle callback test',
      }),
    });
    try {
      await vi.waitFor(async () => {
        expect(await s.get(['idle', 'expired'])).toEqual({
          idle: true,
          expired: [true, 0],
        });
      });
      expect(await s.get(['cancelled', 'deadline', 'handle'])).toEqual({
        cancelled: false,
        deadline: [false, true, true],
        handle: expect.any(Number),
      });
    } finally {
      await s.close();
    }
  });

  it('keeps the session usable after an unknown action', async () => {
    const s = await openPlaySession({ trusted: true, html });
    await expect(s.step('nope')).rejects.toThrow(/nope/);
    expect((await s.observe()).passage).toBe('Start');
    await s.close();
  });

  it('rejects goto to an unknown or special passage and stays open', async () => {
    const s = await openPlaySession({ trusted: true, html });
    await expect(s.goto('Nowhere')).rejects.toThrow(
      'spindle: No passage named "Nowhere"',
    );
    await expect(s.goto('StoryInit')).rejects.toThrow(
      'spindle: Cannot navigate to special passage "StoryInit".',
    );
    expect(s.closed).toBe(false);
    expect((await s.observe()).passage).toBe('Start');
    await s.close();
  });

  it("sends story console output to stderr, not the host's stdout", async () => {
    const written = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.map((c) => String(c[0])).join('');
    const stdout = vi.spyOn(process.stdout, 'write');
    // Swallow the story's line; let anything else through.
    const realStderr = process.stderr.write.bind(process.stderr);
    const stderr = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(((chunk: unknown, ...rest: never[]) =>
        String(chunk).includes('STORY-LOG')
          ? true
          : realStderr(
              chunk as string,
              ...rest,
            )) as typeof process.stderr.write);
    try {
      const s = await openPlaySession({
        trusted: true,
        html: storyHtml({
          StoryVariables: '',
          Start: '{do}console.log("STORY-LOG"){/do}Hi',
        }),
      });
      await s.observe();
      await vi.waitFor(() => expect(written(stderr)).toContain('STORY-LOG'));
      await s.close();
      expect(written(stdout)).not.toContain('STORY-LOG');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("uses happy-dom's storage and navigator, separate per session", async () => {
    const storyWith = storyHtml({
      StoryVariables: '$same = 0\n$seen = 0',
      StoryInit: [
        "{do}Story.set('same', [localStorage === window.localStorage, sessionStorage === window.sessionStorage, navigator === window.navigator]){/do}",
        "{do}Story.set('seen', localStorage.getItem('play-test')); localStorage.setItem('play-test', 'set'){/do}",
      ].join(''),
      Start: 'Hi',
    });
    const a = await openPlaySession({ trusted: true, html: storyWith });
    expect(await a.get(['same', 'seen'])).toEqual({
      same: [true, true, true],
      seen: null,
    });
    const b = await openPlaySession({ trusted: true, html: storyWith });
    expect(await b.get(['seen'])).toEqual({ seen: null });
    await Promise.all([a.close(), b.close()]);
  });

  it('times out an infinite {do} loop', { timeout: 30_000 }, async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: '[[Loop]]',
        Loop: '{do}for(;;){}{/do}',
      }),
      // Use the default budget to boot the real renderer before entering the loop.
    });
    const link = (await s.observe()).actions[0]!;
    await expect(s.step(link.id)).rejects.toThrow(
      'spindle: play session timed out after 10000 ms (the story may be stuck in a loop)',
    );
    expect(s.closed).toBe(true);
    await s.close();
  });

  it('lets Node exit with a session left open', () => {
    // The child opens a session and never closes it.
    const script = `
      const { openPlaySession } = await import(${JSON.stringify(playUrl)});
      let html = '';
      for await (const chunk of process.stdin) html += chunk;
      const s = await openPlaySession({ trusted: true, html });
      console.log((await s.observe()).passage);
    `;
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { input: html, encoding: 'utf8', timeout: 10_000 },
    );
    expect(child.stderr).toBe('');
    expect(child.signal).toBeNull(); // not killed by the timeout
    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe('Start');
  });

  it.each([
    { flags: ['--input-type=module'] },
    { flags: ['--input-type', 'module'] },
    { flags: ['--input-type=commonjs'] },
    { flags: ['--input-type', 'commonjs'] },
    { flags: ['--max-old-space-size=1024'] },
    { flags: ['--max_old_space_size=1024', '--stack-size=1000'] },
    { flags: ['--input-type=module', '--max-old-space-size=1024'] },
  ])('opens a session with host flags $flags (#857)', ({ flags }) => {
    const script = `(async () => {
      const { openPlaySession } = await import(${JSON.stringify(playUrl)});
      let html = '';
      for await (const chunk of process.stdin) html += chunk;
      const s = await openPlaySession({ trusted: true, html });
      console.log((await s.observe()).passage);
      await s.close();
    })();`;
    const child = spawnSync(process.execPath, [...flags, '-e', script], {
      input: html,
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe('Start');
  });

  it('rejects open when boot fails', async () => {
    await expect(
      openPlaySession({ trusted: true, html: '<html><body></body></html>' }),
    ).rejects.toThrow('no <tw-storydata>');
  });

  it('rejects open when StoryInit stops the story', async () => {
    await expect(
      openPlaySession({
        trusted: true,
        html: storyHtml({
          StoryVariables: '',
          StoryInit: '{nosuchmacro}',
          Start: 'Hi',
        }),
      }),
    ).rejects.toThrow(/validation error[\s\S]*nosuchmacro/);
  });

  it('clones values, with a marker for those that cannot be cloned', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables:
          '$fn = 0\n$fnMap = 0\n$cycle = 0\n$map = 0\n$set = 0\n$date = 0\n$ok = 0',
        StoryInit: [
          "{do}Story.set('fn', () => 1){/do}",
          "{do}Story.set('fnMap', new Map([['f', () => 1]])){/do}",
          "{do}const c = { n: 1 }; c.self = c; Story.set('cycle', c){/do}",
          "{do}Story.set('map', new Map([['a', 1]])){/do}",
          "{do}Story.set('set', new Set(['x'])){/do}",
          "{do}Story.set('date', new Date(0)){/do}",
          "{do}Story.set('ok', { n: 1 }){/do}",
        ].join(''),
        Start: 'Hi',
      }),
    });
    const unclonable = expect.stringMatching(
      /^\[unserializable: .*could not be cloned/,
    );
    const got = await s.get([
      'fn',
      'fnMap',
      'cycle',
      'map',
      'set',
      'date',
      'ok',
    ]);
    expect(got).toMatchObject({
      fn: unclonable,
      fnMap: unclonable,
      ok: { n: 1 },
    });
    const cycle = got.cycle as { n: number; self: unknown };
    expect(cycle.n).toBe(1);
    expect(cycle.self).toBe(cycle);
    expect(got.map).toEqual(new Map([['a', 1]]));
    expect(got.map).toBeInstanceOf(Map);
    expect(got.set).toEqual(new Set(['x']));
    expect(got.set).toBeInstanceOf(Set);
    expect(got.date).toEqual(new Date(0));
    expect(got.date).toBeInstanceOf(Date);
    const all = await s.get();
    expect(all.fn).toEqual(unclonable);
    expect(all.map).toEqual(new Map([['a', 1]]));
    await s.close();
  });

  it('gives each session no BroadcastChannel, so sessions cannot hear each other', async () => {
    const s = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$bc = ""',
        StoryInit: "{do}Story.set('bc', typeof BroadcastChannel){/do}",
        Start: 'Hi',
      }),
    });
    expect(await s.get(['bc'])).toEqual({ bc: 'undefined' });
    await s.close();
  });

  it('ends the worker on its own when boot fails', async () => {
    const worker = new Worker(
      new URL(pathToFileURL(resolve(projectRoot, 'dist/pkg/play-worker.js'))),
      {
        workerData: {
          html: '<html><body></body></html>',
          headlessUrl: pathToFileURL(
            resolve(projectRoot, 'dist/pkg/headless.js'),
          ).href,
          transcript: { limit: 10 },
          transitions: false,
        },
      },
    );
    const messages: unknown[] = [];
    worker.on('message', (m) => messages.push(m));
    // No terminate(): the worker must exit by itself.
    const code = await new Promise((r) => worker.on('exit', r));
    expect(code).toBe(1);
    expect(messages).toEqual([
      {
        ready: false,
        error: { message: expect.stringContaining('no <tw-storydata>') },
      },
    ]);
  });

  it.each([undefined, '-', 'web/game.html'])(
    'uses the project output location %j for relative head assets (#964)',
    async (output) => {
      const dir = mkdtempSync(join(tmpdir(), 'spindle-twee-assets-'));
      try {
        const assets = output === 'web/game.html' ? join(dir, 'web') : dir;
        mkdirSync(assets, { recursive: true });
        writeFileSync(join(assets, 'theme.css'), '.secret { display: none }');
        writeFileSync(join(assets, 'setup.js'), 'window.score = 42;');
        writeFileSync(
          join(dir, 'twee-ts.config.json'),
          JSON.stringify({
            sources: ['story.twee'],
            headFile: 'head.html',
            output,
          }),
        );
        writeFileSync(
          join(dir, 'head.html'),
          '<link rel="stylesheet" href="theme.css"><script src="setup.js"></script>',
        );
        writeFileSync(
          join(dir, 'story.twee'),
          [
            ':: StoryData',
            '{"ifid":"D674C58C-DEFA-4F70-B7A2-27742230C0FC"}',
            ':: StoryTitle',
            'Local assets',
            ':: StoryVariables',
            '$score = window.score',
            ':: Start',
            'Score: {$score}<span class="secret">SECRET</span>',
          ].join('\n'),
        );
        expect(process.cwd()).not.toBe(dir);
        const resolved = await resolveStoryHtml({ path: dir });
        const outputPath = join(
          dir,
          output === 'web/game.html' ? output : 'story.html',
        );
        expect(resolved.documentUrl).toBe(pathToFileURL(outputPath).href);
        expect(existsSync(outputPath)).toBe(false);
        const session = await openPlaySession({ ...resolved, trusted: true });
        try {
          expect((await session.observe()).text).toBe('Score: 42');
        } finally {
          await session.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('preserves project head assets through compilation and play sessions (#806)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-head-assets-'));
    try {
      writeFileSync(
        join(dir, 'twee-ts.config.json'),
        JSON.stringify({
          sources: ['story.twee'],
          modules: ['lib.js', 'theme.css'],
          headFile: 'head.html',
        }),
      );
      writeFileSync(
        join(dir, 'lib.js'),
        'let authoredHeadValue = 70; const authoredHeadIncrement = 3; window.authoredHeadRuns = (window.authoredHeadRuns || 0) + 1; window.authoredScriptId = document.currentScript.id;',
      );
      writeFileSync(join(dir, 'theme.css'), '.author-hidden { display: none }');
      writeFileSync(
        join(dir, 'head.html'),
        [
          '<meta name="author-marker" content="kept">',
          '<script>authoredHeadValue += authoredHeadIncrement;</script>',
          '<script type="module">window.authoredModuleValue = authoredHeadValue + 1;</script>',
          '<script type="module">window.authoredModuleRuns = (window.authoredModuleRuns || 0) + 1;</script>',
          '<script type="module">window.authoredModuleRuns = (window.authoredModuleRuns || 0) + 1;</script>',
          '<script type="application/json">throw new Error("data ran")</script>',
          '<script nomodule>throw new Error("nomodule ran")</script>',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'story.twee'),
        [
          ':: StoryData',
          '{"ifid":"D674C58C-DEFA-4F70-B7A2-27742230C0FC"}',
          ':: StoryTitle',
          'Head assets',
          ':: StoryVariables',
          '$health = authoredHeadValue',
          '$moduleValue = window.authoredModuleValue',
          '$runs = window.authoredHeadRuns',
          '$scriptId = window.authoredScriptId',
          '$moduleRuns = window.authoredModuleRuns',
          ':: Start',
          'Health: {$health}<span class="author-hidden">Secret</span>',
        ].join('\n'),
      );
      const { html: compiled } = await resolveStoryHtml({ path: dir });
      expect(compiled.includes('data-spindle-runtime')).toBe(true);
      // Also accept documents compiled before the runtime marker was added.
      for (const html of [
        compiled,
        compiled.replace('data-spindle-runtime', ''),
      ]) {
        const session = await openPlaySession({ html, trusted: true });
        try {
          expect(
            await session.get([
              'health',
              'moduleValue',
              'runs',
              'scriptId',
              'moduleRuns',
            ]),
          ).toEqual({
            health: 73,
            moduleValue: 74,
            runs: 1,
            scriptId: 'script-module-lib',
            moduleRuns: 2,
          });
          expect((await session.observe()).text).toBe('Health: 73');
          expect((await session.observe()).errors).toEqual([]);
        } finally {
          await session.close();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it('retains author crossorigin modules in HTML without a format runtime (#806)', async () => {
    const html = storyHtml({
      StoryVariables: '$head = window.crossoriginHeadValue',
      Start: '{$head}',
    }).replace(
      '<body>',
      '<head><script type="module" crossorigin>window.crossoriginHeadValue = 73;</script></head><body>',
    );
    const session = await openPlaySession({ html, trusted: true });
    try {
      expect(await session.get(['head'])).toEqual({ head: 73 });
    } finally {
      await session.close();
    }
  });

  it.each([
    ['<script>throw new Error("head failed")</script>', /head failed/],
    [
      '<script src="data:text/javascript,throw%20new%20Error(%22external%20failed%22)"></script>',
      /external failed/,
    ],
  ])('reports author head initialization failures: %s', async (head, error) => {
    const html = storyHtml({ StoryVariables: '', Start: 'Hello' }).replace(
      '<body>',
      `<head>${head}</head><body>`,
    );
    await expect(openPlaySession({ html, trusted: true })).rejects.toThrow(
      error,
    );
  });

  it('opens a session from resolved Twee', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spindle-play-'));
    try {
      const path = join(dir, 'story.twee');
      writeFileSync(
        path,
        [
          ':: StoryData',
          '{ "ifid": "D674C58C-DEFA-4F70-B7A2-27742230C0FC" }',
          '',
          ':: StoryTitle',
          'Twee',
          '',
          ':: StoryVariables',
          '',
          ':: Start',
          'Hello [[Next]]',
          '',
          ':: Next',
          'Bye',
          '',
        ].join('\n'),
      );
      const { html: compiled } = await resolveStoryHtml({ path });
      const s = await openPlaySession({ trusted: true, html: compiled });
      expect((await s.observe()).passage).toBe('Start');
      await s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
