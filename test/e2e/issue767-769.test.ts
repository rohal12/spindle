import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storyHtml } from '../headless/story-html';
import { typewriterChoice } from '../support/typewriter-choice';
import type { StoryAPI } from '../../types/index';
declare const Story: StoryAPI;

let browser: Browser;
let page: Page;
let template: string;

beforeAll(async () => {
  const format = readFileSync(resolve('dist/format.js'), 'utf8');
  template = JSON.parse(
    format.slice(format.indexOf('(') + 1, format.lastIndexOf(')')),
  ).source;
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM || undefined,
  });
});
beforeEach(async () => {
  await page?.close();
  page = await browser.newPage();
});
afterAll(async () => {
  await browser?.close();
});

async function boot(passages: Record<string, string>, clockPaused = false) {
  const html = storyHtml({ StoryVariables: '', ...passages });
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  const document = template
    .replace('{{STORY_NAME}}', 'Visibility regressions')
    .replace('{{STORY_DATA}}', () => data);
  const url = 'http://spindle.test/visibility.html';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: document }),
  );
  await page.goto(url);
  await page.waitForSelector('.passage');
  if (clockPaused) {
    // Let the initial render effects run before the first typewriter tick.
    await page.clock.runFor(64);
  } else {
    await page.evaluate(() => Story.waitForActions());
  }
}

async function bootWithPausedClock(passages: Record<string, string>) {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
  await boot(passages, true);
}

it('starts typing when an ancestor reveals initially hidden text (#1236)', async () => {
  await bootWithPausedClock({
    StoryInit: "{do}document.body.classList.add('concealed');{/do}",
    Start:
      '<style>.concealed .secret { display: none }</style>Ready. ' +
      '{type 1s}<span class="secret">Answer</span>{/type}',
  });
  const typewriter = page.locator('.macro-type-inner');
  expect(await typewriter.getAttribute('data-type-revealed')).toBeNull();

  await page.evaluate(() => document.body.classList.remove('concealed'));
  await page.clock.runFor(64);
  expect(await typewriter.getAttribute('data-type-revealed')).toBe('0');
  expect(await typewriter.evaluate((el) => getComputedStyle(el).clipPath)).toBe(
    'inset(0px 100% 0px 0px)',
  );
  expect((await page.evaluate(() => Story.observe())).text).toBe('Ready.');

  await page.clock.runFor(1_000);
  expect(await typewriter.getAttribute('data-type-revealed')).toBe('1');
  expect((await page.evaluate(() => Story.observe())).text).toBe('Ready. A');
});

it.each(['style="content-visibility:hidden"', 'class="closed"'])(
  'omits content-visibility descendants and observes changes (%s, #767)',
  async (gate) => {
    await boot({
      Start:
        '<style>.closed { content-visibility:hidden }</style>Visible.' +
        `<div id="panel" ${gate}>Secret {button "Secret choice"}{/button}<span class="error">Secret error</span></div>`,
      StoryContext:
        'Context<div style="content-visibility:hidden">Context secret</div>',
      Popup:
        'Dialog<div style="content-visibility:hidden">Dialog secret {button "Dialog choice"}{/button}<span class="error">Dialog error</span></div>',
    });
    const observed = await page.evaluate(() => Story.observe());
    expect(observed.text).toBe('Visible.');
    expect(observed.actions).toEqual([]);
    expect(observed.errors).toEqual([]);
    expect(observed.context).toBe('Context');
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#panel')!.style.contentVisibility =
        'visible';
    });
    const shown = await page.evaluate(() => Story.observe());
    expect(shown.text).toContain('Secret');
    expect(shown.actions.map((a) => a.label)).toEqual(['Secret choice']);
    expect(shown.errors).toEqual(['Secret error']);

    await page.evaluate(async () => {
      Story.openDialog('Popup');
      await Story.waitForActions();
    });
    const modal = await page.evaluate(() => Story.observe());
    expect(modal.dialogs).toEqual([{ passage: 'Popup', text: 'Dialog' }]);
    expect(modal.actions.map((a) => a.label)).not.toContain('Dialog choice');
    expect(modal.errors).not.toContain('Dialog error');
  },
);

