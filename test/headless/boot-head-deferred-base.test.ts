// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('captures a deferred classic script URL between earlier and later base changes (#881)', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/javascript',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(`globalThis.deferredAsset = ${JSON.stringify(req.url)};
      globalThis.deferredPhase = document.readyState;
      globalThis.deferredOrder += 'deferred';`);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '$asset = globalThis.deferredAsset || ""',
        Start: 'Asset: {$asset}',
      }).replace(
        '<body>',
        `<head><base href="http://127.0.0.1:${port}/initial/">
          <script>document.querySelector('base').href = 'http://127.0.0.1:${port}/encounter/';
            globalThis.deferredOrder = '';</script>
          <script defer src="setup.js"></script>
          <script>document.querySelector('base').href = 'http://127.0.0.1:${port}/later/';
            globalThis.deferredOrder += 'classic,';</script>
        </head><body>`,
      ),
    });
    expect(Story.observe().text).toBe('Asset: /encounter/setup.js');
    expect(Story.observe().errors).toEqual([]);
    expect(globalThis).toHaveProperty('deferredOrder', 'classic,deferred');
    expect(globalThis).toHaveProperty('deferredPhase', 'interactive');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
