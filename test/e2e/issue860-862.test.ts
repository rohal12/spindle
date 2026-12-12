/** Compare exactly the same compiled document in Chromium and play sessions. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storyHtml } from '../headless/story-html';
import type { StoryAPI } from '../../types/index';
import type * as Play from '../../types/play';

declare const Story: StoryAPI;
const { openPlaySession } = (await import(
  pathToFileURL(resolve('dist/pkg/play.js')).href
)) as typeof Play;
let browser: Browser;
let page: Page;
let template: string;
let base: string;
const documents = new Map<string, string>();
const server = createServer((req, res) => {
  if (req.url === '/config.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"score":7}');
    return;
  }
  const html = documents.get(req.url!);
  res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html' });
  res.end(html ?? 'Missing document');
});

beforeAll(async () => {
  const format = readFileSync('dist/format.js', 'utf8');
  template = JSON.parse(
    format.slice(format.indexOf('(') + 1, format.lastIndexOf(')')),
  ).source;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM || undefined,
  });
  page = await browser.newPage();
});
afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) => server.close(() => done()));
});

async function compare(head: string, expected: string): Promise<void> {
  const story = storyHtml({
    StoryVariables: '$score = globalThis.headValue || 0\n$boots = 0',
    StoryInit: '{set $boots += 1}',
    Start: 'Score {$score}',
  });
  const data = story.slice(
    story.indexOf('<tw-storydata'),
    story.indexOf('</tw-storydata>') + '</tw-storydata>'.length,
  );
  const html = template
    .replace('{{STORY_NAME}}', 'Head parity')
    .replace('{{STORY_DATA}}', () => data)
    .replace('<head>', () => `<head><base href="${base}/">${head}`);
  const path = `/story-${documents.size}.html`;
  documents.set(path, html);
  await page.goto(base + path);
  await page.waitForFunction(() => window.Story?.passage === 'Start');
  const session = await openPlaySession({ html, trusted: true });
  try {
    const observation = await session.observe();
    expect(observation.errors).toEqual([]);
    expect(observation.text).toBe(expected);
    expect(await session.get(['boots'])).toEqual({ boots: 1 });
    expect(await page.evaluate(() => Story.observe().text)).toBe(expected);
    expect(await page.evaluate(() => Story.get('boots'))).toBe(1);
  } finally {
    await session.close();
  }
}

it.each([
  ['text/javascript', true],
  ['text/javascript1.0', true],
  ['text/javascript1.5', true],
  ['text/jscript', true],
  ['text/livescript', true],
  ['application/x-ecmascript', true],
  [' TEXT/JAVASCRIPT ', true],
  ['text/javascript; charset=utf-8', false],
  ['text/javascript1.6', false],
  ['application/json', false],
])(
  'matches Chromium script execution for type %s (#861)',
  async (type, runs) => {
    await compare(
      `<script type="${type}">globalThis.headValue = 7;</script>`,
      runs ? 'Score 7' : 'Score 0',
    );
  },
);

it('imports an HTTP JSON dependency in both hosts (#860)', async () => {
  await compare(
    `<script type="module">import config from './config.json' with { type: 'json' }; globalThis.headValue = config.score;</script>`,
    'Score 7',
  );
});

it('runs author DOMContentLoaded initialization after boot in both hosts (#862)', async () => {
  await compare(
    `<script>
      document.addEventListener('DOMContentLoaded', () => {
        if (document.readyState !== 'interactive') throw new Error('wrong readiness');
        Story.set('score', 7);
        Promise.resolve().then(() => Promise.resolve().then(() => {
          Story.set('score', document.readyState === 'interactive' ? 7 : 9);
        }));
      }, { once: true });
    </script>`,
    'Score 7',
  );
});
