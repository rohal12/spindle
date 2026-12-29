import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'node:fs';
import { storyHtml } from '../headless/story-html';
import type { StoryAPI } from '../../types/index';
declare const Story: StoryAPI;

let browser: Browser;
let page: Page;
let template: string;

beforeAll(async () => {
  const format = readFileSync('dist/format.js', 'utf8');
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

async function boot(passages: Record<string, string>, head = '') {
  const html = storyHtml({ StoryVariables: '', ...passages });
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  const document = template
    .replace('</head>', () => head + '</head>')
    .replace('{{STORY_NAME}}', 'Review regressions')
    .replace('{{STORY_DATA}}', () => data);
  const url = 'http://spindle.test/review.html';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: document }),
  );
  await page.goto(url);
  await page.waitForSelector('.passage');
  await page.evaluate(() => Story.waitForActions());
}

it('omits parsed widget comments from labels, tooltips and observations (#807)', async () => {
  await boot({
    StoryVariables: '$literal = "<" + "!-- literal --" + ">"',
    StoryInit: [
      '{widget "caption"}Hello <!-- secret answer --> world{/widget}',
      '{widget "inner"}{@children}{/widget}',
      '{widget "outer"}{inner}{@children}{/inner}{/widget}',
      '{widget "forwarded"}{outer}Forward <!-- hidden --> children{/outer}{/widget}',
      '{widget "literal"}{$literal}{/widget}',
    ].join('\n'),
    Start: [
      '{caption}',
      '{button "{caption}"}{/button}',
      '<span id="tip" title="{caption}">Hover</span>',
      '{button "{forwarded}"}{/button}',
      '{button "{literal}"}{/button}',
    ].join('\n'),
  });
  expect(await page.locator('#tip').getAttribute('title')).toBe('Hello  world');
  expect(await page.locator('.passage button').allTextContents()).toEqual([
    'Hello  world',
    'Forward  children',
    '<!-- literal -->',
  ]);
  const observation = await page.evaluate(() => Story.observe());
  expect(observation.actions.map((action) => action.label)).toEqual([
    'Hello  world',
    'Forward  children',
    '<!-- literal -->',
  ]);
  expect(observation.text).not.toMatch(/secret answer|hidden/);
  expect(observation.errors).toEqual([]);
});

it('normalizes uppercase and mixed-case HTML and MathML like native parsing (#787)', async () => {
  const source =
    '<FORM><INPUT id="text" value="Text"><BuTtOn id="button" type="button">Go</BuTtOn></FORM>' +
    '<MATH id="math"><MI>x</MI><MO>+</MO><MN>1</MN><ANNOTATION-XML encoding="text/html"><INPUT id="annotation"></ANNOTATION-XML></MATH>' +
    '<SVG><foreignObject><BUTTON id="foreign" type="button">Foreign</BUTTON></foreignObject></SVG>';
  await boot({ Start: source });
  const result = await page.evaluate((source) => {
    const native = document.createElement('template');
    native.innerHTML = source;
    const summarize = (root: ParentNode) =>
      Array.from(
        root.querySelectorAll(
          'form, input, button, math, mi, mo, mn, annotation-xml, svg, foreignObject',
        ),
        (el) => ({
          name: el.localName,
          namespace: el.namespaceURI,
          type: el.constructor.name,
        }),
      );
    return {
      actual: summarize(document.querySelector('.passage')!),
      expected: summarize(native.content),
    };
  }, source);
  expect(result.actual).toEqual(result.expected);
  await page.locator('#text').fill('Edited');
  await page.locator('#button').click();
  expect(await page.locator('#text').inputValue()).toBe('Edited');
});

const defaults = {
  name: 'Alice',
  number: 12,
  notes: 'Initial notes',
  flag: true,
  choice: 'Blue',
  radio: 'two',
  empty: '',
};
const edited = {
  name: 'Bob',
  number: 7,
  notes: 'New notes',
  flag: false,
  choice: 'Red',
  radio: 'one',
  empty: 'one',
};

async function bootForm() {
  await boot({
    StoryVariables: Object.entries({ ...defaults, unrelated: 0 })
      .map(([name, value]) => `$${name} = ${JSON.stringify(value)}`)
      .join('\n'),
    Start:
      '<form id="controls">' +
      '{#text textbox $name}{#number numberbox $number}{#notes textarea $notes}{#check checkbox $flag}' +
      '{#list listbox $choice}{option "Red"}{option "Blue"}{/listbox}' +
      '{#one radiobutton $radio "one"}{#two radiobutton $radio "two"}' +
      '{#empty-one radiobutton $empty "one"}{#empty-two radiobutton $empty "two"}' +
      '<input id="native" value="Native"><button type="reset" id="reset-button">Reset</button></form>',
  });
}

async function editForm() {
  await page.locator('#text').fill('Bob');
  await page.locator('#number').fill('7');
  await page.locator('#notes').fill('New notes');
  await page.locator('#check input').uncheck();
  await page.locator('#list').selectOption('Red');
  await page.locator('#one input').check();
  await page.locator('#empty-one input').check();
  await page.locator('#native').fill('Changed');
  await page.evaluate(() => Story.waitForActions());
}

async function values() {
  return page.evaluate(
    (keys) => Object.fromEntries(keys.map((key) => [key, Story.get(key)])),
    Object.keys(defaults),
  );
}

it.each(['button', 'script'])(
  'resets a textbox after its native form owner changes without a render (%s, #1038)',
  async (method) => {
    await boot({
      StoryVariables: '$name = "Alice"',
      Start:
        '{#name textbox $name}<form id="first"><input name="elements">' +
        '<input name="addEventListener"><input name="removeEventListener">' +
        '<button type="reset">First reset</button></form>',
    });
    const field = page.locator('#name');
    await field.fill('Bob');
    await field.evaluate((input) => input.setAttribute('form', 'first'));
    if (method === 'script') {
      await page
        .locator('#first')
        .evaluate((form: HTMLFormElement) => form.reset());
    } else {
      await page.getByRole('button', { name: 'First reset' }).click();
    }
    await expect
      .poll(() => page.evaluate(() => Story.get('name')))
      .toBe('Alice');

    await field.fill('Carol');
    await field.evaluate((input) => {
      input.setAttribute('form', 'second');
      document
        .querySelector('#first')!
        .insertAdjacentHTML(
          'afterend',
          '<form id="second"><button type="reset">Second reset</button></form>',
        );
    });
    await page.getByRole('button', { name: 'First reset' }).click();
    expect(await field.inputValue()).toBe('Carol');
    await page.getByRole('button', { name: 'Second reset' }).click();
    await expect
      .poll(() => page.evaluate(() => Story.get('name')))
      .toBe('Alice');
    expect(await field.inputValue()).toBe('Alice');
  },
);

