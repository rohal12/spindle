import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { compileToFile } from '@rohal12/twee-ts';
import type { StoryAPI } from '../../types/index';
declare const Story: StoryAPI;

let directory: string;
let server: ReturnType<typeof createServer>;
let browser: Browser;
let page: Page;
let baseUrl: string;

beforeAll(async () => {
  directory = mkdtempSync(resolve(tmpdir(), 'spindle-982-'));
  const source = resolve(directory, 'story.twee');
  writeFileSync(
    source,
    `:: StoryTitle
Block macro paragraphs

:: StoryData
{"ifid":"98200000-0000-4000-8000-000000000000","format":"spindle","start":"Start"}

:: StoryVariables
$on = true
$late = false
$never = false
$runs = 0
$dose = 1
$section = "InlineSection"

:: Widgets [widget]
{widget "say" @who}<span class="say">{@children}</span>{/widget}
{widget "pass-through"}{@children}{/widget}

:: Code [script]
Story.defineMacro({ name: 'record', render: () => null });
Story.defineMacro({ name: 'forward-body', block: true, render: ({ children }, ctx) => ctx.renderNodes(children) });
Story.defineMacro({
  name: 'focus-input',
  render(_props, ctx) {
    const ref = ctx.hooks.useRef();
    ctx.hooks.useLayoutEffect(() => ref.current.focus(), []);
    return ctx.h('input', { ref, id: 'focus-input' });
  }
});

:: Style [stylesheet]
.passage[data-transition="fade-through"] { animation: none; }
.passage-snapshot { position: absolute; inset-block-start: 0; inset-inline-start: 0; z-index: 3; }

:: Start
{set $on = true}

Say {if $on}more{/if} now.

{record}

{if $late}Late.{/if} {if $never}Never.{/if}{set $runs = ($runs || 0) + 1}

{if $on}
One.

{for @x of [1,2]}
Line {@x}.

More {@x}.
{/for}
{/if}

{set $on = true}
First.{if $on} Extra.{/if}
{if $on}
Second.
{/if}
{if $on}
{say "ann"}"Hello,"{/say} Ann says.
{/if}

:: Controls
Before.

{if $late}{focus-input}{/if} {if $never}Never.{/if}

{button "Show"}{set $late = true}{/button}

<form id="dose-form">{numberbox $dose}<button type="submit">Submit dose</button></form>

:: MarkdownBlocks
Before. {if $on}
- First
- Second
{/if} After.

Before the loop. {for @n of [1, 2]}
## Heading {@n}
{/for} After the loop.

:: ComputedBlocks
Before. {if $on}{include $section}{/if} After.

Widget. {pass-through}{include $section}{/pass-through} End.

Macro. {forward-body}{include $section}{/forward-body} End.

:: InlineSection
Some prose.

:: SelectedInclude
Before. {#section.selected include $section} After.

:: ListSection
## Checklist

- First
- Second

:: ScrolledPassage
<div style="height: 200px">Start of the first passage</div>

[[ScrolledDestination]]

:: ScrolledDestination
<div style="height: 240px">Start of the next passage</div>

:: Accessibility
Stamina {meter 3 10 "none"}

:: Popup
{if $late}
# Confirm restart
{else}
Preparing
{/if}

:: OuterDialog
Details. {dialog "Open inner"}InnerDialog{/dialog}

:: InnerDialog
# Inner heading

:: StyledDialog
<div class="dialog-panel"><h2>Authored heading</h2></div>
`,
  );
  const output = resolve(directory, 'story.html');
  await compileToFile({
    sources: [source],
    outFile: output,
    formatPaths: [resolve('dist/storyformats')],
  });
  server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(readFileSync(output));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM || undefined,
  });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) =>
    server ? server.close(() => done()) : done(),
  );
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it('renders lists and headings from macros between paragraphs (#992)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('MarkdownBlocks');
    await Story.waitForActions();
  });
  await page.locator('.passage > h2').last().waitFor();
  expect(await page.locator('.passage > ul > li').allTextContents()).toEqual([
    'First',
    'Second',
  ]);
  expect(await page.locator('.passage > h2').allTextContents()).toEqual([
    'Heading 1',
    'Heading 2',
  ]);
  const paragraphs = await page.locator('.passage > p').allTextContents();
  expect(paragraphs.map((text) => text.trim())).toEqual([
    'Before.',
    'After.',
    'Before the loop.',
    'After the loop.',
  ]);
  await page.close();
});

