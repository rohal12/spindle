/**
 * E2E tests for how author HTML is parsed, in a real browser: happy-dom
 * neither loads images nor runs inline handlers, and constructs custom
 * elements in every document, so it can't show whether parsing is inert.
 *
 * Each test boots a story built from dist/format.js (the global setup builds
 * it) with its own <tw-storydata>.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { StoryAPI } from '../../types/index';
declare const Story: StoryAPI;

const projectRoot = resolve(import.meta.dirname!, '../..');
const STORY_URL = 'http://spindle.test/story.html';

let browser: Browser;
let page: Page;
let template: string;

/** Escape passage text as Twine and Tweego write it into story data. */
function encode(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface StoryOptions {
  /** Passage name → its <tw-passagedata> content, as written into the HTML. */
  passages: Record<string, string>;
  script?: string;
  head?: string;
}

/**
 * Boot a story in a new page, its start passage the first one, and wait for
 * the passage.
 */
async function boot({ passages, script = '', head = '' }: StoryOptions) {
  await page?.close();
  page = await browser.newPage();
  const all = { ...passages, StoryVariables: passages.StoryVariables ?? '' };
  const data =
    '<tw-storydata name="Probe" startnode="1" ifid="00000000-0000-4000-8000-000000000000" format="spindle" format-version="0">' +
    `<script role="script" id="twine-user-script" type="text/twine-javascript">${script}</script>` +
    Object.entries(all)
      .map(
        ([name, content], i) =>
          `<tw-passagedata pid="${i + 1}" name="${name}" tags="">${content}</tw-passagedata>`,
      )
      .join('') +
    '</tw-storydata>';
  const html = template
    .replace('{{STORY_NAME}}', () => 'Probe')
    .replace('{{STORY_DATA}}', () => data)
    .replace('<head>', () => '<head>' + head);
  await page.route(STORY_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto(STORY_URL);
  await page.waitForSelector('[data-passage]');
}

beforeAll(async () => {
  const formatJs = readFileSync(resolve(projectRoot, 'dist/format.js'), 'utf8');
  const json = formatJs.slice(
    formatJs.indexOf('(') + 1,
    formatJs.lastIndexOf(')'),
  );
  template = (JSON.parse(json) as { source: string }).source;
  browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
  await browser?.close();
});

it.each(['flex', 'grid'])(
  'keeps mixed text and block HTML as direct %s items (#825)',
  async (display) => {
    for (const caption of ['Caption', '**Caption**']) {
      await boot({
        passages: {
          Start: encode(
            `<div id="layout" style="display:${display};grid-template-columns:repeat(3, 1fr);gap:20px">${caption} <div id="first">**First** card</div><div id="second">Second card</div></div>`,
          ),
        },
      });
      const layout = await page.evaluate(() => {
        const parent = document.querySelector('#layout')!;
        const first = document.querySelector('#first')!;
        const second = document.querySelector('#second')!;
        return {
          direct:
            first.parentElement === parent && second.parentElement === parent,
          sameRow:
            first.getBoundingClientRect().y ===
            second.getBoundingClientRect().y,
          formatted: first.querySelector('strong')?.textContent,
        };
      });
      expect(layout).toEqual({
        direct: true,
        sameRow: true,
        formatted: 'First',
      });
    }
  },
);

it('keeps authored block links as direct layout children (#825)', async () => {
  for (const caption of ['Caption', '**Caption**']) {
    await boot({
      passages: {
        Start: encode(
          `<div id="layout" style="display:flex;gap:20px">${caption} <a id="card" href="https://example.test/"><div>**First** card</div></a><div id="second">Second card</div></div>`,
        ),
      },
    });
    expect(
      await page.evaluate(() => {
        const layout = document.querySelector('#layout')!;
        const card = document.querySelector('#card')!;
        const second = document.querySelector('#second')!;
        return {
          direct: card.parentElement === layout,
          sameRow:
            card.getBoundingClientRect().y === second.getBoundingClientRect().y,
          paragraph: !!layout.querySelector('p #card'),
          formatted: card.querySelector('strong')?.textContent,
        };
      }),
    ).toEqual({
      direct: true,
      sameRow: true,
      paragraph: false,
      formatted: 'First',
    });
  }
});

it('lets independent browser modules release a suspended peer (#826)', async () => {
  await boot({
    head: `<script type="module">
      await new Promise(resolve => { globalThis.releasePeer = resolve; });
      globalThis.browserHeadValue = 73;
    </script><script type="module">globalThis.releasePeer();</script>`,
    passages: {
      Start: 'Health: {$health}',
      StoryVariables: '$health = globalThis.browserHeadValue || 0',
    },
  });
  expect(await page.textContent('[data-passage]')).toContain('Health: 73');
});

it('lets browser modules await story readiness (#826)', async () => {
  await boot({
    head: `<script type="module">
      await new Promise(resolve => document.addEventListener(':storyready', resolve, { once: true }));
      Story.set('health', 73);
    </script>`,
    passages: { Start: 'Health: {$health}', StoryVariables: '$health = 0' },
  });
  await page.waitForFunction(() => Story.get('health') === 73);
  await page.evaluate(() => Story.waitForActions());
  expect(await page.textContent('[data-passage]')).toContain('Health: 73');
});

it('observes visible SVG text without style and script source (#738)', async () => {
  await boot({
    passages: {
      Start: encode(
        'Before <svg width="100" height="40"><style>.label { fill:red }</style>' +
          '<script type="application/json">{"invisible":true}</script>' +
          '<text class="label">Visible</text></svg> After',
      ),
    },
  });
  expect(await page.evaluate(() => Story.observe().text)).toBe(
    'Before Visible After',
  );
  expect(
    await page.locator('svg text').evaluate((el) => getComputedStyle(el).fill),
  ).toBe('rgb(255, 0, 0)');
});

it('preserves native disclosure and first-legend behavior after setup macros (#739)', async () => {
  await boot({
    passages: {
      Start: encode(
        '<details>{set _a = 1}<!-- setup -->{set _b = 2}<summary>Title</summary>Secret **clue**</details>' +
          '<fieldset disabled>{set _b = 1}<legend><button id="allowed">Allowed</button></legend>Choose **settings**.<button id="blocked">Blocked</button></fieldset>',
      ),
    },
  });
  const summary = page.locator('details > summary');
  expect(await summary.isVisible()).toBe(true);
  expect(await page.locator('details strong').isVisible()).toBe(false);
  await summary.click();
  expect(await page.locator('details strong').isVisible()).toBe(true);
  expect(await page.locator('fieldset > legend > #allowed').isEnabled()).toBe(
    true,
  );
  expect(await page.locator('#blocked').isDisabled()).toBe(true);
  expect(await page.locator('fieldset > p > strong').textContent()).toBe(
    'settings',
  );
});

it('keeps body macros in the paragraph after macro-produced native leading parts', async () => {
  await boot({
    passages: {
      Start: encode(
        '<details open>{set _a = 1}{if true}<summary>Title</summary>{/if}{print "Hello"} **world**</details>' +
          '<fieldset disabled>{set _b = 1}{if true}<legend><button id="allowed">Allowed</button></legend>{/if}{print "Choose"} **settings**.<button id="blocked">Blocked</button></fieldset>' +
          '<fieldset id="body-only">{set _c = 1}{print "Hello"} **world**</fieldset>',
      ),
    },
  });
  expect(await page.locator('details > summary').textContent()).toBe('Title');
  expect(await page.locator('details > p').textContent()).toBe('Hello world');
  expect(await page.locator('details > p > strong').textContent()).toBe(
    'world',
  );
  expect(await page.locator('fieldset > legend > #allowed').isEnabled()).toBe(
    true,
  );
  expect(await page.locator('#blocked').isDisabled()).toBe(true);
  expect(await page.locator('fieldset[disabled] > p').textContent()).toBe(
    'Choose settings.Blocked',
  );
  expect(await page.locator('#body-only > p').textContent()).toBe(
    'Hello world',
  );
});

it.each([
  ['plain HTML', '<button is="story-button" id="custom">Choose</button>'],
  [
    'mixed-case attribute',
    '<button IS="story-button" id="custom">Choose</button>',
  ],
  ['bound attribute', '<button is="{$kind}" id="custom">Choose</button>'],
  [
    'bound direct attribute',
    '<button is="story-button" id="custom" translate="{$lang}">Choose</button>',
  ],
  [
    'markdown output',
    '{raw **Probe** <button is="story-button" id="custom">Choose</button>}',
  ],
  [
    'markdown with direct attributes',
    '{raw **Probe** <button is="story-button" id="custom" translate="no">Choose</button>}',
  ],
  ['markdown with placeholders', '{custom-placeholder}'],
  [
    'macro body',
    '{if true}<button is="story-button" id="custom">Choose</button>{/if}',
  ],
  [
    'preformatted HTML',
    '<pre><button is="story-button" id="custom">Choose</button></pre>',
  ],
  [
    'SVG HTML integration point',
    '<svg><foreignObject width="200" height="100"><button is="story-button" id="custom">Choose</button></foreignObject></svg>',
  ],
  [
    'MathML HTML integration point',
    '<math><annotation-xml encoding="text/html"><button is="story-button" id="custom">Choose</button></annotation-xml></math>',
  ],
])('initializes customized built-ins in %s (#733)', async (_name, markup) => {
  await boot({
    passages: {
      Start: encode(markup),
      StoryVariables: '$n = 0\n$kind = "story-button"\n$lang = "yes"',
    },
    script: `Story.defineMacro({ name: 'raw', render: (props, ctx) =>
      ctx.renderNodes([{ type: 'text', value: props.rawArgs }]) });
    Story.defineMacro({ name: 'custom-placeholder', render: (props, ctx) =>
      ctx.renderNodes([
        { type: 'text', value: '<button is="' },
        { type: 'expression', expression: '$kind' },
        { type: 'text', value: '" id="custom">Choose</button>' }
      ]) });
    customElements.define('story-button', class extends HTMLButtonElement {
      static observedAttributes = ['is'];
      attributeChangedCallback() {
        this.dataset.isChanges = String(Number(this.dataset.isChanges || 0) + 1);
      }
      constructor() {
        super();
        this.addEventListener('click', () => Story.set('n', Number(Story.get('n')) + 1));
      }
    }, { extends: 'button' });`,
  });
  const button = page.locator('.passage #custom');
  await expect.poll(() => button.count()).toBe(1);
  expect(
    await button.evaluate(
      (el) => el instanceof customElements.get('story-button')!,
    ),
  ).toBe(true);
  expect(await button.getAttribute('is')).toBe('story-button');
  expect(await button.getAttribute('data-is-changes')).toBe('1');
  // Native click behavior also works in non-presentational MathML annotations.
  await button.evaluate((el) => (el as HTMLButtonElement).click());
  await expect.poll(() => page.evaluate(() => Story.get('n'))).toBe(1);
  if (markup.includes('{$lang}')) {
    await page.evaluate(() => Story.set('lang', 'no'));
    await expect.poll(() => button.getAttribute('translate')).toBe('no');
    expect(await button.getAttribute('data-is-changes')).toBe('1');
  }
  expect(await page.locator('.error').count()).toBe(0);
});

it.each([
  ['customized built-in', 'button', 'HTMLButtonElement'],
  ['autonomous custom element', 'story-probe', 'HTMLElement'],
] as const)(
  'preserves the is attribute on a %s with its own is property (#733)',
  async (_name, tag, base) => {
    await boot({
      passages: {
        Start: encode(`<${tag} is="story-probe" id="custom">Choose</${tag}>`),
      },
      script: `customElements.define('story-probe', class extends ${base} {
        is = 'component-owned';
        static observedAttributes = ['is'];
        attributeChangedCallback(name, oldValue, value) {
          this.dataset.configured = value;
        }
      }${tag === 'button' ? ", { extends: 'button' }" : ''});`,
    });
    const element = page.locator('.passage #custom');
    await expect.poll(() => element.count()).toBe(1);
    expect(
      await element.evaluate(
        (el) => el instanceof customElements.get('story-probe')!,
      ),
    ).toBe(true);
    expect(await element.getAttribute('is')).toBe('story-probe');
    expect(await element.getAttribute('data-configured')).toBe('story-probe');
    if (tag === 'story-probe') {
      expect(await element.evaluate((el) => Reflect.get(el, 'is'))).toBe(
        'component-owned',
      );
    }
    expect(await page.locator('.error').count()).toBe(0);
  },
);

it.each([
  ['back', 2, 'B', 1],
  ['back', 1, 'C', 2],
  ['forward', 2, 'B', 1],
  ['forward', 1, 'A', 0],
] as const)(
  'handles %s when beforenavigate lowers maxHistory to %s (#732)',
  async (action, limit, passage, n) => {
    await boot({
      passages: {
        A: 'A {$n}',
        B: 'B {$n}',
        C: 'C {$n}',
        StoryVariables: '$n = 0',
      },
    });
    await page.evaluate(
      async ({ action, limit }) => {
        Story.setTransition({ type: 'none' });
        Story.set('n', 1);
        Story.goto('B');
        await Story.waitForActions();
        Story.set('n', 2);
        Story.goto('C');
        await Story.waitForActions();
        if (action === 'forward') {
          Story.back();
          await Story.waitForActions();
          Story.back();
          await Story.waitForActions();
        }
        const off = Story.on('beforenavigate', () => {
          Story.config.maxHistory = limit;
        });
        Story[action]();
        off();
        await Story.waitForActions();
      },
      { action, limit },
    );
    expect(await page.evaluate(() => Story.passage)).toBe(passage);
    expect(await page.evaluate(() => Story.get('n'))).toBe(n);
    expect(await page.locator('.passage').textContent()).toBe(
      `${passage} ${n}`,
    );
    expect(await page.locator('.error').count()).toBe(0);
  },
);

it('preserves MathML text and attributes through macros and widgets (#708)', async () => {
  await boot({
    passages: {
      Start: encode(
        '<math display="block"><mi>x</mi><mo>+</mo><mn>1</mn>' +
          '{if true}<mo form="prefix">-</mo>{/if}' +
          '{operand}' +
          '<mtext><span title="html">**HTML**</span></mtext>' +
          '</math>',
      ),
      StoryInit: encode(
        '{widget "operand"}<mi mathvariant="bold">*x*</mi>{/widget}',
      ),
    },
  });
  const math = page.locator('.passage math');
  await expect.poll(() => math.count()).toBe(1);
  expect(await math.getAttribute('display')).toBe('block');
  expect(await math.locator('mo').allTextContents()).toEqual(['+', '-']);
  expect(await math.locator('mi').allTextContents()).toEqual(['x', '*x*']);
  expect(await math.locator('mi').last().getAttribute('mathvariant')).toBe(
    'bold',
  );
  expect(await math.locator('mo').last().getAttribute('form')).toBe('prefix');
  expect(await math.locator('mi p, mi em, mo ul, mn p').count()).toBe(0);
  expect(await math.locator('mtext span').getAttribute('title')).toBe('html');
  const namespaces = await math.evaluate((el) => ({
    math: el.namespaceURI,
    token: el.querySelector('mi')!.namespaceURI,
    html: el.querySelector('mtext span')!.namespaceURI,
  }));
  expect(namespaces).toEqual({
    math: 'http://www.w3.org/1998/Math/MathML',
    token: 'http://www.w3.org/1998/Math/MathML',
    html: 'http://www.w3.org/1999/xhtml',
  });
  expect(await page.locator('.error').count()).toBe(0);
});

it.each(['text/html', 'APPLICATION/XHTML+XML'])(
  'renders reactive HTML in MathML annotation-xml with encoding %s (#708)',
  async (encoding) => {
    await boot({
      passages: {
        Start: encode(
          `<math><annotation-xml encoding="${encoding}">` +
            '<div title="{$title}">{if true}**HTML**{/if}<input value="{$title}"></div>' +
            '</annotation-xml><annotation-xml encoding="application/xml"><mi>*x*</mi></annotation-xml></math>',
        ),
        StoryVariables: '$title = "first"',
      },
    });
    const html = page.locator('.passage annotation-xml div');
    await expect.poll(() => html.count()).toBe(1);
    expect(await html.evaluate((el) => el.namespaceURI)).toBe(
      'http://www.w3.org/1999/xhtml',
    );
    expect(await html.getAttribute('title')).toBe('first');
    expect(await html.locator('strong').textContent()).toBe('HTML');
    expect(await html.locator('input').inputValue()).toBe('first');
    await page.evaluate(async () => {
      Story.set('title', 'second');
      await Story.waitForActions();
    });
    expect(await html.getAttribute('title')).toBe('second');
    expect(await html.locator('input').inputValue()).toBe('second');
    expect(await page.locator('.passage annotation-xml mi').textContent()).toBe(
      '*x*',
    );
    expect(await page.locator('.error').count()).toBe(0);
  },
);

it('lets an asynchronous action wait for its rendered destination (#701)', async () => {
  await boot({
    passages: {
      Start: '{async-control}',
      Next: '{button "Ready"}Ready{/button}',
    },
    script: `Story.defineMacro({
      name: 'async-control',
      render(props, ctx) {
        const perform = async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
          Story.goto('Next');
          const controls = await Story.waitForActions({ includeRunningActions: false });
          window.finished = controls.some(action => action.label === 'Ready');
        };
        const id = ctx.useAction({ type: 'button', key: 'async', label: 'Async', perform });
        return ctx.h('button', { 'data-action': id, onClick: perform }, 'Async');
      },
    });`,
  });
  const observation = await page.evaluate(async () => {
    return Promise.race([
      Story.step('button:async'),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Action deadlocked')), 1000),
      ),
    ]);
  });
  expect(observation.passage).toBe('Next');
  expect(await page.evaluate(() => (window as any).finished)).toBe(true);
  // The outer default wait still completes after the action's render-only wait.
  expect(
    await page.evaluate(async () => (await Story.waitForActions()).length),
  ).toBeGreaterThan(0);
});

it.each([undefined, 'old-seed'])(
  'restores a reseeded history moment after reload from %s (#702)',
  async (seed) => {
    await boot({ passages: { Start: 'Start', Next: 'Next', End: 'End' } });
    await page.evaluate(async (seed) => {
      Story.setTransition({ type: 'none' });
      if (seed) Story.prng.init(seed, false);
      Story.goto('Next');
      await Story.waitForActions();
      Story.prng.init('reseed', false);
      Story.goto('End');
      await Story.waitForActions();
    }, seed);
    await page.reload();
    await page.waitForSelector('[data-passage="End"]');
    const result = await page.evaluate(async () => {
      Story.back();
      await Story.waitForActions();
      return {
        passage: Story.passage,
        seed: Story.prng.seed,
        enabled: Story.prng.isEnabled(),
      };
    });
    expect(result).toEqual({ passage: 'Next', seed: 'reseed', enabled: true });
  },
);

describe('HTML text-only elements (#703)', () => {
  it('keeps title and raw fallback bodies literal', async () => {
    await boot({
      passages: {
        Start: encode(
          '<title id="literal-title">Hello <b>world</b> &amp; rest</title>' +
            '<xmp id="literal-xmp">Hello <b>world</b> &amp; rest</xmp>' +
            '<iframe id="literal-frame">Hello <b>world</b> &amp; rest</iframe>',
        ),
      },
    });
    expect(await page.locator('#literal-title').textContent()).toBe(
      'Hello <b>world</b> & rest',
    );
    for (const id of ['literal-xmp', 'literal-frame']) {
      expect(await page.locator(`#${id}`).textContent()).toBe(
        'Hello <b>world</b> &amp; rest',
      );
      expect(await page.locator(`#${id} > *`).count()).toBe(0);
    }
  });

  it('boots scripts and styles with tag-shaped strings and preserves textarea defaults', async () => {
    await boot({
      passages: {
        Start: encode(
          '<script>window.tagSample = "<b>";</script>' +
            '<style>#sample::after { content: "<b> &amp;"; }</style>' +
            '<div id="sample">Sample</div>' +
            '<textarea id="literal">Hello <b>world</b> &amp; rest</textarea>' +
            '<textarea id="active">{print "<i>"}<!-- literal --></textarea>',
        ),
      },
    });
    expect(await page.evaluate(() => (window as any).tagSample)).toBe('<b>');
    expect(
      await page.evaluate(
        () =>
          getComputedStyle(document.querySelector('#sample')!, '::after')
            .content,
      ),
    ).toBe('"<b> &amp;"');
    expect(await page.locator('#literal').inputValue()).toBe(
      'Hello <b>world</b> & rest',
    );
    expect(await page.locator('#literal > *').count()).toBe(0);
    expect(await page.locator('#active').inputValue()).toBe(
      '<i><!-- literal -->',
    );
  });
});

describe('HTML in markdown output is parsed inertly', () => {
  /**
   * Passage markup parses every tag itself, so raw HTML reaches micromark's
   * output from text nodes a custom macro renders: `{raw …}` renders its
   * arguments as such a text node.
   */
  const RAW_MACRO = `
    Story.defineMacro({ name: 'raw', render: (props, ctx) =>
      ctx.renderNodes([{ type: 'text', value: props.rawArgs }]) });`;

  it('constructs a custom element only when it is rendered', async () => {
    await boot({
      passages: { Start: encode('{raw **Probe** <x-probe a.b>}') },
      script: `${RAW_MACRO}
        window.constructed = 0;
        customElements.define('x-probe', class extends HTMLElement {
          constructor() { super(); window.constructed++; }
        });`,
    });
    await page.waitForSelector('x-probe', { state: 'attached' });
    const { constructed, rendered } = await page.evaluate(() => ({
      constructed: (window as unknown as { constructed: number }).constructed,
      rendered: document.querySelectorAll('x-probe').length,
    }));
    expect(rendered).toBe(1);
    expect(constructed).toBe(rendered);
  });

  it('runs an inline handler only on the rendered element', async () => {
    await boot({
      passages: {
        Start: encode(
          '{raw **Probe** <img src="data:," a.b onerror="seen(this)">}',
        ),
      },
      script: `${RAW_MACRO}
        window.runs = { live: 0, detached: 0 };
        window.seen = (el) => el.isConnected ? runs.live++ : runs.detached++;`,
    });
    await page.waitForFunction(
      () => (window as unknown as { runs: { live: number } }).runs.live > 0,
    );
    const runs = await page.evaluate(
      () => (window as unknown as { runs: unknown }).runs,
    );
    expect(runs).toEqual({ live: 1, detached: 0 });
  });
});

describe('passage data', () => {
  it.each([false, true])(
    'executes inline script text with nobr=%s and keeps snapshots inert (#664)',
    async (nobr) => {
      const code =
        '\nwindow.inlineRuns = (window.inlineRuns || 0) + 1;\nwindow.literal = "&amp;lt;";\n';
      await boot({
        passages: {
          Start: encode(
            `<div><script id="inline">${code}</script>Hi</div>[[Next]]`,
          ),
          Next: 'Next',
        },
        script: `Story.setNobr(${nobr});`,
      });
      expect(
        await page
          .locator('#inline')
          .evaluate((el) => (el as HTMLScriptElement).text),
      ).toBe(code);
      expect(
        await page.evaluate(() => {
          const w = window as unknown as {
            inlineRuns: number;
            literal: string;
          };
          return [w.inlineRuns, w.literal];
        }),
      ).toEqual([1, '&amp;lt;']);
      await page.evaluate(() => {
        Story.setTransition({ type: 'crossfade', duration: 5000 });
        Story.goto('Next');
      });
      await page.locator('.passage-snapshot').waitFor();
      expect(
        await page.evaluate(
          () => (window as unknown as { inlineRuns: number }).inlineRuns,
        ),
      ).toBe(1);
      expect(
        await page.locator('.passage-snapshot script').getAttribute('type'),
      ).not.toBeNull();
    },
  );

  it.each(['listbox', 'cycle'])(
    'boots and edits the surviving option consumer after replacing %s (#665)',
    async (replaced) => {
      const surviving = replaced === 'cycle' ? 'listbox' : 'cycle';
      await boot({
        passages: {
          Start: encode(
            `{${surviving} $weapon}{option "Sword"}{option "Bow"}{/${surviving}}`,
          ),
          StoryVariables: '$weapon = "Sword"',
        },
        script: `Story.defineMacro({ name:'${replaced}', block:true, render(){ return null; } });`,
      });
      if (surviving === 'cycle')
        await page.getByRole('button', { name: 'Sword' }).click();
      else await page.locator('select').selectOption('Bow');
      expect(await page.evaluate(() => Story.get('weapon'))).toBe('Bow');
      expect(await page.locator('.error').count()).toBe(0);
    },
  );

  it('boots escaped members and computed targets and deletes a computed unset receiver (#666, #668, #669)', async () => {
    await boot({
      passages: {
        Start: encode(
          String.raw`{computed $\u0078 = 42}<span id="computed">{$x}</span><span id="length">{print $s.len\u0067th}</span>{unset $items[$idx]}<span id="items">{print $items.join(",")}</span>`,
        ),
        StoryVariables: '$x = 0\n$s = "abc"\n$items = ["one", "two"]\n$idx = 0',
      },
    });
    expect(await page.locator('#computed').textContent()).toBe('42');
    expect(await page.locator('#length').textContent()).toBe('3');
    expect(await page.locator('#items').textContent()).toBe(',two');
    expect(await page.locator('.error').count()).toBe(0);
  });

  /**
   * The value of `attribute` on the element with `id` in the passage shown.
   * Not encoded, the passage data holds such an element too.
   */
  const attributeOf = (id: string, attribute: string) =>
    page.getAttribute(`[data-passage] #${id}`, attribute, { timeout: 2000 });

  it('reads a no-break space as U+00A0', async () => {
    await boot({
      passages: {
        Start: encode(
          '{set _s = "a b"}<span id="n">{print _s === "a\\u00A0b"}</span>',
        ),
      },
    });
    expect(await page.textContent('[data-passage] #n')).toBe('true');
  });

  it('keeps quotes in attribute values of HTML that is not encoded', async () => {
    await boot({
      passages: {
        // As a compiler that doesn't HTML-escape passage text writes it
        Start:
          `<i id="a" title='say "hi"'>a</i>` +
          `<i id="b" title="it's &quot;x&quot;">b</i>` +
          `<i id="c" title="{print 'p' + &quot;q&quot;} it's">c</i>`,
      },
    });
    expect(await attributeOf('a', 'title')).toBe('say "hi"');
    expect(await attributeOf('b', 'title')).toBe(`it's "x"`);
    expect(await attributeOf('c', 'title')).toBe(`pq it's`);
  });

  it('keeps literal entities in text and attributes as written (#526)', async () => {
    await boot({
      passages: {
        // The browser's parse gives title and text the string `&lt;`
        Start: '<span id="example" title="&amp;lt;">&amp;lt;</span>',
      },
    });
    expect(await page.textContent('[data-passage] #example')).toBe('&lt;');
    expect(await attributeOf('example', 'title')).toBe('&lt;');
  });

  it('keeps escaped markup lookalikes as text, and bare ampersands (#526)', async () => {
    await boot({
      passages: {
        Start:
          '<p id="a">&lt;b&gt;x&lt;/b&gt; &amp;amp; Tom &amp; Jerry</p>' +
          '<i id="c" title="&amp;quot; &amp; {print 1 + 1}">c</i>',
      },
    });
    expect(await page.textContent('[data-passage] #a')).toBe(
      '<b>x</b> &amp; Tom & Jerry',
    );
    expect(await page.locator('[data-passage] #a b').count()).toBe(0);
    expect(await attributeOf('c', 'title')).toBe('&quot; & 2');
  });

  it('leaves the text of a style element as written (#526)', async () => {
    await boot({
      passages: {
        Start:
          '<style>#s::after { content: "&amp;lt;" }</style><b id="s">s</b>',
      },
    });
    const content = await page.evaluate(
      () => getComputedStyle(document.querySelector('#s')!, '::after').content,
    );
    expect(content).toBe('"&amp;lt;"');
  });

  it('keeps literal entities in preformatted, SVG and raw-text elements (#526)', async () => {
    await boot({
      passages: {
        Start:
          '<pre id="p">&amp;lt; &amp; &lt;</pre>' +
          '<textarea id="t">&amp;lt; &amp; &lt;</textarea>' +
          '<svg><text id="v">&amp;lt; &amp; &lt;</text></svg>' +
          '<script id="s">a &amp;lt; b && c</script>' +
          '<iframe id="f">&amp;lt; &amp;</iframe>',
      },
    });
    const text = (id: string) =>
      page.evaluate(
        (sel) => document.querySelector(`[data-passage] #${sel}`)!.textContent,
        id,
      );
    expect(await text('p')).toBe('&lt; & <');
    expect(await text('t')).toBe('&lt; & <');
    expect(await text('v')).toBe('&lt; & <');
    expect(await text('s')).toBe('a &amp;lt; b && c');
    expect(await text('f')).toBe('&amp;lt; &amp;');
  });

  it('keeps the arguments of macros in text as written (#526)', async () => {
    await boot({
      passages: {
        Start: '<p id="m">{if 2 < 3 && 3 > 2}yes{/if}</p>',
      },
    });
    expect(await page.textContent('[data-passage] #m')).toBe('yes');
  });
});

describe('native form defaults and edits (#528)', () => {
  it('restores the passage defaults on reset', async () => {
    await boot({
      passages: {
        Start:
          '<form><input id="text" value="Guest"><input id="check" type="checkbox" checked><button id="reset" type="reset">Reset</button></form>',
      },
    });
    expect(
      await page.evaluate(() => {
        const text = document.querySelector<HTMLInputElement>('#text')!;
        const check = document.querySelector<HTMLInputElement>('#check')!;
        return [text.defaultValue, text.value, check.defaultChecked];
      }),
    ).toEqual(['Guest', 'Guest', true]);
    await page.fill('#text', 'Alice');
    await page.uncheck('#check');
    await page.click('#reset');
    expect(await page.inputValue('#text')).toBe('Guest');
    expect(await page.isChecked('#check')).toBe(true);
  });

  it('keeps the reader edits after the store updates', async () => {
    await boot({
      passages: {
        Start:
          `<input id="text" value="Guest" oninput="Story.set('typed', this.value)">` +
          `<input id="check" type="checkbox" checked onchange="Story.set('flag', this.checked)">` +
          '<span id="out">{$typed}|{$flag}</span>',
        StoryVariables: '$typed = ""\n$flag = true',
      },
    });
    await page.fill('#text', 'Alice');
    await page.uncheck('#check');
    await page.waitForFunction(
      () => document.querySelector('#out')?.textContent === 'Alice|false',
    );
    expect(await page.inputValue('#text')).toBe('Alice');
    expect(await page.isChecked('#check')).toBe(false);
  });

  it('keeps an interpolated value bound to its variable', async () => {
    await boot({
      passages: {
        Start:
          '<input id="text" value="{$name}"><button id="b" onclick="Story.set(\'name\', \'Bob\')">Go</button>',
        StoryVariables: '$name = "Ann"',
      },
    });
    expect(await page.inputValue('#text')).toBe('Ann');
    await page.fill('#text', 'typed');
    await page.click('#b');
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('#text')!.value === 'Bob',
    );
  });
});

