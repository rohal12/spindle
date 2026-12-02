import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storyHtml } from '../headless/story-html';
import type { StoryAPI } from '../../types/index';

declare const Story: StoryAPI;
let browser: Browser;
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

afterAll(async () => {
  await browser?.close();
});

async function boot(passages: Record<string, string>) {
  const page = await browser.newPage();
  const html = storyHtml(passages);
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  await page.setContent(
    template
      .replace('{{STORY_NAME}}', 'Variable regressions')
      .replace('{{STORY_DATA}}', () => data),
  );
  return page;
}

it('refreshes loop locals after symbol-keyed transient fields change (#814)', async () => {
  const page = await boot({
    StoryVariables: '',
    StoryTransients: '%items = [{ [Symbol.for("score")]: 1 }]',
    Start: `{for @item of %items}
{set @copied = String(@item[Symbol.for("score")])}
<span id="row">{@copied} / {print String(@item[Symbol.for("score")])}</span>
{/for}
{button "Update"}{set %items[0][Symbol.for("score")] = 2}{/button}
{button "Delete"}{set delete %items[0][Symbol.for("score")]}{/button}
{button "Add"}{set %items[0][Symbol.for("score")] = 3}{/button}`,
  });
  try {
    await page.waitForSelector('#row');
    expect(await page.locator('#row').textContent()).toBe('1 / 1');
    for (const [label, expected] of [
      ['Update', '2 / 2'],
      ['Delete', 'undefined / undefined'],
      ['Add', '3 / 3'],
    ]) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.waitForFunction(
        (expected) => document.querySelector('#row')?.textContent === expected,
        expected,
      );
      expect(await page.locator('#row').textContent()).toBe(expected);
    }
    expect(await page.locator('.error').count()).toBe(0);
  } finally {
    await page.close();
  }
});

it('constructs and destructures digit-leading shorthand keys in passage code (#809)', async () => {
  const page = await boot({
    StoryVariables: '$010 = 42\n$1x = 17\n$result = {}',
    Start:
      '{set $result = {$010, $1x}}' +
      '{set ({$010, $1x} = {"010": 9, "1x": 23})}' +
      '<span id="values">{print JSON.stringify($result)} {$010} {$1x}</span>',
  });
  await page.waitForSelector('#values');
  expect(await page.locator('#values').textContent()).toBe(
    '{"010":42,"1x":17} 9 23',
  );
  expect(await page.locator('.error').count()).toBe(0);
  await page.close();
});

it('commits symbol updates, additions and deletions from macros and buttons (#810)', async () => {
  const page = await boot({
    StoryVariables: '',
    StoryTransients:
      '%other = {n: 0}\n' +
      '%cache = {label: "before", [Symbol.for("score")]: 0, [Symbol.for("ref")]: {n: 0}}',
    Start:
      '{set %cache[Symbol.for("score")] = 2}' +
      '{set %cache[Symbol.for("ref")] = %other}' +
      '<span id="score">{print %cache[Symbol.for("score")]}</span>' +
      '{button "Add"}{set %cache[Symbol.for("extra")] = 3; %cache.label = "after"}{/button}' +
      '{button "Delete"}{set delete %cache[Symbol.for("score")]}{/button}',
  });
  await page.waitForSelector('#score');
  expect(await page.locator('#score').textContent()).toBe('2');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect(
    await page.evaluate(() => {
      const cache = Story.get('%cache') as Record<string | symbol, unknown>;
      return {
        label: cache.label,
        extra: cache[Symbol.for('extra')],
        hasScore: Object.prototype.hasOwnProperty.call(
          cache,
          Symbol.for('score'),
        ),
        sameReference: cache[Symbol.for('ref')] === Story.get('%other'),
      };
    }),
  ).toEqual({
    label: 'after',
    extra: 3,
    hasScore: false,
    sameReference: true,
  });
  expect(await page.locator('.error').count()).toBe(0);
  await page.close();
});