it('focuses a newly revealed input from its mount layout effect (#985)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('Controls');
    await Story.waitForActions();
  });
  expect(await page.locator('#focus-input').count()).toBe(0);
  await page.getByRole('button', { name: 'Show' }).click();
  await page.locator('.passage > p > #focus-input').waitFor();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'focus-input',
  );
});

it('reflows computed includes forwarded by built-in macros, widgets and custom macros (#1004)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('ComputedBlocks');
    await Story.waitForActions();
  });
  const paragraphs = page.locator('.passage > p');
  expect(
    (await paragraphs.allTextContents()).map((text) => text.trim()),
  ).toEqual([
    'Before. Some prose. After.',
    'Widget. Some prose. End.',
    'Macro. Some prose. End.',
  ]);
  await page.evaluate(() => Story.set('section', 'ListSection'));
  await page.locator('.passage > ul').nth(2).waitFor();
  expect(await page.locator('.passage > h2').allTextContents()).toEqual(
    Array(3).fill('Checklist'),
  );
  expect(
    (await paragraphs.allTextContents()).map((text) => text.trim()),
  ).toEqual(['Before.', 'After.', 'Widget.', 'End.', 'Macro.', 'End.']);
  await page.evaluate(() => Story.set('section', 'InlineSection'));
  await page.waitForFunction(
    () => document.querySelectorAll('.passage > p').length === 3,
  );
  expect(await page.locator('.passage > ul').count()).toBe(0);
  await page.close();
});

it('exposes a visually unlabeled meter and updates a dialog name as its heading appears (#1009, #1013)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('Accessibility');
    await Story.waitForActions();
  });
  const meter = page.getByRole('meter');
  expect(await meter.getAttribute('aria-valuemin')).toBe('0');
  expect(await meter.getAttribute('aria-valuemax')).toBe('10');
  expect(await meter.getAttribute('aria-valuenow')).toBe('3');
  expect(await meter.textContent()).toBe('');
  await page.evaluate(() => void Story.openDialog('Popup'));
  await page.getByRole('dialog', { name: 'Popup' }).waitFor();
  await page.evaluate(() => Story.set('late', true));
  await page.getByRole('dialog', { name: 'Confirm restart' }).waitFor();
  await page.evaluate(() => Story.set('late', false));
  await page.getByRole('dialog', { name: 'Popup' }).waitFor();
  await page.close();
});

it('keeps a selected computed include inline or block according to its passage (#1019)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('SelectedInclude');
  });
  const inline = page.locator('.passage > p > span#section.selected');
  await inline.waitFor();
  expect(await inline.textContent()).toBe('Some prose.');
  await page.evaluate(() => Story.set('section', 'ListSection'));
  const block = page.locator('.passage > div#section.selected');
  await block.getByRole('heading', { name: 'Checklist' }).waitFor();
  expect(await block.getByRole('listitem').allTextContents()).toEqual([
    'First',
    'Second',
  ]);
  const paragraphs = page.locator('.passage > p');
  expect(
    (await paragraphs.allTextContents()).map((text) => text.trim()),
  ).toEqual(['Before.', 'After.']);
  await page.evaluate(() => Story.set('section', 'InlineSection'));
  await inline.waitFor();
  expect(await paragraphs.count()).toBe(1);
  await page.close();
});

it.each([
  'single scroller',
  'nested smooth scrolling',
  'entrance animation',
  'outer entrance animation',
])('reveals the new passage with %s (#1032, #1042)', async (mode) => {
  const nested = mode === 'nested smooth scrolling';
  const outerOnly = mode === 'outer entrance animation';
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.addStyleTag({
    content: outerOnly
      ? `#story {
        margin-top: 80px;
        height: 200px;
        overflow-y: auto;
        padding: 0;
      }`
      : `.passage-container {
      margin-top: 80px;
      height: 200px;
      overflow-y: auto;
      border: 3px solid;
    }
    ${
      nested
        ? `#story { height: 180px; overflow-y: auto; }
    .passage-container { scroll-behavior: smooth; }`
        : ''
    }`,
  });
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('ScrolledPassage');
    await Story.waitForActions();
  });
  const container = page.locator('.passage-container');
  const outer = page.locator('#story');
  if (nested) await outer.evaluate((element) => (element.scrollTop = 100));
  if (mode.endsWith('entrance animation')) {
    await page.evaluate(() => Story.setTransition({ type: 'fade' }));
  }
  const scroller = outerOnly ? outer : container;
  const offset = await scroller.evaluate((element) => {
    element.scrollTo({ top: 44, behavior: 'instant' });
    return element.scrollTop;
  });
  expect(offset).toBeGreaterThan(0);
  await page
    .getByRole('link', { name: 'ScrolledDestination' })
    .evaluate((link: HTMLElement) => link.click());
  await container.getByText('Start of the next passage').waitFor();
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(0);
  if (nested)
    expect(await outer.evaluate((element) => element.scrollTop)).toBe(100);
  await page.close();
});