it('follows a textbox moved between native forms and shadow roots (#1045)', async () => {
  await boot({
    StoryVariables: '$name = "Alice"',
    StoryInit: `{do}
      const host = document.createElement('div');
      host.id = 'first-root';
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<form><button type="reset">Reset</button></form>';
      document.body.append(host);
    {/do}`,
    Start:
      '<form>{#name textbox $name}</form><div id="second-root"></div><div id="closed-root"></div>',
  });
  const field = page.locator('#name');
  for (const host of ['#first-root', '#second-root']) {
    await field.fill('Bob');
    await field.evaluate((input, selector) => {
      const host = document.querySelector(selector)!;
      const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
      if (!root.firstChild)
        root.innerHTML = '<form><button type="reset">Reset</button></form>';
      root.querySelector('form')!.append(input);
    }, host);
    await page.locator(host).getByRole('button', { name: 'Reset' }).click();
    await expect
      .poll(() => page.evaluate(() => Story.get('name')))
      .toBe('Alice');
    expect(await field.inputValue()).toBe('Alice');
  }
  await field.fill('Carol');
  const value = await field.evaluate(async (input: HTMLInputElement) => {
    const root = document
      .querySelector('#closed-root')!
      .attachShadow({ mode: 'closed' });
    root.innerHTML = '<form><button type="reset">Reset</button></form>';
    root.querySelector('form')!.append(input);
    root
      .querySelector('button')!
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    input.value = 'Later edit';
    await Story.waitForActions();
    return Story.get('name');
  });
  expect(value).toBe('Alice');
});

it('captures a reset dispatched immediately after a move into a StoryInit shadow root (#1045)', async () => {
  await boot({
    StoryVariables: '$name = "Alice"',
    StoryInit: `{do}
      const host = document.createElement('div');
      host.id = 'reset-host';
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<form><button type="reset">Reset</button></form>';
      document.body.append(host);
    {/do}`,
    Start: '<form>{#name textbox $name}</form>',
  });
  const field = page.locator('#name');
  await field.fill('Bob');
  const values = await field.evaluate(async (input: HTMLInputElement) => {
    const form = document
      .querySelector('#reset-host')!
      .shadowRoot!.querySelector('form')!;
    form.append(input);
    form
      .querySelector('button')!
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    const reset = input.value;
    input.value = 'Later edit';
    await Story.waitForActions();
    return [reset, Story.get('name')];
  });
  expect(values).toEqual(['Alice', 'Alice']);
});

