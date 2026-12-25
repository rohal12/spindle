/**
 * E2E tests that need a real browser layout or a page refresh:
 * - #348: {type} reveals wrapped text in reading order;
 * - #342: a session or save of a passage the updated story lacks is not
 *   restored;
 * - #363: a dialog's focus trap skips controls a disabled fieldset disables;
 * - #389, #390: it skips closed details content and hidden radios.
 *
 * Compiles its own stories with the built format (global setup builds it).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'http';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { compileToFile } from '@rohal12/twee-ts';

/** Evaluate an expression with the page's `Story` API. */
const inPage = (expr: string) => page.evaluate(expr);

const projectRoot = resolve(import.meta.dirname!, '../..');
const IFID = '22222222-3333-4444-5555-666666666666';

const footer = '\n:: StoryVariables\n';

const header = `:: StoryTitle
Regression

:: StoryData
{"ifid":"${IFID}","format":"spindle","format-version":"0.1.0","start":"Start"}

`;

const LONG =
  'ABCDEFGHIJKLM NOPQRSTUVWXYZ abcdefghijklm nopqrstuvwxyz 0123456789 ' +
  'ABCDEFGHIJKLM NOPQRSTUVWXYZ abcdefghijklm nopqrstuvwxyz 0123456789';

const stories: Record<string, string> = {
  type: `${header}:: Start
{type 150ms}${LONG}{/type}
`,
  typeScaled: `${header}:: Start
<div style="transform: scale(2, 1.5)">{type 1000ms}ABCDE{/type}</div>
`,
  typeScaled3d: `${header}:: Start
<div style="transform: translateZ(1px) scale(2, 1.5)">{type 1000ms}ABCDE{/type}</div>
`,
  locked: `${header}:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
<fieldset disabled>
  <input id="locked" value="Unavailable">
</fieldset>
`,
  radios: `${header}:: StoryVariables
$choice = "a"

:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
{radiobutton $choice "a" "A"}
{radiobutton $choice "b" "B"}
`,
  manyRadios: `${header}:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
${'<input type="radio" name="choice">'.repeat(400)}
<button id="after">After</button>
`,
  skipped: `${header}:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
<button id="first">First</button><button tabindex="-1">Skip</button>
`,
  hint: `${header}:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
<button type="button" id="first">First</button>
<details>
  <summary id="summary">Hint</summary>
  <button type="button" id="concealed">Hidden until expanded</button>
</details>
`,
  hiddenRadio: `${header}:: StoryVariables
$class = ""

:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
<button type="button" id="first">First</button>
<div hidden>{radiobutton $class "locked" "Unavailable"}</div>
{radiobutton $class "warrior" "Warrior"}
{radiobutton $class "mage" "Mage"}
`,
  v1: `${header}:: Start
[[Old]]

:: Old
Old passage
`,
  v2: `${header}:: Start
Start passage

:: New
New passage
`,
};

let dir: string;
const formRadios = [
  ['external', '', '', 'external', 'other'],
  [
    'mixed',
    '<input id="inside" type="radio" name="color">',
    '',
    'inside',
    'external',
  ],
  [
    'checkedExternal',
    '<input id="inside" type="radio" name="color">',
    'checked',
    'external',
    'other',
  ],
] as const;
for (const [name, inside, checked] of formRadios) {
  stories[name] = `${header}:: Start
{dialog "Open"}Modal{/dialog}

:: Modal
<form id="prefs">${inside}</form>
<input id="external" type="radio" name="color" form="prefs" ${checked}>
<input id="other" type="radio" name="color" form="prefs">
<button id="after">After</button>
`;
}

let served = 'type';
let server: ReturnType<typeof createServer>;
let browser: Browser;
let page: Page;
let baseUrl: string;

beforeAll(async () => {
  dir = mkdtempSync(resolve(tmpdir(), 'spindle-e2e-'));
  for (const [name, twee] of Object.entries(stories)) {
    const src = resolve(dir, `${name}.twee`);
    writeFileSync(
      src,
      twee.includes(':: StoryVariables') ? twee : twee + footer,
    );
    await compileToFile({
      sources: [src],
      outFile: resolve(dir, `${name}.html`),
      formatPaths: [resolve(projectRoot, 'dist/storyformats')],
    });
  }
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(readFileSync(resolve(dir, `${served}.html`)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM || undefined,
  });
  page = await browser.newPage({ viewport: { width: 260, height: 700 } });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.close();
});

