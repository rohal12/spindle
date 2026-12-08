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

async function boot(passages: Record<string, string>) {
  const html = storyHtml({ StoryVariables: '', ...passages });
  const data = html.slice(
    html.indexOf('<tw-storydata'),
    html.indexOf('</tw-storydata>') + 15,
  );
  await page.route('http://spindle.test/review.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: template
        .replace('{{STORY_NAME}}', 'State regression tests')
        .replace('{{STORY_DATA}}', () => data),
    }),
  );
  await page.goto('http://spindle.test/review.html');
  await page.waitForSelector('.passage');
  await page.evaluate(() => Story.waitForActions());
}

it('loads array elements over inherited accessors without invoking them (#829)', async () => {
  await boot({ StoryVariables: '$bag = null', Start: 'Ready' });
  expect(
    await page.evaluate(async () => {
      let calls = 0;
      class Inventory extends Array<unknown> {}
      Object.defineProperties(Inventory.prototype, {
        '0': {
          get() {
            calls++;
            return 'fallback';
          },
        },
        '1': {
          set() {
            calls++;
          },
        },
      });
      Story.registerClass('Inventory', Inventory);
      const bag = new Inventory(5);
      const item = { name: 'sword' };
      for (const index of ['0', '1'])
        Object.defineProperty(bag, index, {
          value: item,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      bag[3] = bag;
      Story.set('bag', bag);
      Story.recordMoment();
      await Story.save('inventory');
      Story.set('bag', null);
      await Story.load('inventory');
      const restored = Story.get('bag') as Inventory;
      return {
        calls,
        length: restored.length,
        keys: Object.keys(restored),
        sameItem: restored[0] === restored[1],
        self: restored[3] === restored,
        item: restored[0],
        subclass: restored instanceof Inventory,
      };
    }),
  ).toEqual({
    calls: 0,
    length: 5,
    keys: ['0', '1', '3'],
    sameItem: true,
    self: true,
    item: { name: 'sword' },
    subclass: true,
  });
});

it('preserves registered collection symbol metadata and mutation aliases (#830)', async () => {
  await boot({
    StoryTransients: '%cache = null\n%other = {n: 0}',
    Start:
      'Ready {button "Update"}{set %cache[Symbol.for("score")] = 2; %cache[Symbol.for("ref")] = %other}{/button}',
  });
  await page.evaluate(() => {
    class Cache extends Map<string, number> {}
    Story.registerClass('Cache', Cache);
    const cache = Object.assign(new Cache([['sword', 1]]), {
      [Symbol.for('score')]: 42,
    });
    Story.set('%cache', cache);
  });
  expect(
    await page.evaluate(
      () =>
        (Story.get('%cache') as Record<symbol, unknown>)[Symbol.for('score')],
    ),
  ).toBe(42);
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  expect(
    await page.evaluate(() => {
      const cache = Story.get('%cache') as Map<string, number> &
        Record<symbol, unknown>;
      // Registered instances are returned as protective copies, so compare
      // aliases within one graph through the mutation result instead.
      return {
        score: cache[Symbol.for('score')],
        entries: [...cache],
        ref: cache[Symbol.for('ref')],
      };
    }),
  ).toEqual({ score: 2, entries: [['sword', 1]], ref: { n: 0 } });
  expect(await page.locator('.error').count()).toBe(0);
});

it('bounds wide closed-details observations and sees live summary changes (#831)', async () => {
  await boot({ Start: 'Ready' });
  const result = await page.evaluate(() => {
    const details = document.createElement('details');
    details.innerHTML =
      '<span>hidden</span>'.repeat(8000) +
      '<summary>Summary' +
      '<b>shown</b>'.repeat(1000) +
      '</summary><summary>Second</summary>';
    document.querySelector('.passage')!.append(details);
    const started = performance.now();
    const text = Story.observe().text;
    const elapsed = performance.now() - started;
    const second = details.lastElementChild!;
    details.prepend(second);
    const reordered = Story.observe().text;
    second.remove();
    const removed = Story.observe().text;
    details.open = true;
    const opened = Story.observe().text;
    return { elapsed, text, reordered, removed, opened };
  });
  expect(result.elapsed).toBeLessThan(1500);
  expect(result.text).toContain('Summary' + 'shown'.repeat(1000));
  expect(result.text).not.toContain('hidden');
  expect(result.reordered).toContain('Second');
  expect(result.reordered).not.toContain('Summary');
  expect(result.removed).toContain('Summary');
  expect(result.opened).toContain('hidden');
});

it('preserves read-only identity in loop sets, do bodies and widget arguments (#832)', async () => {
  await boot({
    StoryVariables: '$items = [{name: "sword"}]',
    StoryInit:
      '{widget "position" @arg}{set @same = @arg === $items[0]}{do}@index = $items.indexOf(@arg); @has = $items.includes(@arg){/do}<span id="widget">{@same} / {@index} / {@has}</span>{/widget}',
    Start:
      '{for @item of $items}{set @same = @item === $items[0]}{set @index = $items.indexOf(@item)}<span id="loop">{@same} / {@index} / {print @item === $items[0]}</span>{/for}{position $items[0]}',
  });
  expect(await page.locator('#loop').textContent()).toBe('true / 0 / true');
  expect(await page.locator('#widget').textContent()).toBe('true / 0 / true');
  expect(await page.locator('.error').count()).toBe(0);
});

it('retains loop and widget source identities after local object assignments (#840)', async () => {
  await boot({
    StoryVariables: '$items = [{name: "sword"}]',
    StoryInit:
      '{widget "retain" @item}{set @copy = @item}<span id="retained-widget">{print @item === $items[0]} / {print @copy === $items[0]} / {print $items.indexOf(@item)}</span>{/widget}',
    Start:
      '{for @item of $items}{set @before = @item === $items[0]}{set @copy = @item}{set @after = @item === $items[0]}<span id="retained-loop">{@before} / {@after} / {print @item === $items[0]} / {print @copy === $items[0]} / {print $items.includes(@copy)}</span>{/for}{retain $items[0]}',
  });
  expect(await page.locator('#retained-loop').textContent()).toBe(
    'true / true / true / true / true',
  );
  expect(await page.locator('#retained-widget').textContent()).toBe(
    'true / true / 0',
  );
  expect(await page.locator('.error').count()).toBe(0);
});