it('uses the outer passage name when only the nested dialog has a heading (#1017)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    void Story.openDialog('OuterDialog');
  });
  const outer = page.getByRole('dialog', { name: 'OuterDialog' });
  await outer.getByRole('button', { name: 'Open inner' }).click();
  await page.getByRole('dialog', { name: 'Inner heading' }).waitFor();
  expect(
    await page
      .locator('[data-dialog-passage="OuterDialog"]')
      .getAttribute('aria-labelledby'),
  ).toBeNull();
  await page.close();
});

it('names the dialog from a heading inside an authored panel class (#1017)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    void Story.openDialog('StyledDialog');
  });
  await page.getByRole('dialog', { name: 'Authored heading' }).waitFor({
    timeout: 4000,
  });
  await page.close();
});

it('submits a native form with a fractional numberbox value (#990)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  await page.evaluate(async () => {
    await Story.waitForActions();
    Story.goto('Controls');
    await Story.waitForActions();
    const form = document.querySelector('#dose-form')!;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      form.setAttribute('data-submitted', 'true');
    });
  });
  await page.locator('#dose-form input').fill('1.5');
  await page.getByRole('button', { name: 'Submit dose' }).click();
  expect(await page.locator('#dose-form').getAttribute('data-submitted')).toBe(
    'true',
  );
  expect(await page.evaluate(() => Story.get('dose'))).toBe(1.5);
});

it('uses the authored snapshot placement while showing the destination (#984)', async () => {
  const page = await browser.newPage();
  await page.goto(baseUrl);
  const placement = await page.evaluate(async () => {
    await Story.waitForActions();
    const top = document
      .querySelector('.passage-container')!
      .getBoundingClientRect().top;
    Story.setTransition({ type: 'fade-through', duration: 400, pause: 100 });
    return new Promise<{ offset: number; position: string; zIndex: string }>(
      (resolve) => {
        Story.on('passagerender', () => {
          const snapshot = document.querySelector('.passage-snapshot')!;
          const { position, zIndex } = getComputedStyle(snapshot);
          const next = document.querySelector('.passage')!;
          resolve({
            offset: next.getBoundingClientRect().top - top,
            position,
            zIndex,
          });
        });
        Story.goto('Controls');
      },
    );
  });
  expect(placement).toEqual({ offset: 0, position: 'absolute', zIndex: '3' });
});

it('lays out block macro bodies as sibling paragraphs (#982)', async () => {
  page = await browser.newPage();
  await page.goto(baseUrl);
  await page.waitForSelector('.passage');
  await page.evaluate(() => Story.waitForActions());
  const { texts, nested, tops, sentence } = await page.evaluate(() => {
    const passage = document.querySelector('.passage')!;
    const paragraphs = [...passage.querySelectorAll(':scope > p')];
    return {
      texts: paragraphs.map((p) => p.textContent!.replace(/\s+/g, ' ').trim()),
      nested: passage.querySelectorAll('p p').length,
      tops: paragraphs.map((p) => p.getBoundingClientRect()),
      sentence: paragraphs[0]!.getClientRects().length,
    };
  });
  expect(texts).toEqual([
    'Say more now.',
    'One.',
    'Line 1.',
    'More 1.',
    'Line 2.',
    'More 2.',
    'First. Extra.',
    'Second.',
    '"Hello," Ann says.',
  ]);
  expect(nested).toBe(0);
  expect(sentence).toBe(1);
  // Every paragraph is one line high, with a gap before the next
  for (let i = 1; i < tops.length; i++) {
    expect(tops[i]!.height).toBeCloseTo(tops[0]!.height, 0);
    expect(tops[i]!.top).toBeGreaterThan(tops[i - 1]!.bottom + 4);
  }

  // A paragraph with nothing to show is there once it has something
  const later = await page.evaluate(async () => {
    Story.set('late', true);
    await Story.waitForActions();
    return [
      ...[...document.querySelectorAll('.passage > p')]
        .slice(0, 3)
        .map((p) => p.textContent!.trim()),
      Story.get('runs'),
    ];
  });
  expect(later).toEqual(['Say more now.', 'Late.', 'One.', 1]);
});