it.each(['style="display:block"', 'class="shown"'])(
  'includes CSS overrides of hidden and preserves until-found (%s, #768)',
  async (override) => {
    await boot({
      Start:
        '<style>.shown { display:block }</style>Visible.' +
        `<div id="panel" hidden ${override}>Shown {button "Shown choice"}{/button}<span class="error">Shown error</span></div>` +
        '<div hidden>Hidden text</div><div id="find" hidden="until-found" style="display:block">Find secret {button "Find choice"}{/button}<span class="error">Find error</span></div>',
    });
    const observed = await page.evaluate(() => Story.observe());
    expect(observed.text).toContain('Shown');
    expect(observed.text).not.toContain('Hidden text');
    expect(observed.text).not.toContain('Find secret');
    expect(observed.actions.map((a) => a.label)).toEqual(['Shown choice']);
    expect(observed.errors).toEqual(['Shown error']);
    await page
      .getByRole('button', { name: 'Shown choice', exact: true })
      .click();
    await page.evaluate(() =>
      document.querySelector('#find')!.removeAttribute('hidden'),
    );
    const found = await page.evaluate(() => Story.observe());
    expect(found.text).toContain('Find secret');
    expect(found.actions.map((a) => a.label)).toContain('Find choice');
    expect(found.errors).toContain('Find error');
  },
);

it('follows content-visibility through shadow trees and slots (#767)', async () => {
  await boot({ Start: '<div id="host">Slotted secret</div>' });
  await page.evaluate(() => {
    const host = document.querySelector('#host')!;
    host.attachShadow({ mode: 'open' }).innerHTML =
      '<div style="content-visibility:hidden">Shadow secret<span class="error">Shadow error</span><slot></slot></div>';
  });
  expect((await page.evaluate(() => Story.observe())).text).toBe('');
  expect((await page.evaluate(() => Story.observe())).errors).toEqual([]);
  await page.evaluate(() => {
    document
      .querySelector('#host')!
      .shadowRoot!.querySelector('div')!.style.contentVisibility = 'visible';
  });
  expect((await page.evaluate(() => Story.observe())).text).toBe(
    'Shadow secretShadow error\nSlotted secret',
  );
});

it('keeps contents visible where content-visibility cannot apply (#767)', async () => {
  await boot({
    Start:
      '<span style="content-visibility:hidden">Inline {button "Inline choice"}{/button}<span class="error">Inline error</span></span>' +
      '<div style="display:contents;content-visibility:hidden">Contents {button "Contents choice"}{/button}</div>' +
      '<table><tr style="content-visibility:hidden"><td>Row</td></tr><tr><td style="content-visibility:hidden">Cell secret</td></tr></table>' +
      '<ruby style="content-visibility:hidden">Ruby<rt>Annotation</rt></ruby>' +
      '<span hidden="until-found">Inline found</span>' +
      '<svg><g style="content-visibility:hidden"><text>SVG secret</text></g><text>SVG shown</text></svg>',
  });
  const rendered = await page.locator('.passage').innerText();
  expect(rendered).toContain('Inline choice');
  expect(rendered).toContain('Contents choice');
  expect(rendered).toContain('Row');
  expect(rendered).toContain('Ruby');
  expect(rendered).toContain('Inline found');
  expect(rendered).not.toContain('Cell secret');
  const observed = await page.evaluate(() => Story.observe());
  expect(observed.text).toContain('Inline choiceInline error');
  expect(observed.text).toContain('Contents choice');
  expect(observed.text).toContain('Row');
  expect(observed.text).toContain('RubyAnnotation');
  expect(observed.text).toContain('Inline found');
  expect(observed.text).not.toContain('Cell secret');
  expect(observed.text).toContain('SVG shown');
  expect(observed.text).not.toContain('SVG secret');
  expect(observed.actions.map((a) => a.label)).toEqual([
    'Inline choice',
    'Contents choice',
  ]);
  expect(observed.errors).toEqual(['Inline error']);
});

it('observes only the typewriter prefix and offers fully revealed choices (#769)', async () => {
  await bootWithPausedClock({
    Start:
      'Before. {type 10s}AB {button "Go"}{/button}<span class="error">Oops</span><input value="secret">{/type}',
  });
  const initial = await page.evaluate(() => Story.observe());
  expect(initial.text).toBe('Before.');
  expect(initial.actions).toEqual([]);
  expect(initial.errors).toEqual([]);
  await page.clock.runFor(20_000);
  expect((await page.evaluate(() => Story.observe())).text).toBe('Before. AB');
  await page.clock.runFor(20_000);
  const partial = await page.evaluate(() => Story.observe());
  expect(partial.text).toBe('Before. AB G');
  expect(partial.actions).toEqual([]);
  await page.clock.runFor(10_000);
  expect(
    (await page.evaluate(() => Story.observe())).actions.map((a) => a.label),
  ).toEqual(['Go']);
  await page.clock.runFor(10_000);
  const error = await page.evaluate(() => Story.observe());
  expect(error.errors).toEqual(['O']);
  expect(error.text).not.toContain('secret');
  await page.clock.runFor(30_000);
  const done = await page.evaluate(() => Story.observe());
  expect(done.text).toContain('AB GoOops[input: "secret"]');
  expect(done.errors).toEqual(['Oops']);
});

