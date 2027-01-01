import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storyHtml } from '../headless/story-html';
import * as prettier from 'prettier';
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

async function boot(passages: Record<string, string>) {
  const html = storyHtml({ StoryVariables: '', ...passages });
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  await page.route('http://spindle.test/css.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: template
        .replace('{{STORY_NAME}}', 'CSS observation regressions')
        .replace('{{STORY_DATA}}', () => data),
    }),
  );
  await page.goto('http://spindle.test/css.html');
  await page.waitForSelector('.passage');
  await page.evaluate(() => Story.waitForActions());
}

it.each([
  ['pre', 'A  B\n  C'],
  ['pre-wrap', 'A  B\n  C'],
  ['break-spaces', 'A  B\n  C'],
  ['pre-line', 'A B\nC'],
])('observes CSS %s text as rendered (#835)', async (mode, expected) => {
  await boot({
    Start: `<span style="white-space:${mode}">A  B\n&#32;&#32;C</span>`,
  });
  expect(await page.locator('.passage').innerText()).toBe(expected);
  expect(await page.evaluate(() => Story.observe().text)).toBe(expected);
});

it.each([
  `<p><span id="sample" style="white-space-collapse: preserve">alpha     bravo     charlie     delta</span></p>`,
  `<p><span id="sample" style="white-space&#58; pre">alpha     bravo     charlie     delta</span></p>`,
  '<xmp id="sample">alpha     bravo     charlie\n    delta</xmp>',
])('preserves the rendered text when formatting %s (#1204)', async (Start) => {
  await boot({ Start });
  const sample = page.locator('#sample');
  const before = await sample.innerText();
  const { formatPassage } = (await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  )) as typeof import('../../types/tooling');
  const formatted = await formatPassage(Start, { prettier, maxLineLength: 42 });
  await boot({ Start: formatted });
  expect(await sample.innerText()).toBe(before);
});

it.each([String.raw`white\2d space`, 'white-space/**/'])(
  'preserves rendered whitespace from %s when formatting (#1240)',
  async (property) => {
    const text = 'alpha    bravo     charlie     delta\nsecond   line';
    const Start = `<div id="sample" style="${property}: pre-wrap">${text}</div>`;
    await boot({ Start });
    const sample = page.locator('#sample');
    expect(await sample.innerText()).toBe(text);
    const { formatPassage } = (await import(
      pathToFileURL(resolve('dist/pkg/tooling.js')).href
    )) as typeof import('../../types/tooling');
    await boot({
      Start: await formatPassage(Start, { prettier, maxLineLength: 42 }),
    });
    expect(await sample.innerText()).toBe(text);
  },
);

it.each([
  ['preserve', 'one    two\nthree   four'],
  ['preserve-breaks', 'one two\nthree four'],
])('observes white-space-collapse: %s (#1205)', async (mode, expected) => {
  await boot({
    Start: `<p style="white-space-collapse: ${mode}">one    <b>two\nthree</b>   four</p>`,
  });
  expect(await page.locator('.passage').innerText()).toBe(expected);
  expect(await page.evaluate(() => Story.observe().text)).toBe(expected);
});

it('inherits stylesheet whitespace and reflects live overrides (#835)', async () => {
  await boot({
    Start:
      '<style>.poem { white-space:pre-wrap }</style>' +
      '<span class="poem">A  <b>B\n&#32;&#32;C</b><i style="white-space:normal"> D  E\nF</i></span>',
    StoryContext:
      '<span style="white-space:pre">Gold:  3\n&#32;&#32;Coins</span>',
    Popup: '<span style="white-space:pre-line">A  B\n&#32;&#32;C</span>',
  });
  const seen = await page.evaluate(() => Story.observe());
  expect(seen.text).toBe('A  B\n  C D E F');
  expect(seen.context).toBe('Gold:  3\n  Coins');
  await page.evaluate(async () => {
    document.querySelector<HTMLElement>('.poem')!.style.whiteSpace = 'normal';
    Story.openDialog('Popup');
    await Story.waitForActions();
  });
  const changed = await page.evaluate(() => Story.observe());
  expect(changed.text).toBe('A B C D E F');
  expect(changed.dialogs).toEqual([{ passage: 'Popup', text: 'A B\nC' }]);
});

it('rejects direct and included context stylesheets while passage styles support interpolation (#944, #946)', async () => {
  await boot({
    StoryVariables: '$color = "red"\n$relation = "stylesheet"',
    Start:
      '<style>.colored{color:{$color}}</style><span class="colored">Visible words</span> ' +
      '<span class="include-hidden">Also visible</span>',
    StoryContext:
      '<style>.colored{display:none}</style>' +
      '<link REL="{$relation}" href="data:text/css,.colored%7Bdisplay:none%7D">' +
      '{include "Context detail"}',
    'Context detail':
      '<style>.include-hidden{display:none}</style>Context detail',
  });
  const visible = page.locator('.passage .colored');
  expect(await visible.innerText()).toBe('Visible words');
  const observed = await page.evaluate(() => Story.observe());
  expect(observed.text).toBe('Visible words Also visible');
  expect(observed.context).toContain('Context detail');
  expect(observed.errors).toEqual(
    Array(3).fill('StoryContext cannot mount a stylesheet.'),
  );
  expect(await visible.isVisible()).toBe(true);
  expect(await visible.evaluate((el) => getComputedStyle(el).color)).toBe(
    'rgb(255, 0, 0)',
  );
});