/** Rectangles of the clip path of the typewriter's text. */
const clipRects = () =>
  page.$eval(
    '.macro-type-inner',
    (el) => ((el as HTMLElement).style.clipPath.match(/M/gi) ?? []).length,
  );

describe('{type} with wrapped text (#348)', () => {
  it.each(['typeScaled', 'typeScaled3d'])(
    'clips in local coordinates under %s (#1018, #1030)',
    async (story) => {
      const view = await browser.newPage();
      const now = new Date('2026-01-01T00:00:00Z');
      await view.clock.install({ time: now });
      await view.clock.pauseAt(new Date(now.getTime() + 60_000));
      served = story;
      await view.goto(baseUrl);
      const text = view.locator('.macro-type-inner');
      await text.waitFor({ state: 'attached' });
      await view.clock.runFor(1200);
      expect(await text.getAttribute('data-type-revealed')).toBe('1');
      const { clip, localWidth, localHeight } = await text.evaluate(
        (element) => {
          const range = document.createRange();
          range.setStart(element.firstChild!, 0);
          range.setEnd(element.firstChild!, 1);
          const rect = range.getBoundingClientRect();
          return {
            clip: (element as HTMLElement).style.clipPath,
            localWidth: rect.width / 2,
            localHeight: rect.height / 1.5,
          };
        },
      );
      const match = clip.match(/h\s*([\d.]+)\s*v\s*([\d.]+)/);
      expect(Number(match?.[1])).toBeCloseTo(localWidth, 1);
      expect(Number(match?.[2])).toBeCloseTo(localHeight, 1);
      await view.close();
    },
  );

  it('reflows the clip when its container narrows between characters (#1010)', async () => {
    const view = await browser.newPage({
      viewport: { width: 650, height: 500 },
    });
    await view.clock.install();
    served = 'type';
    await view.goto(baseUrl);
    const text = view.locator('.macro-type-inner');
    await text.waitFor();
    await text.evaluate((element) => {
      const passage = element.closest<HTMLElement>('.passage')!;
      passage.style.width = '450px';
      passage.style.fontFamily = 'monospace';
    });
    await view.clock.pauseAt((await view.evaluate(() => Date.now())) + 200);
    await view.clock.runFor(3600);
    const clip = () =>
      text.evaluate(
        (element) =>
          ((element as HTMLElement).style.clipPath.match(/M/gi) ?? []).length,
      );
    expect(await clip()).toBe(1);
    const count = await text.getAttribute('data-type-revealed');
    await text.evaluate(
      (element) =>
        (element.closest<HTMLElement>('.passage')!.style.width = '130px'),
    );
    await expect.poll(clip).toBeGreaterThan(1);
    expect(await text.getAttribute('data-type-revealed')).toBe(count);
    expect(view.viewportSize()?.width).toBe(650);
    await view.close();
  });

  it('reveals whole lines in reading order, then everything', async () => {
    served = 'type';
    await page.goto(baseUrl);
    await page.waitForSelector('.macro-type-inner');

    const seen: number[] = [];
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(400);
      if (await page.$('.macro-type-done')) break;
      seen.push(await clipRects());
    }
    // Several lines were laid out, and the revealed boxes grew line by line
    // (the old clip was one horizontal percentage of the whole box)
    expect(Math.max(...seen)).toBeGreaterThan(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    await page.waitForSelector('.macro-type-done', { timeout: 30_000 });
    const clip = await page.$eval(
      '.macro-type-inner',
      (el) => (el as HTMLElement).style.clipPath,
    );
    expect(clip).toBe('');
  });
});

describe('a story updated since the session was made (#342)', () => {
  const text = () => page.textContent('body');

  it('starts the updated story instead of restoring a removed passage', async () => {
    served = 'v1';
    await page.goto(baseUrl);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(baseUrl);
    await page.click('a.macro-link:has-text("Old")');
    await page.waitForSelector('text=Old passage');

    served = 'v2';
    await page.reload();
    await page.waitForSelector('text=Start passage');
    expect(await text()).not.toContain('not found');
    expect(await inPage('Story.passage')).toBe('Start');
  });

  it('rejects loading a save of a removed passage and keeps the game', async () => {
    served = 'v1';
    await page.goto(baseUrl);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(baseUrl);
    await page.click('a.macro-link:has-text("Old")');
    await page.waitForSelector('text=Old passage');
    await inPage("Story.save('old')");

    served = 'v2';
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(baseUrl);
    await page.waitForSelector('text=Start passage');
    const rejected = await inPage(
      'Story.load("old").then(() => false, () => true)',
    );
    expect(rejected).toBe(true);
    expect(await inPage('Story.passage')).toBe('Start');
    expect(await text()).not.toContain('not found');
  });
});

