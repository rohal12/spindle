// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { Window } from 'happy-dom';
import { bootStory } from '../../src/headless';
import { storyHtml } from './story-html';

it('delivers one story load after assets and API initialization on a fresh host (#868)', async () => {
  const server = createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, {
        'Content-Type': 'text/javascript',
        'Access-Control-Allow-Origin': '*',
      });
      response.end('globalThis.loadAssetReady = true;');
    }, 30);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const host = new Window();
  expect(host.document.readyState).toBe('interactive');
  vi.stubGlobal('document', host.document);
  for (const name of [
    'addEventListener',
    'removeEventListener',
    'dispatchEvent',
  ] as const)
    vi.stubGlobal(name, host[name]);
  try {
    const Story = await bootStory({
      html: storyHtml({
        StoryVariables: '$loads = 0',
        Start: 'Loads {$loads}',
      }).replace(
        '<body>',
        `<head><script>
          globalThis.freshLoads = [];
          window.addEventListener('load', () => {
            globalThis.freshLoads.push(document.readyState + ':' + !!window.Story + ':' + !!globalThis.loadAssetReady);
            if (window.Story) Story.set('loads', Story.get('loads') + 1);
          });
        </script><script src="http://127.0.0.1:${address.port}/asset.js"></script></head><body>`,
      ),
    });
    await host.happyDOM.whenAsyncComplete();
    expect((globalThis as Record<string, unknown>).freshLoads).toEqual([
      'complete:true:true',
    ]);
    expect(Story.observe().text).toBe('Loads 1');
    expect(Story.observe().errors).toEqual([]);
  } finally {
    await host.happyDOM.abort();
    vi.unstubAllGlobals();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