it('keeps authored table cells together and preserves empty cells and rows (#947)', async () => {
  await boot({
    StoryVariables: '$n = 0',
    Start: `<table><tr><td>North</td><td>South</td></tr>
      <tr><td>{$n}</td><td>{$n+1}</td><td></td></tr>
      <tr><td></td></tr><tr><td></td></tr>
      <tr><td></td><td>End</td><td></td></tr></table>`,
  });
  expect(await page.evaluate(() => Story.observe().text)).toBe(
    'North\tSouth\n0\t1\t\n\n\n\tEnd\t',
  );
});

it('accepts nested passage CSS at-rules with local interpolation (#950)', async () => {
  await boot({
    Start:
      '{for @color of ["red"]}<style>.word{@media screen{color:{@color}}}</style>{/for}' +
      '<span class="word">Red</span>',
  });
  expect(await page.evaluate(() => Story.observe().errors)).toEqual([]);
  expect(
    await page.locator('.word').evaluate((el) => getComputedStyle(el).color),
  ).toBe('rgb(255, 0, 0)');
});

it('keeps empty edge rows and visible spaces inside a table (#953, #954)', async () => {
  await boot({
    Start: `<table><tr><td></td></tr>
      <tr><td><span>North&nbsp; </span></td><td>&nbsp;South&nbsp;</td></tr>
      <tr><td></td></tr><tr><td></td></tr></table>`,
  });
  expect(await page.evaluate(() => Story.observe().text)).toBe(
    '\nNorth\u00a0\t\u00a0South\u00a0\n\n',
  );
});

it('inherits whitespace inside SVG use instances (#835)', async () => {
  await boot({
    Start:
      '<svg><defs><g id="label"><text style="white-space:inherit">A  B</text></g></defs>' +
      '<use href="#label" style="white-space:pre"/></svg>',
  });
  expect(await page.evaluate(() => Story.observe().text)).toBe('A  B');
});

it('collapses pre-line spaces across inline nodes and preserves nonbreaking spaces (#835)', async () => {
  await boot({
    Start:
      '<span style="white-space:pre-line">A <b> B</b><i>&#10;</i>C&nbsp;&nbsp;D</span>',
  });
  expect(await page.locator('.passage').innerText()).toBe(
    'A B\nC\u00a0\u00a0D',
  );
  expect(await page.evaluate(() => Story.observe().text)).toBe(
    'A B\nC\u00a0\u00a0D',
  );
});

it('separates CSS blocks and block controls but keeps inline boxes contiguous (#836)', async () => {
  await boot({
    Start:
      '<style>.row { display:block }</style>' +
      '<span class="row">North: forest</span><story-row class="row"><p style="display:contents">South: lake</p></story-row>' +
      '<input style="display:block" value="Alice">' +
      '<p style="display:inline">Go</p><p style="display:contents">&#32;now</p>',
  });
  expect(await page.evaluate(() => Story.observe().text)).toBe(
    'North: forest\nSouth: lake\n[input: "Alice"]\nGo now',
  );
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('.row'))
      el.style.display = 'inline';
  });
  expect(await page.evaluate(() => Story.observe().text)).toContain(
    'North: forestSouth: lake',
  );
});

it.each([
  [
    '<span style="white-space:pre-line">A <b style="white-space:normal"> B</b></span>',
    'A B',
  ],
  ['<span style="white-space:pre-line">A </span><span> B</span>', 'A B'],
  [
    '<span style="white-space:pre-line">A <b style="white-space:pre"> </b> B</span>',
    'A   B',
  ],
  [
    '<span style="white-space:pre-wrap">A  </span><span>  </span><span style="display:block">B</span>',
    'A  \nB',
  ],
  [
    '<span style="white-space:pre-wrap">A<i style="white-space:normal">B  </i>\nC</span>',
    'AB \nC',
  ],
])('observes mixed CSS whitespace: %s (#835)', async (html, expected) => {
  await boot({ Start: html });
  expect(await page.locator('.passage').innerText()).toBe(expected);
  expect(await page.evaluate(() => Story.observe().text)).toBe(expected);
});

it('preserves noncollapsible normal-mode spacing in observations (#867)', async () => {
  await boot({
    Start:
      '<span style="display:block">&nbsp;&nbsp;A <b>&nbsp;B</b></span>' +
      '<span style="white-space:nowrap">C&#8194;&#8195;&#8239;&#12288;D</span>',
    StoryContext: '<span>Gold:&nbsp;&nbsp;3</span>',
    Popup: '<span>&nbsp;&nbsp;Dialog&nbsp;&nbsp;name</span>',
  });
  const expected = '\u00a0\u00a0A \u00a0B\nC\u2002\u2003\u202f\u3000D';
  expect(await page.locator('.passage').innerText()).toBe(expected);
  const seen = await page.evaluate(() => Story.observe());
  expect(seen.text).toBe(expected);
  expect(seen.context).toBe('Gold:\u00a0\u00a03');
  await page.evaluate(async () => {
    Story.openDialog('Popup');
    await Story.waitForActions();
  });
  expect(await page.evaluate(() => Story.observe().dialogs)).toEqual([
    { passage: 'Popup', text: '\u00a0\u00a0Dialog\u00a0\u00a0name' },
  ]);
});