it('captures a dispatched reset click when a bound control is named reset (#1046)', async () => {
  await boot({
    StoryVariables: '$name = "Alice"',
    Start:
      '<form>{#name textbox $name}<button type="reset">Reset</button></form>',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const field = page.locator('#name');
  await field.fill('Bob');
  const values = await field.evaluate(async (input: HTMLInputElement) => {
    input.name = 'reset';
    input
      .form!.querySelector('button')!
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    const reset = input.value;
    input.value = 'Later edit';
    await Story.waitForActions();
    return [reset, Story.get('name')];
  });
  expect(values).toEqual(['Alice', 'Alice']);
  expect(errors).toEqual([]);
});

it('types rebound quick-save and quick-load keys in text editors (#1048)', async () => {
  await boot({
    StoryVariables: '$name = ""',
    Start:
      '{#name textbox $name}<div contenteditable="true"><span id="editable">Edit</span></div>',
  });
  await page.evaluate(() => {
    Story.config.quickSaveKey = 's';
    Story.config.quickLoadKey = 'l';
  });
  const field = page.locator('#name');
  await field.press('s');
  expect(await field.inputValue()).toBe('s');
  expect(await page.evaluate(() => Story.hasSave())).toBe(false);
  await page.evaluate(() => Story.recordMoment());
  await field.blur();
  await page.keyboard.press('s');
  await expect.poll(() => page.evaluate(() => Story.hasSave())).toBe(true);
  await field.press('End');
  await field.press('l');
  expect(await field.inputValue()).toBe('sl');
  expect(await page.evaluate(() => Story.get('name'))).toBe('sl');
  const editor = page.locator('[contenteditable]');
  await editor.press('End');
  await editor.press('l');
  expect(await editor.textContent()).toBe('Editl');
  expect(await page.evaluate(() => Story.get('name'))).toBe('sl');
  await editor.blur();
  await page.keyboard.press('l');
  await expect.poll(() => page.evaluate(() => Story.get('name'))).toBe('s');
});

it('types rebound shortcuts in an editor inside a closed shadow root (#1048)', async () => {
  await boot({ Start: 'Ready<div id="editor-host"></div>' });
  await page.evaluate(() => {
    Story.config.quickSaveKey = 's';
    Story.config.quickLoadKey = 'l';
    const root = document
      .querySelector('#editor-host')!
      .attachShadow({ mode: 'closed' });
    const editor = document.createElement('textarea');
    root.append(editor);
    editor.addEventListener('input', () => {
      root.host.setAttribute('data-value', editor.value);
    });
    editor.focus();
  });
  await page.keyboard.press('s');
  await page.keyboard.press('l');
  expect(await page.locator('#editor-host').getAttribute('data-value')).toBe(
    'sl',
  );
  expect(await page.evaluate(() => Story.hasSave())).toBe(false);
});

it('keeps select type-ahead when printable shortcuts are rebound (#1111)', async () => {
  await boot({
    StoryVariables: '$fruit = "Apple"',
    Start: [
      '{#fruit listbox $fruit}{option "Apple"}{option "Banana"}{/listbox}',
      '<select id="raw"><option>Apple</option><option>Cherry</option></select>',
    ].join('\n'),
  });
  await page.evaluate(async () => {
    await Story.save();
    Story.config.quickSaveKey = 'b';
    Story.config.quickLoadKey = 'c';
    Story.on('beforesave', () => (document.body.dataset.saved = 'true'));
    Story.on('beforeload', () => (document.body.dataset.loaded = 'true'));
  });
  await page.locator('#fruit').press('b');
  await expect
    .poll(() => page.evaluate(() => Story.get('fruit')))
    .toBe('Banana');
  await page.locator('#raw').press('c');
  expect(await page.locator('#raw').inputValue()).toBe('Cherry');
  expect(await page.locator('body').getAttribute('data-saved')).toBeNull();
  expect(await page.locator('body').getAttribute('data-loaded')).toBeNull();
});

it('preserves select navigation while unrelated save shortcuts still work (#1133)', async () => {
  await boot({
    Start:
      '<select id="flavor" size="2"><option selected>Vanilla</option><option>Chocolate</option></select>',
  });
  await page.evaluate(async () => {
    await Story.save();
    Story.config.quickSaveKey = 'ArrowDown';
    Story.config.quickLoadKey = 'ArrowUp';
    Story.on('beforesave', () => (document.body.dataset.saved = 'true'));
    Story.on('beforeload', () => (document.body.dataset.loaded = 'true'));
  });
  const select = page.locator('#flavor');
  await select.press('ArrowDown');
  expect(await select.inputValue()).toBe('Chocolate');
  await select.press('ArrowUp');
  expect(await select.inputValue()).toBe('Vanilla');
  expect(await page.locator('body').getAttribute('data-saved')).toBeNull();
  expect(await page.locator('body').getAttribute('data-loaded')).toBeNull();
  await page.evaluate(() => {
    Story.config.quickSaveKey = 'F6';
  });
  await select.press('F6');
  expect(await page.locator('body').getAttribute('data-saved')).toBe('true');
});

it('preserves native range and checkbox keys when save shortcuts overlap (#1140)', async () => {
  await boot({
    Start: '<input type="range" value="5" max="10"><input type="checkbox">',
  });
  await page.evaluate(async () => {
    await Story.save();
    Story.config.quickSaveKey = 'ArrowRight';
    Story.config.quickLoadKey = ' ';
    Story.on('beforesave', () => (document.body.dataset.saved = 'true'));
    Story.on('beforeload', () => (document.body.dataset.loaded = 'true'));
  });
  const range = page.locator('input[type="range"]');
  await range.press('ArrowRight');
  expect(await range.inputValue()).toBe('6');
  const checkbox = page.locator('input[type="checkbox"]');
  await checkbox.press('Space');
  expect(await checkbox.isChecked()).toBe(true);
  expect(await page.locator('body').getAttribute('data-saved')).toBeNull();
  expect(await page.locator('body').getAttribute('data-loaded')).toBeNull();
  await page.evaluate(() => {
    Story.config.quickSaveKey = 'F6';
  });
  await range.press('F6');
  expect(await page.locator('body').getAttribute('data-saved')).toBe('true');
});

it('leaves browser modifier shortcuts available when quick keys are rebound (#1147)', async () => {
  await boot({
    Start: '<p>Start</p>[[Later]]',
    Later: '<p>Later</p>',
  });
  await page.evaluate(() => {
    Story.config.quickSaveKey = 's';
    Story.config.quickLoadKey = 'f';
    Story.on('beforesave', () => (document.body.dataset.saved = 'true'));
    window.addEventListener('keydown', (event) => {
      document.body.dataset.prevented = String(event.defaultPrevented);
    });
  });
  await page.keyboard.press('s');
  await expect.poll(() => page.evaluate(() => Story.hasSave())).toBe(true);
  await page.evaluate(() => {
    delete document.body.dataset.saved;
  });
  await page.getByRole('link', { name: 'Later' }).click();
  await expect.poll(() => page.locator('.passage').textContent()).toBe('Later');
  for (const modifier of ['Control', 'Meta', 'Alt']) {
    for (const key of ['s', 'f']) {
      await page.keyboard.press(`${modifier}+${key}`);
      expect(await page.locator('body').getAttribute('data-prevented')).toBe(
        'false',
      );
    }
  }
  expect(await page.locator('body').getAttribute('data-saved')).toBeNull();
  expect(await page.locator('.passage').textContent()).toContain('Later');
  await page.keyboard.press('f');
  await expect
    .poll(() => page.locator('.passage').textContent())
    .toContain('Start');
});

it('preserves shortcut keystrokes in a closed editor attached by a head script (#1052)', async () => {
  await boot(
    { Start: 'Ready' },
    `<script>
    const host = document.createElement('div');
    host.id = 'early-editor';
    const editor = document.createElement('input');
    host.attachShadow({ mode: 'closed' }).append(editor);
    editor.addEventListener('input', () => host.dataset.value = editor.value);
    document.addEventListener('DOMContentLoaded', () => document.body.append(host));
    host.addEventListener('click', () => editor.focus());
  </script>`,
  );
  await page.evaluate(() => {
    Story.config.quickSaveKey = 's';
    Story.config.quickLoadKey = 'l';
    document.getElementById('early-editor')!.click();
  });
  await page.keyboard.press('s');
  await page.keyboard.press('l');
  expect(await page.locator('#early-editor').getAttribute('data-value')).toBe(
    'sl',
  );
  expect(await page.evaluate(() => Story.hasSave())).toBe(false);
});

it('restores radio and textbox bindings when a field shadows form.elements (#1055)', async () => {
  await boot({
    StoryVariables: '$choice = "one"\n$name = "Alice"',
    Start:
      '<form><input name="elements">{radiobutton $choice "one" "One"}' +
      '{radiobutton $choice "two" "Two"}{#name textbox $name}</form>',
  });
  await page.getByRole('radio', { name: 'Two' }).check();
  await page.locator('#name').fill('Bob');
  const values = await page.evaluate(async () => {
    const before = [Story.get('choice'), Story.get('name')];
    document.querySelector('form')!.reset();
    await Story.waitForActions();
    return [before, [Story.get('choice'), Story.get('name')]];
  });
  expect(values).toEqual([
    ['two', 'Bob'],
    ['one', 'Alice'],
  ]);
  expect(await page.getByRole('radio', { name: 'One' }).isChecked()).toBe(true);
  expect(await page.locator('#name').inputValue()).toBe('Alice');
});

it('observes closed shadow text and only offers rendered light DOM actions (#1057)', async () => {
  await boot({
    Start:
      '<div id="host">{button "Hidden action"}{/button}' +
      '<span slot="shown">Slotted text {button "Slotted action"}{/button}</span></div>',
  });
  const observations = await page.evaluate(() => {
    const host = document.querySelector('#host')!;
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<div>Shadow text</div>';
    const withoutSlot = Story.observe();
    const slot = document.createElement('slot');
    slot.name = 'shown';
    slot.textContent = 'Fallback';
    root.append(slot);
    return [withoutSlot, Story.observe()];
  });
  expect(observations[0]?.text).toBe('Shadow text');
  expect(observations[0]?.actions).toEqual([]);
  expect(observations[1]?.text).toContain('Slotted text');
  expect(observations[1]?.text).not.toMatch(/Fallback|Hidden action/);
  expect(observations[1]?.actions.map(({ label }) => label)).toEqual([
    'Slotted action',
  ]);
});

it('moves modal focus through controls in a closed shadow root (#1057)', async () => {
  await boot({
    Start: 'Ready',
    Popup: '<div id="host"></div><button>After</button>',
  });
  await page.evaluate(() => void Story.openDialog('Popup'));
  const host = page.locator('#host');
  await host.evaluate((element) => {
    const root = element.attachShadow({ mode: 'closed' });
    root.innerHTML = '<button>First</button><button>Second</button>';
    root.addEventListener('focusin', (event) => {
      element.setAttribute(
        'data-focused',
        (event.target as Element).textContent!,
      );
    });
    root.querySelector('button')!.focus();
  });
  await page.keyboard.press('Tab');
  expect(await host.getAttribute('data-focused')).toBe('Second');
  await page.keyboard.press('Tab');
  expect(
    await page
      .getByRole('button', { name: 'After' })
      .evaluate((button) => button === document.activeElement),
  ).toBe(true);
});

it('updates automatic dialog labels when headings become hidden or visible (#1054)', async () => {
  await boot({
    Start: 'Ready',
    Popup:
      '<h2 id="first" hidden>First heading</h2>' +
      '<div id="second"><h2>Second heading</h2></div>',
  });
  await page.addStyleTag({
    content: 'body.alternate #first { display: none; }',
  });
  await page.evaluate(() => void Story.openDialog('Popup'));
  await page
    .getByRole('dialog', { name: 'Second heading', exact: true })
    .waitFor();
  await page
    .locator('#first')
    .evaluate((heading) => heading.removeAttribute('hidden'));
  await page
    .getByRole('dialog', { name: 'First heading', exact: true })
    .waitFor();
  expect(
    await page.evaluate(async () => {
      document.body.classList.add('alternate');
      await Promise.resolve();
      return document
        .querySelector('[role="dialog"]')
        ?.getAttribute('aria-labelledby');
    }),
  ).not.toBe('first');
  await page
    .getByRole('dialog', { name: 'Second heading', exact: true })
    .waitFor();
  await page.evaluate(() => {
    document.querySelector('#first')!.setAttribute('hidden', '');
    document.querySelector('#second')!.setAttribute('style', 'display: none');
  });
  await page.getByRole('dialog', { name: 'Popup', exact: true }).waitFor();
});

it('refreshes a dialog name after a native checkbox changes heading visibility (#1062)', async () => {
  await boot(
    {
      Start: '{dialog "Open"}Popup{/dialog}',
      Popup:
        '<input id="toggle" type="checkbox"><h2>First heading</h2>' +
        '<h2 id="second">Second heading</h2>',
    },
    `<style>
    #second { display: none; }
    .dialog-body:has(#toggle:checked) h2:first-of-type { display: none; }
    .dialog-body:has(#toggle:checked) #second { display: block; }
  </style>`,
  );
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('dialog', { name: 'First heading' }).waitFor();
  await page.locator('#toggle').check();
  await page.getByRole('heading', { name: 'Second heading' }).waitFor();
  await page.getByRole('dialog', { name: 'Second heading' }).waitFor();
  await page.locator('#toggle').uncheck();
  await page.getByRole('dialog', { name: 'First heading' }).waitFor();
});

it.each([false, true])(
  'refreshes a dialog name after a native form reset (shadow: %s) (#1067)',
  async (shadow) => {
    const form =
      '<form><input type="checkbox" aria-label="Change heading">' +
      '<button type="reset">Reset</button>' +
      '<h2>First heading</h2><h2>Second heading</h2></form>';
    const css = `<style>
      form h2:last-child { display: none; }
      form:has(input:checked) h2:first-of-type { display: none; }
      form:has(input:checked) h2:last-child { display: block; }
    </style>`;
    await boot(
      {
        Start: '{dialog "Open"}Popup{/dialog}',
        Popup: shadow ? '<reset-heading></reset-heading>' : form,
      },
      shadow
        ? `<script>
          customElements.define('reset-heading', class extends HTMLElement {
            connectedCallback() {
              this.attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(css + form)};
            }
          });
        </script>`
        : css,
    );
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByRole('checkbox', { name: 'Change heading' }).check();
    await page.getByRole('dialog', { name: 'Second heading' }).waitFor();
    await page.getByRole('button', { name: 'Reset' }).click();
    await page.getByRole('dialog', { name: 'First heading' }).waitFor();
  },
);

it('refreshes a dialog name as document stylesheets are added, loaded and removed (#1068)', async () => {
  await boot({
    Start: '{dialog "Open"}Popup{/dialog}',
    Popup: '<h2 class="alternate">First heading</h2><h2>Second heading</h2>',
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const first = page.getByRole('dialog', { name: 'First heading' });
  const second = page.getByRole('dialog', { name: 'Second heading' });
  await first.waitFor();
  const inline = await page.addStyleTag({
    content: '.alternate { display: none; }',
  });
  await second.waitFor();
  await inline.evaluate((style) => style.parentNode?.removeChild(style));
  await first.waitFor();
  await page.route('**/dialog-theme.css', (route) =>
    route.fulfill({
      contentType: 'text/css',
      body: '.alternate { display: none; }',
    }),
  );
  await page.addStyleTag({ url: '/dialog-theme.css' });
  await second.waitFor();
});

it('uses and refreshes the referenced name of a shadow heading (#1069)', async () => {
  await boot(
    {
      Start: '{dialog "Open"}Popup{/dialog}',
      Popup: '<labelled-heading></labelled-heading>',
    },
    `<script>
      customElements.define('labelled-heading', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML =
            '<span id="label">Navigation map</span><span id="hidden" hidden><img alt="Hidden"> map</span>' +
            '<h2 aria-labelledby="missing label" aria-label="Local title">Map icon</h2>';
        }
      });
    </script>`,
  );
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('dialog', { name: 'Navigation map' }).waitFor();
  await page.locator('labelled-heading #label').evaluate((label) => {
    label.textContent = 'Updated map';
  });
  await page.getByRole('dialog', { name: 'Updated map' }).waitFor();
  await page.locator('labelled-heading h2').evaluate((heading) => {
    heading.setAttribute('aria-labelledby', 'hidden label');
  });
  await page.getByRole('dialog', { name: 'Hidden map Updated map' }).waitFor();
});

it('uses and refreshes the accessible name referenced by a same-document heading (#1077)', async () => {
  await boot({
    Start: '{dialog "Open"}Popup{/dialog}',
    Popup:
      '<span id="label" hidden>Navigation map</span><h2 id="heading" aria-labelledby="label">Map icon</h2>',
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const cdp = await page.context().newCDPSession(page);
  try {
    const accessibleName = async (roleName: string) => {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      return nodes.find(({ role }) => role?.value === roleName)?.name?.value;
    };
    expect(await accessibleName('heading')).toBe('Navigation map');
    await expect.poll(() => accessibleName('dialog')).toBe('Navigation map');
    await page.locator('#label').evaluate((label) => {
      label.textContent = 'Updated map';
    });
    await expect.poll(() => accessibleName('dialog')).toBe('Updated map');
  } finally {
    await cdp.detach();
  }
});

it('refreshes a dialog name when existing stylesheet rules change (#1078)', async () => {
  await boot({
    Start: '{dialog "Open"}Popup{/dialog}',
    Popup: '<h2 id="first">First heading</h2><h2>Second heading</h2>',
  });
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'dialog-theme';
    document.head.append(style);
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const first = page.getByRole('dialog', { name: 'First heading' });
  const second = page.getByRole('dialog', { name: 'Second heading' });
  await first.waitFor({ timeout: 5000 });
  await page.evaluate(() => {
    document
      .querySelector<HTMLStyleElement>('#dialog-theme')!
      .sheet!.insertRule('#first { display: none }');
  });
  await second.waitFor({ timeout: 5000 });
  await page.evaluate(() => {
    document
      .querySelector<HTMLStyleElement>('#dialog-theme')!
      .sheet!.deleteRule(0);
  });
  await first.waitFor({ timeout: 5000 });
});

it('keeps a dialog open when a control cancels Escape (#1081)', async () => {
  await boot({
    Start: '{dialog "Open"}Popup{/dialog}',
    Popup: '<input id="search" type="search">',
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const dialog = page.getByRole('dialog');
  const search = dialog.getByRole('searchbox');
  await search.fill('query');
  await search.evaluate((input: HTMLInputElement) => {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && input.value) {
        input.value = '';
        event.preventDefault();
      }
    });
  });
  await search.press('Escape');
  expect(await search.inputValue()).toBe('');
  expect(await dialog.isVisible()).toBe(true);
  await search.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
});

it('keeps focus when a control cancels Tab or Shift+Tab (#1088)', async () => {
  await boot({
    Start: '{dialog "Open"}Popup{/dialog}',
    Popup: '<button>First</button><button>Second</button>',
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const first = page.getByRole('button', { name: 'First' });
  const second = page.getByRole('button', { name: 'Second' });
  await first.focus();
  await first.evaluate((button: HTMLButtonElement) => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      if (event.shiftKey) button.removeEventListener('keydown', cancel);
    };
    button.addEventListener('keydown', cancel);
  });
  for (const key of ['Tab', 'Shift+Tab']) {
    await first.press(key);
    expect(await first.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
  }
  await first.press('Tab');
  expect(await second.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
});

it('renames an open dialog when the visible heading changes on resize (#1089)', async () => {
  await page.setViewportSize({ width: 900, height: 700 });
  await boot(
    {
      Start: '{dialog "Open"}Popup{/dialog}',
      Popup: '<h2 id="wide">Wide menu</h2><h2>Narrow menu</h2>',
    },
    '<style>@media (max-width: 600px) { #wide { display: none } }</style>',
  );
  await page.getByRole('button', { name: 'Open' }).click();
  const wide = page.getByRole('dialog', { name: 'Wide menu' });
  await wide.waitFor();
  await page.setViewportSize({ width: 500, height: 700 });
  await page.getByRole('dialog', { name: 'Narrow menu' }).waitFor();
  await page.setViewportSize({ width: 900, height: 700 });
  await wide.waitFor();
});

it('updates the dialog name for authored state inside and outside the panel (#1082)', async () => {
  await boot(
    {
      Start: '<header id="state"></header>{dialog "Open"}Popup{/dialog}',
      Popup:
        '<div id="wrapper"><h1>First heading</h1></div><h2>Second heading</h2>',
    },
    `<style>
      #wrapper[data-expanded="false"] h1,
      body:has(header[data-compact="true"]) .dialog-panel h1 { display: none }
    </style>`,
  );
  await page.getByRole('button', { name: 'Open' }).click();
  const first = page.getByRole('dialog', { name: 'First heading' });
  const second = page.getByRole('dialog', { name: 'Second heading' });
  await first.waitFor({ timeout: 5000 });
  await page.locator('#wrapper').evaluate((el) => {
    el.setAttribute('data-expanded', 'false');
  });
  await second.waitFor({ timeout: 5000 });
  await page.locator('#wrapper').evaluate((el) => {
    el.removeAttribute('data-expanded');
  });
  await first.waitFor({ timeout: 5000 });
  await page.locator('#state').evaluate((el) => {
    el.setAttribute('data-compact', 'true');
  });
  await second.waitFor({ timeout: 5000 });
});

it('updates the dialog name when a rule declaration changes (#1084)', async () => {
  await boot(
    {
      Start: '{dialog "Open"}Popup{/dialog}',
      Popup: '<h2 id="first">First heading</h2><h2>Second heading</h2>',
    },
    `<style id="dialog-theme">#first { display: block }</style>
    <script>
      document.documentElement.dataset.ownInlineDisplay =
        String(!!Object.getOwnPropertyDescriptor(document.createElement('div').style, 'display'));
    </script>`,
  );
  const declarations = await page
    .locator('#dialog-theme')
    .evaluateHandle(
      (el: HTMLStyleElement) => (el.sheet!.cssRules[0] as CSSStyleRule).style,
    );
  await page.getByRole('button', { name: 'Open' }).click();
  const first = page.getByRole('dialog', { name: 'First heading' });
  const second = page.getByRole('dialog', { name: 'Second heading' });
  const edit = (kind: 'set' | 'remove' | 'assign' | 'replace') =>
    declarations.evaluate((style, kind) => {
      if (kind === 'set') style.setProperty('display', 'none');
      if (kind === 'remove') style.removeProperty('display');
      if (kind === 'assign') style.display = 'none';
      if (kind === 'replace') style.cssText = 'display: block';
    }, kind);
  await first.waitFor({ timeout: 5000 });
  expect(
    await page.evaluate(
      () =>
        String(
          !!Object.getOwnPropertyDescriptor(
            document.createElement('div').style,
            'display',
          ),
        ) === document.documentElement.dataset.ownInlineDisplay,
    ),
  ).toBe(true);
  await edit('set');
  await second.waitFor({ timeout: 5000 });
  await edit('remove');
  await first.waitFor({ timeout: 5000 });
  await edit('assign');
  await second.waitFor({ timeout: 5000 });
  await edit('replace');
  await first.waitFor({ timeout: 5000 });
  await declarations.dispose();
});

it.each(['', ' form="choices"'])(
  'tabs to a radio when its checked group member is outside the dialog (%j, #1085)',
  async (form) => {
    await boot({
      Start:
        '<form id="choices"></form>' +
        `<input type="radio" name="choice" checked${form}>` +
        '{dialog "Open"}Popup{/dialog}',
      Popup:
        '<button id="first">First</button>' +
        `<input id="inside" type="radio" name="choice"${form}>` +
        `<input id="other" type="radio" name="choice"${form}>` +
        '<button id="last">Last</button>',
    });
    await page.getByRole('button', { name: 'Open' }).click();
    const active = () => page.evaluate(() => document.activeElement?.id);
    await page.locator('#first').focus();
    await page.keyboard.press('Tab');
    expect(await active()).toBe('inside');
    await page.keyboard.press('Tab');
    expect(await active()).toBe('last');
    await page.locator('#other').check();
    await page.locator('#last').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await active()).toBe('other');
  },
);

it('observes foreign slot elements and still moves focus into a dialog (#1071)', async () => {
  const map =
    '<svg width="100" height="30"><slot></slot><text x="0" y="15">Map</text></svg>';
  await boot({
    Start: map + '{dialog "Open"}Popup{/dialog}',
    Popup: map + '<button id="focus-target" autofocus>Explore</button>',
  });
  expect(await page.evaluate(() => Story.observe().text)).toContain('Map');
  await page.getByRole('button', { name: 'Open' }).click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'focus-target',
  );
});

it('names a dialog from its own heading when a background passage uses the same ID (#1064)', async () => {
  await boot({
    Start: '<h2 id="title">Start title</h2>{dialog "Open"}Map{/dialog}',
    Map: '<h2 id="title">Map title</h2>',
  });
  await page.getByRole('button', { name: 'Open' }).click();
  const cdp = await page.context().newCDPSession(page);
  try {
    await expect
      .poll(async () => {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        return nodes.find(({ role }) => role?.value === 'dialog')?.name?.value;
      })
      .toBe('Map title');
  } finally {
    await cdp.detach();
  }
  expect(await page.locator('[id="title"]').allTextContents()).toEqual([
    'Start title',
    'Map title',
  ]);
});

it.each(['open', 'closed'])(
  'uses rendered headings in a %s shadow root (#1065)',
  async (mode) => {
    await boot(
      {
        Start: '{dialog "Open"}Component{/dialog}',
        Component:
          '<dialog-heading><h2>Unslotted heading</h2>' +
          '<span slot="title">Component heading</span></dialog-heading>' +
          '<h2>Later heading</h2>',
      },
      `<script>
    customElements.define('dialog-heading', class extends HTMLElement {
      connectedCallback() {
        const root = this.attachShadow({ mode: '${mode}' });
        root.innerHTML = '<h2><slot name="title"></slot></h2>';
      }
    });
  </script>`,
    );
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByRole('dialog', { name: 'Component heading' }).waitFor();
    await page.locator('[slot="title"]').evaluate((title) => {
      title.textContent = 'Updated heading';
    });
    await page.getByRole('dialog', { name: 'Updated heading' }).waitFor();
  },
);

it('uses an image alternative as the name of a shadow heading', async () => {
  await boot(
    {
      Start: '{dialog "Open"}Map{/dialog}',
      Map: '<map-heading></map-heading>',
    },
    `<script>
    customElements.define('map-heading', class extends HTMLElement {
      connectedCallback() {
        this.attachShadow({ mode: 'open' }).innerHTML =
          '<h2><img alt="Treasure map"></h2>';
      }
    });
  </script>`,
  );
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('heading', { name: 'Treasure map' }).waitFor();
  await expect(
    page.getByRole('dialog').getAttribute('aria-label'),
  ).resolves.toBe('Treasure map');
  await page.locator('map-heading img').evaluate((image) => {
    image.setAttribute('alt', 'New map');
  });
  await page.getByRole('dialog', { name: 'New map' }).waitFor();
});

it('preserves leading and trailing blank rows in a literal pre block (#1056)', async () => {
  await boot({ Start: '<pre>\n\n\nMAP\n\n</pre>' });
  expect(await page.evaluate(() => Story.observe().text)).toBe('\n\n\nMAP\n\n');
});

it.each(['button', 'programmatic'])(
  'restores an initially unselected listbox on a %s reset (#919)',
  async (method) => {
    await boot({
      StoryVariables: '$item = null',
      Start:
        '<form id="controls">{#list listbox $item}{option "Sword"}{option "Bow"}{/listbox}' +
        '<button type="reset" id="reset-button">Reset</button></form>',
    });
    const list = page.locator('#list');
    const selectedIndex = () =>
      list.evaluate((select) => (select as HTMLSelectElement).selectedIndex);
    expect(await selectedIndex()).toBe(-1);
    for (const value of ['Bow', null]) {
      if (value !== null) await list.selectOption(value);
      expect(await page.evaluate(() => Story.get('item'))).toBe(value);
      if (method === 'button') await page.locator('#reset-button').click();
      else
        await page.evaluate(() =>
          document.querySelector<HTMLFormElement>('#controls')!.reset(),
        );
      await page.evaluate(() => Story.waitForActions());
      expect(await page.evaluate(() => Story.get('item'))).toBeNull();
      expect(await selectedIndex()).toBe(-1);
    }
  },
);

it.each(['button', 'programmatic'])(
  'commits a %s form reset atomically for cross-field watchers (#800)',
  async (method) => {
    await boot({
      StoryVariables: '$spend = 100\n$budget = 100\n$fines = 0',
      StoryInit: "{watch '$spend > $budget' run '$fines += 1'}",
      Start:
        '<form id="controls">{#spend numberbox $spend}{#budget numberbox $budget}' +
        '<button type="reset" id="reset-button">Reset</button></form>',
    });
    await page.locator('#spend').fill('50');
    await page.locator('#budget').fill('50');
    expect(await page.evaluate(() => Story.get('fines'))).toBe(0);

    if (method === 'button') await page.locator('#reset-button').click();
    else
      await page.evaluate(() =>
        (document.querySelector('#controls') as HTMLFormElement).reset(),
      );

    await expect.poll(() => page.evaluate(() => Story.get('budget'))).toBe(100);
    expect(
      await page.evaluate(() => [
        Story.get('spend'),
        Story.get('budget'),
        Story.get('fines'),
      ]),
    ).toEqual([100, 100, 0]);
    expect(await page.locator('#spend').inputValue()).toBe('100');
    expect(await page.locator('#budget').inputValue()).toBe('100');
  },
);

it.each([
  'button',
  'programmatic',
  'button with store update',
  'programmatic with store update',
])(
  'synchronizes all macro bindings after a %s form reset (#788)',
  async (method) => {
    await bootForm();
    await editForm();
    expect(await values()).toEqual(edited);
    if (method.includes('store update'))
      await page.evaluate(() =>
        document
          .querySelector('#controls')!
          .addEventListener('reset', () => Story.set('unrelated', 1)),
      );
    if (method.startsWith('button'))
      await page.locator('#reset-button').click();
    else
      await page.evaluate(() =>
        (document.querySelector('#controls') as HTMLFormElement).reset(),
      );
    await page.evaluate(() => Story.waitForActions());
    expect(await values()).toEqual(defaults);
    expect(await page.locator('#text').inputValue()).toBe('Alice');
    expect(await page.locator('#number').inputValue()).toBe('12');
    expect(await page.locator('#notes').inputValue()).toBe('Initial notes');
    expect(await page.locator('#check input').isChecked()).toBe(true);
    expect(await page.locator('#list').inputValue()).toBe('Blue');
    expect(await page.locator('#one input').isChecked()).toBe(false);
    expect(await page.locator('#two input').isChecked()).toBe(true);
    expect(await page.locator('#empty-one input').isChecked()).toBe(false);
    expect(await page.locator('#empty-two input').isChecked()).toBe(false);
    expect(await page.locator('#native').inputValue()).toBe('Native');
    const observed = await page.evaluate(() => Story.observe());
    expect(observed.text).toContain('[textbox $name: "Alice"]');
    expect(observed.text).toContain('[checkbox $flag: checked]');
    expect(
      observed.actions.find((action) => action.variable === 'name')?.value,
    ).toBe('Alice');
    expect(
      observed.actions.find((action) => action.variable === 'choice')?.value,
    ).toBe('Blue');
  },
);

it.each(['button', 'programmatic'])(
  'keeps a single control subscribed through a %s reset handler update (#788)',
  async (method) => {
    await boot({
      StoryVariables: '$name = "Alice"\n$unrelated = 0',
      Start:
        '<form id="controls">{#text textbox $name}<button type="reset" id="reset-button">Reset</button></form>',
    });
    await page.locator('#text').fill('Bob');
    await page.evaluate(() =>
      document
        .querySelector('#controls')!
        .addEventListener('reset', () => Story.set('unrelated', 1)),
    );
    if (method === 'button') await page.locator('#reset-button').click();
    else
      await page.evaluate(() =>
        (document.querySelector('#controls') as HTMLFormElement).reset(),
      );
    await page.evaluate(() => Story.waitForActions());
    expect(await page.evaluate(() => Story.get('name'))).toBe('Alice');
    expect(await page.locator('#text').inputValue()).toBe('Alice');
    expect((await page.evaluate(() => Story.observe())).text).toContain(
      '[textbox $name: "Alice"]',
    );
  },
);

it('honors cancelled resets without changing bindings or DOM values (#788)', async () => {
  await bootForm();
  await editForm();
  await page.evaluate(() =>
    document
      .querySelector('#controls')!
      .addEventListener('reset', (event) => event.preventDefault(), {
        once: true,
      }),
  );
  await page.locator('#reset-button').click();
  await page.evaluate(() => Story.waitForActions());
  expect(await values()).toEqual(edited);
  expect(await page.locator('#text').inputValue()).toBe('Bob');
  expect(await page.locator('#check input').isChecked()).toBe(false);
  expect(await page.locator('#list').inputValue()).toBe('Red');
  expect(await page.locator('#one input').isChecked()).toBe(true);
  expect(await page.locator('#native').inputValue()).toBe('Changed');
});

it.each([
  ['store write', 'Carol'],
  ['input event', 'Carol'],
  ['reset handler', 'Carol'],
  ['capture reset handler', 'Carol'],
  ['same-value capture reset handler', 'Bob'],
  ['same-value store write', 'Bob'],
  ['same-value input event', 'Bob'],
  ['write then restore', 'Bob'],
])(
  'preserves a newer binding update from a %s while reset is pending (#788)',
  async (method, name) => {
    await bootForm();
    await editForm();
    if (method.endsWith('reset handler')) {
      await page.evaluate(
        ({ method, name }) => {
          const capture = method.includes('capture');
          const target = capture
            ? document
            : document.querySelector('#controls')!;
          target.addEventListener('reset', () => Story.set('name', name), {
            capture,
            once: true,
          });
        },
        { method, name },
      );
      await page.locator('#reset-button').click();
    } else {
      await page.evaluate(
        ({ method, name }) => {
          (document.querySelector('#controls') as HTMLFormElement).reset();
          if (method.includes('store write')) Story.set('name', name);
          else if (method === 'write then restore') {
            Story.set('name', 'Carol');
            Story.set('name', name);
          } else {
            const input = document.querySelector('#text') as HTMLInputElement;
            input.value = name;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        },
        { method, name },
      );
    }
    await page.evaluate(() => Story.waitForActions());
    expect(await values()).toEqual({ ...defaults, name });
    expect(await page.locator('#text').inputValue()).toBe(name);
    expect((await page.evaluate(() => Story.observe())).text).toContain(
      `[textbox $name: "${name}"]`,
    );
  },
);

it.each([undefined, 'Author'])(
  'applies same-task form resets in order with a handler value of %s (#1002)',
  async (override) => {
    await boot({
      StoryVariables: '$value = "First"\n$show = false',
      Start: `<form id="first">{textbox $value}</form>
      {if $show}<form id="second">{textbox $value}</form>{/if}`,
    });
    await page.evaluate(() => {
      Story.set('value', 'Second');
      Story.set('show', true);
    });
    await page.waitForSelector('#second input');
    await page.locator('#first input').fill('Edited');
    await page.evaluate((value) => {
      const first = document.querySelector<HTMLFormElement>('#first')!;
      const second = document.querySelector<HTMLFormElement>('#second')!;
      if (value)
        second.addEventListener('reset', () => Story.set('value', value));
      first.reset();
      second.reset();
    }, override);
    const expected = override ?? 'Second';
    await page.waitForFunction(
      (value) => Story.get('value') === value,
      expected,
    );
    expect(await page.locator('#first input').inputValue()).toBe(expected);
    expect(await page.locator('#second input').inputValue()).toBe(expected);
  },
);

it.each(['continue', 'stopPropagation', 'stopImmediatePropagation'] as const)(
  'commits reset defaults with %s (#1008, #1015)',
  async (propagation) => {
    await boot({
      StoryVariables: '$name = "Alice"',
      Start: '<form>{textbox $name}<input id="native" value="Alice"></form>',
    });
    await page.evaluate((propagation) => {
      const form = document.querySelector('form')!;
      const inputs = form.querySelectorAll('input');
      form.addEventListener(
        'reset',
        (event) => {
          for (const input of inputs) input.defaultValue = 'Betty';
          if (propagation !== 'continue') event[propagation]();
        },
        { once: true },
      );
      form.reset();
      for (const input of inputs) {
        input.value = input.value;
        input.defaultValue = 'Carol';
      }
    }, propagation);
    await page.waitForFunction(() => Story.get('name') === 'Betty');
    expect(await page.locator('form input').first().inputValue()).toBe('Betty');
    expect(await page.locator('#native').inputValue()).toBe('Betty');
    await page.evaluate(() => document.querySelector('form')!.reset());
    await page.waitForFunction(() => Story.get('name') === 'Carol');
  },
);

it('ignores synthetic reset notifications while honoring a reset button (#1016)', async () => {
  await boot({
    StoryVariables: '$name = "Alice"',
    Start: '<form>{textbox $name}<button type="reset">Reset</button></form>',
  });
  const input = page.locator('form input');
  await input.fill('Bob');
  await page.evaluate(async () => {
    document
      .querySelector('form')!
      .dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
    await Story.waitForActions();
  });
  expect(await input.inputValue()).toBe('Bob');
  expect(await page.evaluate(() => Story.get('name'))).toBe('Bob');
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.waitForFunction(() => Story.get('name') === 'Alice');
});

it.each(['continue', 'stopImmediatePropagation'] as const)(
  'keeps scripted reset button defaults with %s (#1008, #1024)',
  async (propagation) => {
    await boot({
      StoryVariables: '$name = "Alice"',
      Start: '<form>{textbox $name}<button type="reset">Reset</button></form>',
    });
    await page.locator('form input').fill('Bob');
    const value = await page.evaluate(async (propagation) => {
      const input = document.querySelector('form input') as HTMLInputElement;
      const button = document.querySelector('form button') as HTMLButtonElement;
      button.form!.addEventListener('reset', (event) => {
        input.defaultValue = 'Betty';
        if (propagation !== 'continue') event[propagation]();
      });
      button.click();
      const resetValue = input.value;
      input.value = 'Later edit';
      input.defaultValue = 'Carol';
      await Story.waitForActions();
      return [resetValue, Story.get('name')];
    }, propagation);
    expect(value).toEqual(['Betty', 'Betty']);
  },
);

it('captures a form reset called inside a scripted reset button handler', async () => {
  await boot({
    StoryVariables: '$name = "Alice"',
    Start: '<form>{textbox $name}<button type="reset">Reset</button></form>',
  });
  await page.locator('form input').fill('Bob');
  const result = await page.evaluate(async () => {
    const input = document.querySelector('form input') as HTMLInputElement;
    const button = document.querySelector('form button') as HTMLButtonElement;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      input.form!.reset();
      input.value = 'Later edit';
    });
    button.click();
    await Story.waitForActions();
    return Story.get('name');
  });
  expect(result).toBe('Alice');
});

it('honors a default option added after an initially blank listbox mounts (#1025)', async () => {
  await boot({
    StoryVariables: '$choice = null',
    Start: '<form>{listbox $choice}{option "A"}{option "B"}{/listbox}</form>',
  });
  const listbox = page.getByRole('combobox');
  expect(await listbox.inputValue()).toBe('');
  await listbox.evaluate((element: HTMLSelectElement) => {
    element.options[1]!.defaultSelected = true;
    element.form!.reset();
  });
  await page.evaluate(() => Story.waitForActions());
  expect(await listbox.inputValue()).toBe('B');
  expect(await page.evaluate(() => Story.get('choice'))).toBe('B');
});

it('places selectors on block and inline macro wrappers according to their bodies (#1026)', async () => {
  await boot({
    Start: [
      'Before {#conditional if true}\n# Heading\n\n- Entry\n{/if} after.',
      '{switch 1}{#case case 1}\n# Case\n{/switch}',
      '{#loop for @n of [1, 2]}\n# Item {@n}\n{/for}',
      '{#timer timed 0ms}\n# Timed\n{/timed}',
      '{#repeat repeat 10ms}\n# Repeated\n{/repeat}',
      'Before {#inline if true}inline{/if} after.',
    ].join('\n\n'),
  });
  const passage = page.locator('.passage');
  expect(
    await passage.locator(':scope > div#conditional h1').textContent(),
  ).toBe('Heading');
  expect(
    await passage.locator(':scope > div#conditional li').textContent(),
  ).toBe('Entry');
  expect(await passage.locator(':scope > div#case h1').textContent()).toBe(
    'Case',
  );
  expect(
    await passage.locator(':scope > div#loop h1').allTextContents(),
  ).toEqual(['Item 1', 'Item 2']);
  expect(await passage.locator(':scope > div#timer h1').textContent()).toBe(
    'Timed',
  );
  expect(
    await passage.locator(':scope > div#repeat.macro-repeat h1').textContent(),
  ).toBe('Repeated');
  expect(await passage.locator(':scope > p > span#inline').textContent()).toBe(
    'inline',
  );
});

it('masks password values and reports the empty placeholder in observations (#1020)', async () => {
  await boot({ Start: '<input type="password" placeholder="Enter password">' });
  const input = page.locator('input[type=password]');
  const observe = () => page.evaluate(() => Story.observe().text);
  expect(await observe()).toContain(
    '[password: "", placeholder: "Enter password"]',
  );
  await input.fill('sample-secret');
  const text = await observe();
  expect(text).toContain('[password: "••••••"]');
  expect(text).not.toContain('sample-secret');
  expect(text).not.toContain('Enter password');
});

it('observes long interior preformatted whitespace without a quadratic stall (#792)', async () => {
  const line = '  a' + ' '.repeat(120_000) + 'z';
  const preformatted = line + '  \n\n';
  await boot({ Start: '<pre>' + preformatted + '</pre>' });
  const result = await page.evaluate(() => {
    const start = performance.now();
    const text = Story.observe().text;
    return { text, elapsed: performance.now() - start };
  });
  expect(result.text).toBe(preformatted);
  expect(result.elapsed).toBeLessThan(1000);
});
