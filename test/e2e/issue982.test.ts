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

:: Widgets [widget]
{widget "say" @who}<span class="say">{@children}</span>{/widget}

:: Code [script]
Story.defineMacro({ name: 'record', render: () => null });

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