it.each([false, true])(
  'waits for typewriters inside control labels (outer typewriter: %s, #769)',
  async (outer) => {
    const choice = '{typed-choice}{type 10s}Secret{/type}{/typed-choice}';
    await bootWithPausedClock({
      StoryInit: typewriterChoice,
      Start: outer ? `{type 5s}${choice}{/type}` : choice,
    });
    const initial = await page.evaluate(() => Story.observe());
    expect(initial.text).toBe('');
    expect(initial.actions).toEqual([]);
    await page.clock.runFor(30_000);
    const partial = await page.evaluate(() => Story.observe());
    expect(partial.text).toBe('Sec');
    expect(partial.actions).toEqual([]);
    await page.clock.runFor(30_000);
    const done = await page.evaluate(() => Story.observe());
    expect(done.text).toBe('Secret');
    expect(done.actions.map((a) => a.label)).toEqual(['Secret']);
  },
);

it('keeps unrevealed links out of the tab order until typing reaches them (#898)', async () => {
  await bootWithPausedClock({
    StoryInterface: '{passage}',
    Start: '{type 10s}AB [[Next]] tail{/type}',
    Next: 'Arrived',
  });
  await page.keyboard.press('Tab');
  const link = page.locator('.macro-type a');
  expect(await link.evaluate((el) => el === document.activeElement)).toBe(
    false,
  );
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => Story.passage)).toBe('Start');

  await page.clock.runFor(70_000);
  expect(await page.locator('.macro-type').getAttribute('class')).not.toContain(
    'macro-type-done',
  );
  await page.keyboard.press('Tab');
  expect(await link.evaluate((el) => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => Story.passage)).toBe('Next');
});

it('preserves changes to authored inert controls during typing', async () => {
  await bootWithPausedClock({
    StoryInterface: '{passage}',
    Start:
      '{type 1s}AB <a id="keep" href="#">Keep</a> <a id="release" href="#" inert>Release</a>{/type}',
  });
  await page.evaluate(() => {
    document.querySelector('#keep')!.setAttribute('inert', '');
    document.querySelector('#release')!.removeAttribute('inert');
  });

  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('');

  await page.clock.runFor(20_000);
  expect(await page.locator('#keep').getAttribute('inert')).toBe('');
  expect(await page.locator('#release').getAttribute('inert')).toBeNull();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('release');
});

it.each([false, true])(
  'blocks new shadow controls until the typewriter finishes (existing root: %s, #910)',
  async (existingRoot) => {
    await bootWithPausedClock({
      StoryInterface: '{passage}',
      Start: '{type 10s}AB <span id="host"></span>{/type}',
    });
    if (existingRoot) {
      await page.evaluate(
        () =>
          document.querySelector('#host')!.attachShadow({ mode: 'open' }).mode,
      );
    }
    await page.evaluate(() => {
      const host = document.querySelector('#host')!;
      const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
      root.innerHTML = '<button>Shadow choice</button>';
    });

    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () =>
          document.querySelector('#host')!.shadowRoot!.activeElement
            ?.textContent,
      ),
    ).toBeUndefined();

    await page.clock.runFor(170_000);
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () =>
          document.querySelector('#host')!.shadowRoot!.activeElement
            ?.textContent,
      ),
    ).toBe('Shadow choice');
  },
);

