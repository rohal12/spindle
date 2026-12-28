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
  await page.route('http://spindle.test/load-mutation.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: template
        .replace('{{STORY_NAME}}', 'Mutation and load regressions')
        .replace('{{STORY_DATA}}', () => data),
    }),
  );
  await page.goto('http://spindle.test/load-mutation.html');
  await page.waitForSelector('.passage');
  await page.evaluate(() => Story.waitForActions());
}

it('executes a wide mutation literal after startup validation (#843)', async () => {
  await boot({
    StoryVariables: '$items = []',
    Start: '{set $items = [' + '0,'.repeat(130000) + '0]}{$items.length}',
  });
  expect(await page.locator('.passage').textContent()).toBe('130001');
  expect(await page.evaluate(() => Story.observe().errors)).toEqual([]);
});

it.each([
  ['save:quicksave', 'put', 'QuickSave', 'F6'],
  ['load:quickload', 'get', 'QuickLoad', 'F9'],
] as const)(
  'rejects %s on storage failure while clicks and hotkeys show it (#844)',
  async (action, method, label, key) => {
    await boot({ Start: 'Ready' });
    await page.evaluate(() => Story.save());
    await page.evaluate(() => Story.waitForActions());
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    expect(
      await page.evaluate(
        async ({ action, method }) => {
          const original = IDBObjectStore.prototype[method];
          Object.defineProperty(IDBObjectStore.prototype, method, {
            configurable: true,
            writable: true,
            value: function (this: IDBObjectStore, ...args: unknown[]) {
              if (this.name === 'saves') throw new Error('Storage unavailable');
              return Reflect.apply(original, this, args);
            },
          });
          try {
            await Story.performAction(action);
            return 'fulfilled';
          } catch (error) {
            return (error as Error).message;
          }
        },
        { action, method },
      ),
    ).toBe('Storage unavailable');

    page.on('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect
      .poll(() => page.locator('.spindle-error-banner').textContent())
      .toContain('×2');
    await page.keyboard.press(key);
    await expect
      .poll(() => page.locator('.spindle-error-banner').textContent())
      .toContain('×3');
    expect(errors).toEqual([]);
  },
);

it('keeps the current playthrough when beforeload throws (#845)', async () => {
  await boot({ StoryVariables: '$hp = 100', Start: 'Ready', Room: 'Room' });
  expect(
    await page.evaluate(async () => {
      await Story.save('old');
      const first = (await Story.exportSave('old'))!.save.meta.playthroughId;
      Story.restart();
      await Story.waitForActions();
      Story.set('hp', 75);
      await Story.save('current');
      const second = (await Story.exportSave('current'))!.save.meta
        .playthroughId;
      const off = Story.on('beforeload', () => {
        throw new Error('load aborted');
      });
      let message = '';
      const loaded = Story.load('old');
      const saved = Story.save('queued');
      try {
        await loaded;
      } catch (error) {
        message = (error as Error).message;
      }
      off();
      await saved;
      await Story.save('after');
      return {
        distinct: first !== second,
        message,
        hp: Story.get('hp'),
        passage: Story.passage,
        queuedInCurrent:
          (await Story.exportSave('queued'))!.save.meta.playthroughId ===
          second,
        afterInCurrent:
          (await Story.exportSave('after'))!.save.meta.playthroughId === second,
      };
    }),
  ).toEqual({
    distinct: true,
    message: 'load aborted',
    hp: 75,
    passage: 'Start',
    queuedInCurrent: true,
    afterInCurrent: true,
  });
});

it('saves the game loaded through the Saves dialog when both actions are queued (#1123)', async () => {
  await boot({ Start: 'Ready', Hall: 'The hall' });
  const loadedPlaythrough = await page.evaluate(async () => {
    Story.goto('Hall');
    await Story.waitForActions();
    await Story.save('hall');
    const playthrough = (await Story.exportSave('hall'))!.save.meta
      .playthroughId;
    Story.restart();
    await Story.waitForActions();
    return playthrough;
  });
  await page.getByRole('button', { name: 'Saves', exact: true }).click();
  const load = page
    .locator('.save-slot')
    .filter({ hasText: 'Hall' })
    .getByRole('button', { name: 'Load', exact: true });
  expect(
    await load.evaluate(async (button: HTMLButtonElement) => {
      button.click();
      await Story.save('concurrent');
      return {
        loaded: Story.passage,
        saved: (await Story.getSaveInfo('concurrent'))?.passage,
        playthrough: (await Story.exportSave('concurrent'))?.save.meta
          .playthroughId,
      };
    }),
  ).toEqual({ loaded: 'Hall', saved: 'Hall', playthrough: loadedPlaythrough });
});

it.each(['+ New Save', 'Save Here'])(
  'captures the loaded game when %s is queued behind a load (#1127)',
  async (label) => {
    await boot({ Start: 'Ready', Hall: 'The hall' });
    await page.evaluate(async () => {
      Story.goto('Hall');
      await Story.waitForActions();
      await Story.save('hall');
      Story.restart();
      await Story.waitForActions();
      await Story.save('outgoing');
      Story.on('beforesave', () => {
        document.body.dataset.savedPassage = Story.passage;
      });
    });
    await page.getByRole('button', { name: 'Saves', exact: true }).click();
    const manager = page.locator('.save-manager');
    await manager.getByRole('button', { name: 'Save', exact: true }).click();
    await manager
      .getByRole('button', { name: label, exact: true })
      .evaluate(async (button: HTMLButtonElement) => {
        const loading = Story.load('hall');
        button.click();
        await loading;
      });
    const current = manager.locator('.playthrough-group').filter({
      has: page.getByText('(current)', { exact: false }),
    });
    await expect
      .poll(() =>
        current.locator('.save-slot-meta span:first-child').allTextContents(),
      )
      .toEqual(['Hall', 'Hall']);
    expect(await page.locator('body').getAttribute('data-saved-passage')).toBe(
      'Hall',
    );
    if (label === 'Save Here') {
      expect(
        await page.evaluate(async () => ({
          passage: (await Story.getSaveInfo('outgoing'))?.passage,
          samePlaythrough:
            (await Story.exportSave('outgoing'))?.save.meta.playthroughId ===
            (await Story.exportSave('hall'))?.save.meta.playthroughId,
        })),
      ).toEqual({ passage: 'Hall', samePlaythrough: true });
    }
  },
);