it.each([
  ['empty braces', '{}', '{}'],
  ['escaped braces', String.raw`\{literal\}`, '{literal}'],
  ['opening brace', '{', '{'],
  ['closing brace', '}', '}'],
  ['encoded binding lookalike', '&#123;$name}', '{$name}'],
])(
  'preserves native defaults and reader edits for %s (#818)',
  async (_kind, source, value) => {
    await boot({
      passages: {
        Start: encode(
          `<form><input id="literal" value="${source}"><button type="reset">Reset</button></form>`,
        ),
        StoryVariables: '$name = "Ann"',
      },
    });
    const input = page.locator('#literal');
    expect(await input.inputValue()).toBe(value);
    expect(
      await input.evaluate((el: HTMLInputElement) => el.defaultValue),
    ).toBe(value);
    await input.fill('Reader edit');
    await page.evaluate(async () => {
      Story.set('name', 'Bob');
      await Story.waitForActions();
    });
    expect(await input.inputValue()).toBe('Reader edit');
    await page.click('button[type="reset"]');
    expect(await input.inputValue()).toBe(value);
  },
);

it.each(['ENCODING', 'EnCoDiNg'])(
  'normalizes MathML attributes and %s integration points (#822)',
  async (encoding) => {
    await boot({
      passages: {
        Start: encode(
          `<math DISPLAY="block"><mi MATHVARIANT="bold" DEFINITIONURL="https://example.test/term">x</mi></math><math><annotation-xml ${encoding}="{$encoding}"><input id="math-input" value="hello"></annotation-xml></math>`,
        ),
        StoryVariables: '$encoding = "text/html"',
      },
    });
    expect(await page.locator('math').first().getAttribute('display')).toBe(
      'block',
    );
    expect(await page.locator('mi').getAttribute('mathvariant')).toBe('bold');
    expect(await page.locator('mi').getAttribute('definitionURL')).toBe(
      'https://example.test/term',
    );
    expect(
      await page
        .locator('#math-input')
        .evaluate((el) => el instanceof HTMLInputElement),
    ).toBe(true);
    // MathML annotations are non-presentational; exercise the native input API.
    expect(
      await page.locator('#math-input').evaluate((el: HTMLInputElement) => {
        el.value = 'Reader edit';
        el.setSelectionRange(1, 3);
        return [el.value, el.selectionStart, el.selectionEnd];
      }),
    ).toEqual(['Reader edit', 1, 3]);
    await page.evaluate(async () => {
      Story.set('encoding', 'application/xhtml+xml');
      await Story.waitForActions();
    });
    expect(await page.locator('annotation-xml').getAttribute('encoding')).toBe(
      'application/xhtml+xml',
    );
    expect(
      await page.locator('#math-input').evaluate((el) => el.namespaceURI),
    ).toBe('http://www.w3.org/1999/xhtml');
    expect(await page.locator('.error').count()).toBe(0);
  },
);