it.each([false, true])(
  'clips and observes shadow text in rendered order (slotted: %s, #1170)',
  async (slotted) => {
    await bootWithPausedClock({
      StoryInterface: '{passage}',
      StoryInit: `{do}
        customElements.define('typed-title', class extends HTMLElement {
          constructor() {
            super();
            this.attachShadow({ mode: 'closed' }).innerHTML =
              ${JSON.stringify(slotted ? '<style>:host { color: inherit }</style>A<slot name="title"></slot>C' : 'ABC')};
          }
          connectedCallback() {
            if (!${slotted} || this.childNodes.length) return;
            const title = document.createElement('span');
            title.slot = 'title';
            title.textContent = 'B';
            this.append(title, 'Hidden');
          }
        });
      {/do}`,
      Start: '{type 1s}<typed-title></typed-title>{/type}',
    });
    const typewriter = page.locator('.macro-type-inner');
    expect(await typewriter.getAttribute('data-type-revealed')).toBe('0');
    expect((await page.evaluate(() => Story.observe())).text).toBe('');
    await page.clock.runFor(1_100);
    expect(await typewriter.getAttribute('data-type-revealed')).toBe('1');
    const clip = await typewriter.evaluate(
      (inner) => getComputedStyle(inner).clipPath,
    );
    expect(clip).toMatch(/^path\(/);
    expect((await page.evaluate(() => Story.observe())).text).toBe('A');
    await page.clock.runFor(1_000);
    expect((await page.evaluate(() => Story.observe())).text).toBe('AB');
    await page.clock.runFor(1_000);
    expect(await typewriter.getAttribute('data-type-revealed')).toBeNull();
    expect((await page.evaluate(() => Story.observe())).text).toBe('ABC');
  },
);

it('skips hidden shadow text when pacing and clipping the typewriter (#1182)', async () => {
  await bootWithPausedClock({
    StoryInterface: '{passage}',
    StoryInit: `{do}
      customElements.define('typed-title', class extends HTMLElement {
        constructor() {
          super();
          this.attachShadow({ mode: 'open' }).innerHTML = '<span hidden>Hidden before text</span><span style="visibility:hidden">Invisible</span>AB';
        }
      });
    {/do}`,
    Start: '{type 1s}<typed-title></typed-title>{/type}',
  });
  await page.clock.runFor(1_100);
  const inner = page.locator('.macro-type-inner');
  expect(await inner.getAttribute('data-type-revealed')).toBe('1');
  expect(await inner.evaluate((el) => getComputedStyle(el).clipPath)).toMatch(
    /^path\(/,
  );
  expect((await page.evaluate(() => Story.observe())).text).toBe('A');
  await page.clock.runFor(1_000);
  expect(await inner.getAttribute('data-type-revealed')).toBeNull();
  expect((await page.evaluate(() => Story.observe())).text).toBe('AB');
});

it('observes text and controls after their transparent parent becomes visible (#907)', async () => {
  await boot({
    StoryInterface: '{passage}',
    Start:
      'Before <span id="cue" style="opacity:0"><span style="opacity:1">Hidden cue {button "Choice"}{/button}</span></span> after.',
  });
  expect(await page.evaluate(() => Story.observe())).toMatchObject({
    text: 'Before after.',
    actions: [],
  });
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
    'Choice',
  );
  await page.locator('#cue').evaluate((el) => el.removeAttribute('style'));
  expect(await page.evaluate(() => Story.observe())).toMatchObject({
    text: 'Before Hidden cue Choice after.',
    actions: [{ label: 'Choice' }],
  });
});

it('registers only rendered links and follows reactive authored action IDs (#903, #906)', async () => {
  await boot({
    StoryVariables: '$target = "Missing"\n$state = 1',
    StoryInterface: '{passage}',
    Start:
      '{link "Visit town" $target}{/link} {#btn-{$state} button "Change"}{set $state = 2}{/button}',
    Town: 'Arrived',
  });
  const initial = await page.evaluate(() => Story.observe());
  expect(initial.errors).toHaveLength(1);
  expect(initial.actions.map(({ id }) => id)).toEqual(['btn-1']);
  expect(
    await page.evaluate(() => Story.getActions().map(({ id }) => id)),
  ).toEqual(['btn-1']);

  await page.locator('#btn-1').click();
  await page.waitForSelector('#btn-2[data-action="btn-2"]');
  expect(
    await page.evaluate(() => Story.getActions().map(({ id }) => id)),
  ).toEqual(['btn-2']);
  await page.evaluate(async () => {
    Story.set('target', 'Town');
    await Story.waitForActions();
  });
  const shown = await page.evaluate(() => Story.observe());
  expect(shown.errors).toEqual([]);
  expect(shown.actions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'link',
        label: 'Visit town',
        target: 'Town',
      }),
      expect.objectContaining({ id: 'btn-2' }),
    ]),
  );
});

it('rejects a dynamic link to a special passage while allowing inclusion (#920)', async () => {
  await boot({
    StoryVariables: '$target = "StoryInit"\n$clicked = false',
    StoryInit: 'Shared text',
    Start:
      '{link "Continue" $target}{set $clicked = true}{/link}{include $target}',
  });
  const observed = await page.evaluate(() => Story.observe());
  expect(observed.text).toContain('Shared text');
  expect(observed.errors).toHaveLength(1);
  expect(observed.errors[0]).toContain(
    'Cannot navigate to special passage "StoryInit".',
  );
  expect(observed.actions).toEqual([]);
  expect(await page.getByRole('link', { name: 'Continue' }).count()).toBe(0);
  expect(await page.evaluate(() => Story.get('clicked'))).toBe(false);
});
