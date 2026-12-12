/** Native handlers need Chromium: happy-dom does not execute them. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { readFileSync } from 'node:fs';
import { storyHtml } from '../headless/story-html';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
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
  page = await browser.newPage();
});
afterAll(async () => {
  await browser?.close();
});

it('observes handler/script prototype mutations and a non-code attribute control (#854)', async () => {
  const { htmlExecutableSources, analyzeCodeEffectsBatch } = (await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  )) as typeof import('../../src/tooling');
  const markup =
    '<script>Array.prototype.scriptMutation = 6;</script>' +
    '<button id="native" onclick="Array.prototype.nativeMutation = 7">Native</button>' +
    '<button id="encoded" onclick="Array.prototype.encodedMutation &#61; 8">Encoded</button>' +
    '<button id="interpolated" onclick="Array.prototype.interpolatedMutation = {$n}">Interpolated</button>' +
    '<button id="control" title="Array.prototype.controlMutation = 9">Control</button>';
  const extraction = htmlExecutableSources(markup);
  expect(extraction.unknown.map(({ reason }) => reason)).toEqual([
    'interpolation',
  ]);
  expect(
    analyzeCodeEffectsBatch(extraction.sources, {}).flatMap(
      ({ uncertain }) => uncertain,
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ reason: 'prototype-write' }),
    ]),
  );
  const html = storyHtml({
    Start: markup,
    StoryVariables: '$arr = []\n$n = 10',
  });
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  await page.route('http://spindle.test/html-effects.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: template
        .replace('{{STORY_NAME}}', 'HTML effects')
        .replace('{{STORY_DATA}}', () => data),
    }),
  );
  await page.goto('http://spindle.test/html-effects.html');
  await page.waitForSelector('#native');
  const mutations = () =>
    page.evaluate(() => {
      const arr = Story.get('arr') as Record<string, unknown>;
      return [
        'scriptMutation',
        'nativeMutation',
        'encodedMutation',
        'interpolatedMutation',
        'controlMutation',
      ].map((name) => ({
        inherited: arr[name] ?? null,
        prototype:
          (Array.prototype as unknown as Record<string, unknown>)[name] ?? null,
        own: Object.prototype.hasOwnProperty.call(arr, name),
      }));
    });
  expect(await mutations()).toEqual([
    { inherited: 6, prototype: 6, own: false },
    { inherited: null, prototype: null, own: false },
    { inherited: null, prototype: null, own: false },
    { inherited: null, prototype: null, own: false },
    { inherited: null, prototype: null, own: false },
  ]);
  for (const id of ['native', 'encoded', 'interpolated', 'control'])
    await page.click('#' + id);
  expect(await mutations()).toEqual([
    { inherited: 6, prototype: 6, own: false },
    { inherited: 7, prototype: 7, own: false },
    { inherited: 8, prototype: 8, own: false },
    { inherited: 10, prototype: 10, own: false },
    { inherited: null, prototype: null, own: false },
  ]);
  expect(await page.evaluate(() => Story.observe().errors)).toEqual([]);
});
