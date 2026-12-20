// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('boots source headless modules with document-relative imports (#815)', async () => {
  // Vitest installs synchronous Node hooks; serving from another thread
  // keeps the fixture responsive while those hooks wait on module loading.
  const server = new Worker(
    `
    const { createServer } = require('node:http');
    const { parentPort } = require('node:worker_threads');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end('export const value = 73;');
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `,
    { eval: true },
  );
  try {
    const [port] = await once(server, 'message');
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '$health = globalThis.sourceHeadValue || 0',
        Start: 'Health: {$health}',
      }).replace(
        '<body>',
        `<head><base href="http://127.0.0.1:${port}/assets/">
          <script type="module">#!/usr/bin/env node
            import { value } from './value.js';
            globalThis.sourceHeadValue = import.meta.url === document.baseURI ? value : -1;</script>
        </head><body>`,
      ),
    });
    expect(Story.observe().text).toBe('Health: 73');
    expect(Story.observe().errors).toEqual([]);
  } finally {
    await server.terminate();
  }
});