describe('a dialog with a disabled fieldset (#363)', () => {
  const activeIsClose = () =>
    page.evaluate(() =>
      document.activeElement?.classList.contains('dialog-close'),
    );

  it('keeps focus on the only enabled control', async () => {
    served = 'locked';
    await page.goto(baseUrl);
    await page.click('button:has-text("Open")');
    await page.waitForSelector('.dialog-panel');
    // Initial focus is inside the dialog, not on the opener behind it
    expect(
      await page.evaluate(() =>
        document
          .querySelector('.dialog-panel')!
          .contains(document.activeElement),
      ),
    ).toBe(true);

    await page.focus('.dialog-close');
    await page.keyboard.press('Tab');
    expect(await activeIsClose()).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect(await activeIsClose()).toBe(true);
  });
});

describe('a dialog trap follows the real tab stops (#373)', () => {
  const insidePanel = () =>
    page.evaluate(() =>
      document.querySelector('.dialog-panel')!.contains(document.activeElement),
    );
  const open = async (story: string) => {
    served = story;
    await page.goto(baseUrl);
    await page.click('button:has-text("Open")');
    await page.waitForSelector('.dialog-panel');
  };

  it('wraps from the checked radio of a group', async () => {
    await open('radios');
    expect(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement;
        return el.type === 'radio' && el.checked;
      }),
    ).toBe(true);
    await page.keyboard.press('Tab');
    expect(await insidePanel()).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect(await insidePanel()).toBe(true);
  });

  const activeId = () => page.evaluate(() => document.activeElement?.id);

  it('bounds radio-group work on open and Tab and refreshes live state (#718)', async () => {
    served = 'manyRadios';
    await page.goto(baseUrl);
    await page.evaluate(() => {
      const original = window.getComputedStyle;
      (window as any).styleReads = 0;
      window.getComputedStyle = function (...args) {
        (window as any).styleReads++;
        return original.apply(this, args);
      };
    });
    await page.click('button:has-text("Open")');
    expect(await page.evaluate(() => (window as any).styleReads)).toBeLessThan(
      40_000,
    );
    expect(
      await page
        .locator('input')
        .first()
        .evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await page.evaluate(() => {
      (window as any).styleReads = 0;
    });
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('after');
    expect(await page.evaluate(() => (window as any).styleReads)).toBeLessThan(
      40_000,
    );
    await page.evaluate(() => {
      const radios = document.querySelectorAll<HTMLInputElement>('input');
      radios[399]!.checked = true;
    });
    await page.keyboard.press('Shift+Tab');
    expect(
      await page
        .locator('input')
        .last()
        .evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await page.keyboard.press('Tab');
    await page.evaluate(() => {
      document.querySelectorAll<HTMLInputElement>('input')[399]!.hidden = true;
    });
    await page.keyboard.press('Shift+Tab');
    expect(
      await page
        .locator('input')
        .first()
        .evaluate((el) => el === document.activeElement),
    ).toBe(true);
  });

  it.each(formRadios)(
    'reaches %s form-associated radios and preserves native arrow navigation (#688)',
    async (name, _inside, _checked, first, next) => {
      await open(name);
      expect(await activeId()).toBe(first);
      await page.keyboard.press('ArrowRight');
      expect(await activeId()).toBe(next);
      expect(
        await page.$eval(`#${next}`, (el) => (el as HTMLInputElement).checked),
      ).toBe(true);
      await page.keyboard.press('Tab');
      expect(await activeId()).toBe('after');
      await page.keyboard.press('Shift+Tab');
      expect(await activeId()).toBe(next);
    },
  );

  it('wraps from the summary of a closed details element (#389)', async () => {
    await open('hint');
    await page.focus('#first');
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('summary');
    await page.keyboard.press('Tab');
    expect(await insidePanel()).toBe(true);
  });

  it('reaches a radio group whose first member is hidden (#390)', async () => {
    await open('hiddenRadio');
    await page.focus('#first');
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement;
        return el.type === 'radio' && el.closest('label')!.textContent!.trim();
      }),
    ).toBe('Warrior');
  });

  it('ignores controls with a negative tabindex', async () => {
    await open('skipped');
    await page.focus('#first');
    await page.keyboard.press('Tab');
    expect(await insidePanel()).toBe(true);
  });
});
