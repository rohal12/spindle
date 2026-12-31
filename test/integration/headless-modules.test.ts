// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type * as Play from '../../types/play';
import { storyHtml } from '../headless/story-html';

const playUrl = pathToFileURL(resolve('dist/pkg/play.js')).href;
const { openPlaySession } = (await import(playUrl)) as typeof Play;
let base: string;
const requests: string[] = [];
let markStoryReady!: () => void;
const storyReady = new Promise<void>((resolve) => {
  markStoryReady = resolve;
});
let markDomReady!: () => void;
const domReady = new Promise<void>((resolve) => {
  markDomReady = resolve;
});
const sources: Record<string, string> = {
  '/assets/main.js': `import { value } from './value.js';
    globalThis.headValue = value;
    globalThis.moduleUrl = import.meta.url;`,
  '/assets/value.js': `globalThis.valueRuns = (globalThis.valueRuns || 0) + 1;
    export const value = 73;`,
  '/assets/dynamic.js': `export const value = 9;`,
  '/assets/cycle-a.js': `import { b } from './cycle-b.js';
    export const a = 1; export function sum() { return a + b; }`,
  '/assets/cycle-b.js': `import { a } from './cycle-a.js';
    export const b = 2; export function read() { return a; }`,
  '/assets/throws.js': `throw new Error('author module failed');`,
  '/assets/suspended.js': `await new Promise(resolve => { window.resumeModule = resolve; });`,
  '/assets/classic.js': `globalThis.headValue = 10;`,
  '/assets/classic-import.js': `globalThis.classicImport = import('./value.js').then(m => m.value);`,
  '/assets/plain.js': 'globalThis.headValue = 17;',
  '/assets/typed.js': 'globalThis.headValue = 17;',
  '/assets/with-dependency.js': `import './missing-child.js';`,
  '/assets/config.json': '{"score":7}',
  '/assets/json.js': `import config from './config.json' with { type: 'json' };
    globalThis.headValue = config.score;`,
  '/selected/main.js': `import { value } from './value.js'; globalThis.headValue = value;`,
  '/selected/value.js': `export const value = 91;`,
  '/mapped/entry.js': `export { value } from 'feature';`,
  '/assets/async-entry.js': `import './async-module.js';`,
  '/assets/resolve.js': `
    const resolve = import.meta.resolve;
    globalThis.resolvedUrls = [resolve('./optional.js'), resolve('optional'), resolve('../redirect.js')];
  `,
};
const server = createServer((req, res) => {
  const url = req.url!;
  requests.push(url);
  if (url === '/assets/dom-ready') {
    markDomReady();
    res.writeHead(204).end();
    return;
  }
  if (url === '/assets/async-module.js') {
    const finish = () =>
      res
        .writeHead(200, { 'Content-Type': 'text/javascript' })
        .end('window.asyncScore = 8;');
    const fallback = setTimeout(finish, 3000);
    void domReady.then(() => {
      clearTimeout(fallback);
      if (!res.writableEnded) finish();
    });
    return;
  }
  if (url === '/assets/async.js') {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(
        `window.asyncScore = Number(document.querySelector('#later')?.content || 0);`,
      );
    }, 150);
    return;
  }
  if (url === '/assets/async-failure.js') {
    void storyReady.then(() => {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(`throw Error('async classic script failed');`);
    });
    return;
  }
  if (url === '/assets/story-ready') {
    markStoryReady();
    res.writeHead(204).end();
    return;
  }
  if (url === '/redirect.js') {
    res.writeHead(302, { location: '/assets/main.js' }).end();
    return;
  }
  if (url === '/classic-redirect.js') {
    res.writeHead(302, { location: '/assets/classic-import.js' }).end();
    return;
  }
  const source = sources[url];
  const contentType =
    url === '/assets/plain.js'
      ? 'text/plain'
      : url === '/assets/typed.js'
        ? 'Application/JavaScript; charset=utf-8'
        : url.endsWith('.json')
          ? 'application/json'
          : 'text/javascript';
  res.writeHead(source === undefined ? 404 : 200, {
    'Content-Type': contentType,
  });
  res.end(source ?? 'Missing module');
});

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

function html(head: string): string {
  return storyHtml({
    StoryVariables: '$health = globalThis.headValue || 0',
    Start: 'Health: {$health}',
  }).replace(
    '<body>',
    `<head><base href="${base}/assets/">${head}</head><body>`,
  );
}

it('continues boot and fires an error for scripts with empty sources (#1223)', async () => {
  const firstRequest = requests.length;
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/empty-source-story.html`,
    html: html(`
      <script>globalThis.errors = [];</script>
      <script src="" onerror="errors.push('classic')">throw new Error('inline');</script>
      <script type="module" src="" onerror="errors.push('module')">throw new Error('inline');</script>
      <script async src="" onerror="errors.push('async')"></script>
      <script>
        window.addEventListener('load', () => {
          Story.set('health', errors.sort().join(','));
        });
      </script>
    `),
  });
  try {
    expect(await session.get(['health'])).toEqual({
      health: 'async,classic,module',
    });
    expect(requests.slice(firstRequest)).toEqual([]);
  } finally {
    await session.close();
  }
});

it('rejects packaged play when embedded Story JavaScript throws (#1060)', async () => {
  await expect(
    openPlaySession({
      trusted: true,
      html: html('').replace(
        '</tw-storydata>',
        `<script type="text/twine-javascript">throw new Error('author setup failed');</script></tw-storydata>`,
      ),
    }),
  ).rejects.toThrow('Story JavaScript: author setup failed');
});

it('fires load on retained external script elements before window load (#1001)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script>
        const completed = [];
        document.addEventListener('load', event => {
          if (event.target.localName !== 'script') return;
          if (document.currentScript !== null || event.bubbles || event.cancelable) return;
          if (event.target.id === 'classic' && globalThis.headValue !== 10) return;
          if (event.target.id === 'module' && globalThis.headValue !== 73) return;
          if (event.target.id === 'suspended') window.resumeModule();
          completed.push(event.target.id);
        }, true);
        window.addEventListener('load', () => {
          Story.set('health', completed.sort().join('/'));
        });
      </script>
      <script id="classic" src="classic.js"></script>
      <script id="defer" defer src="classic.js"></script>
      <script id="async" async src="async.js"></script>
      <script id="module" type="module" src="main.js"></script>
      <script id="suspended" type="module" src="suspended.js"></script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe(
      'Health: async/classic/defer/module/suspended',
    );
  } finally {
    await session.close();
  }
});

it('runs authored script load handlers with their element and lexical scope (#1007)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script>
        const loaded = [];
        window.addEventListener('load', () => Story.set('health', loaded.join('/')));
      </script>
      <script id="classic" src="classic.js" onload="loaded.push(this.id + ':' + event.type)"></script>
      <script id="module" type="module" src="main.js" onload="loaded.push(this.id + ':' + globalThis.headValue)"></script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe(
      'Health: classic:load/module:73',
    );
  } finally {
    await session.close();
  }
});

it('starts async modules during parsing and waits for them only at window load (#1005)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script>
        let readyScore;
        document.addEventListener('DOMContentLoaded', () => {
          readyScore = window.asyncScore ?? 'pending';
          void fetch(new URL('dom-ready', document.baseURI));
        });
        window.addEventListener('load', () => Story.set('health', readyScore + '/' + window.asyncScore));
      </script>
      <script type="module" async src="async-entry.js"></script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe('Health: pending/8');
  } finally {
    await session.close();
  }
});

it('resolves dynamic imports from script resource handlers against the document base (#1007)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script type="importmap">{"imports":{"feature":"./value.js"}}</script>
      <script type="module" src="../selected/main.js"
              onload="globalThis.handlerImport = import('feature')"></script>
    `).replace(
      '</tw-storydata>',
      `<script type="text/twine-javascript" role="script">
        Story.deferRender();
        globalThis.handlerImport.then(
          ({ value }) => Story.set('health', value),
          (error) => Story.set('health', error.code || error.message),
        ).finally(() => Story.ready());
      </script></tw-storydata>`,
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 73');
  } finally {
    await session.close();
  }
});

it('resolves static and dynamic imports through head import maps in script order (#1006)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script type="importmap">
        {"imports":{"feature":"./value.js","pkg/":"/mapped/"},
         "scopes":{"/mapped/":{"feature":"/selected/value.js"}}}
      </script>
      <script>document.querySelector('base').href = '/selected/';</script>
      <script type="importmap">{"imports":{"feature":"./value.js","another":"./value.js"}}</script>
      <script type="module">
        import { value as main } from 'feature';
        import { value as scoped } from 'pkg/entry.js';
        globalThis.headValue = main + '/' + scoped;
        const later = import('another');
        document.addEventListener(':storyready', async () => {
          Story.set('health', globalThis.headValue + '/' + (await later).value);
        });
      </script>
    `),
    documentUrl: `${base}/story.html`,
  });
  try {
    expect((await session.observe()).text).toBe('Health: 73/91/91');
  } finally {
    await session.close();
  }
});

it('uses the same CSS feature checks for authored scripts and stylesheet conditions (#1012)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <style>@supports (display: grid) and (not (display: nonsense)) {
        :root { --supported: yes; }
      }</style>
      <script>
        globalThis.headValue = [
          CSS.supports('display', 'grid'), CSS.supports('display', 'nonsense'),
          CSS.supports('(display: grid) and (not (display: nonsense))'), CSS.supports('display: grid'),
          CSS.supports('selector(:spindle-unknown)'),
          getComputedStyle(document.documentElement).getPropertyValue('--supported').trim(),
        ].join('/');
      </script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe(
      'Health: true/false/true/true/false/yes',
    );
  } finally {
    await session.close();
  }
});

it('continues parsing while an async classic script loads and runs it before window load (#994)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script async src="async.js"></script>
      <meta id="later" content="8">
      <script>
        const pendingDuringParsing = window.asyncScore === undefined;
        window.addEventListener('load', () => {
          Story.set('health', pendingDuringParsing ? window.asyncScore : -1);
        });
      </script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 8');
  } finally {
    await session.close();
  }
});

it('rejects boot when a classic async script fails after story readiness (#994)', async () => {
  await expect(
    openPlaySession({
      trusted: true,
      html: html(`
        <script async src="async-failure.js"></script>
        <script>
          document.addEventListener(':storyready', () => {
            void fetch(new URL('story-ready', document.baseURI));
          });
        </script>
      `),
    }).then(async (session) => {
      await session.close();
    }),
  ).rejects.toThrow('async classic script failed');
});

it.each([
  [
    '<script>globalThis.classicImport = import("data:text/javascript,export default 73").then(m => m.default);</script>',
  ],
  [
    '<script>globalThis.classicImport = import("./value.js").then(m => m.value);</script>',
  ],
  ['<script defer src="../classic-redirect.js"></script>'],
])(
  'loads dynamic imports from classic head scripts (#959): %s',
  async (classic) => {
    const session = await openPlaySession({
      trusted: true,
      html: html(`${classic}
      <script type="module">import './value.js';</script>
      <script>document.querySelector('base').href = '${base}/selected/';</script>`).replace(
        '</tw-storydata>',
        `<script type="text/twine-javascript" role="script">
        Story.deferRender();
        globalThis.classicImport.then(value => {
          if (globalThis.valueRuns !== 1) throw new Error('dependency reran');
          Story.set('health', value);
        }, error => Story.set('health', error.code || error.message)).finally(() => Story.ready());
      </script></tw-storydata>`,
      ),
    });
    try {
      expect((await session.observe()).text).toBe('Health: 73');
    } finally {
      await session.close();
    }
  },
);

it.each([
  '<script type="module" src="json.js"></script>',
  `<script type="module">const { default: config } = await import('./config.json', { with: { type: 'json' } }); globalThis.headValue = config.score;</script>`,
])(
  'loads HTTP JSON dependencies with native import attributes (#860): %s',
  async (head) => {
    const session = await openPlaySession({ trusted: true, html: html(head) });
    try {
      expect((await session.observe()).text).toBe('Health: 7');
    } finally {
      await session.close();
    }
  },
);

it('loads HTTP modules with JavaScript MIME parameters (#1134)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html('<script type="module" src="typed.js"></script>'),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 17');
  } finally {
    await session.close();
  }
});

it.each([
  '<script type="module" src="plain.js"></script>',
  '<script type="module">import "./plain.js";</script>',
  '<script type="module">await import("./plain.js");</script>',
  '<script type="module">import "./plain.js" with { type: "json" };</script>',
])('rejects HTTP modules served as plain text (#1134): %s', async (head) => {
  await expect(
    openPlaySession({ trusted: true, html: html(head) }),
  ).rejects.toThrow(/Invalid MIME type.*plain\.js: text\/plain/);
});

it('checks the requested JSON MIME type before traversing dependencies (#1134)', async () => {
  await expect(
    openPlaySession({
      trusted: true,
      html: html(
        `<script type="module" async>import './with-dependency.js' with { 'type': 'json' };</script>`,
      ),
    }),
  ).rejects.toThrow(/Invalid MIME type for json module.*with-dependency\.js/);
  expect(requests).not.toContain('/assets/missing-child.js');
});

it('preloads JSON dependencies of async modules (#1134)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script>window.addEventListener('load', () => Story.set('health', window.headValue));</script>
      <script type="module" async src="json.js"></script>
    `),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 7');
  } finally {
    await session.close();
  }
});

it.each([
  [
    `import './main.js' with { type: 'unsupported' };`,
    /attribute.*unsupported/i,
  ],
  [
    `import './config.json' with { type: 'json', extra: 'no' };`,
    /attribute.*extra/i,
  ],
])(
  'retains native HTTP import-attribute validation (#860): %s',
  async (source, error) => {
    await expect(
      openPlaySession({
        trusted: true,
        html: html(`<script type="module">${source}</script>`),
      }),
    ).rejects.toThrow(error);
  },
);

it.each(['main.js', '../redirect.js'])(
  'boots an HTTP module and its relative dependency: %s (#815)',
  async (src) => {
    const session = await openPlaySession({
      trusted: true,
      html: html(`<script type="module" src="${src}"></script>`),
    });
    try {
      expect((await session.observe()).text).toBe('Health: 73');
    } finally {
      await session.close();
    }
  },
);

it('resolves module URLs and import maps without requesting the resources (#1138)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$urls = window.resolvedUrls',
      Start: 'Ready',
    }).replace(
      '<body>',
      `<head><base href="${base}/assets/">
        <script type="importmap">{"imports":{"optional":"./elsewhere.js"},"scopes":{"./resolve.js":{"optional":"./mapped-optional.js"}}}</script>
        <script type="module" src="resolve.js"></script>
        <script type="module">window.resolvedUrls.push(import.meta.resolve('./inline-optional.js'));</script>
      </head><body>`,
    ),
  });
  try {
    expect(await session.get(['urls'])).toEqual({
      urls: [
        `${base}/assets/optional.js`,
        `${base}/assets/mapped-optional.js`,
        `${base}/redirect.js`,
        `${base}/assets/inline-optional.js`,
      ],
    });
    expect(requests.slice(start)).toEqual(['/assets/resolve.js']);
  } finally {
    await session.close();
  }
});

it('resolves inline, dynamic and cyclic imports against their original URLs (#815)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script type="module" src="main.js"></script>
      <script type="module">
        import { value } from './value.js';
        import { sum } from './cycle-a.js';
        const dynamic = await import('./dynamic.js');
        if (globalThis.valueRuns !== 1) throw new Error('dependency reran');
        if (globalThis.moduleUrl !== '${base}/assets/main.js') throw new Error('wrong module URL');
        globalThis.headValue = value + dynamic.value + sum();
      </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 85');
    expect(
      requests.slice(start).filter((url) => url === '/assets/value.js'),
    ).toHaveLength(1);
  } finally {
    await session.close();
  }
});

it('normalizes HTTP scheme case and shares the dependency identity (#815)', async () => {
  const upper = base.replace('http:', 'HTTP:');
  const session = await openPlaySession({
    trusted: true,
    html: html(`<script type="module">
      import '${upper}/redirect.js';
      await import('${base}/assets/main.js');
      if (globalThis.valueRuns !== 1) throw new Error('dependency reran');
      if (globalThis.moduleUrl !== '${base}/assets/main.js') throw new Error('wrong module URL');
    </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 73');
  } finally {
    await session.close();
  }
});

it.each([
  ['external', '<script type="module" src="main.js"></script>'],
  [
    'inline',
    `<script type="module">import { value } from './value.js'; globalThis.headValue = value;</script>`,
  ],
])(
  'captures the base at each %s module in script order (#815)',
  async (_kind, module) => {
    const classic = `<script>document.querySelector('base').href = '${base}/selected/';</script>`;
    for (const [head, expected] of [
      [classic + module, 'Health: 91'],
      [module + classic, 'Health: 73'],
    ] as const) {
      const session = await openPlaySession({
        trusted: true,
        html: html(head),
      });
      try {
        expect((await session.observe()).text).toBe(expected);
      } finally {
        await session.close();
      }
    }
  },
);

it('uses the document base for inline import.meta.url (#815)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<script type="module">
      globalThis.headValue = import.meta.url === '${base}/assets/' ? 73 : 0;
    </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 73');
  } finally {
    await session.close();
  }
});

it('runs distinct inline modules even when their sources match (#815)', async () => {
  const inline =
    '<script type="module">globalThis.headValue = (globalThis.headValue || 0) + 1;</script>';
  const session = await openPlaySession({
    trusted: true,
    html: html(inline + inline),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 2');
  } finally {
    await session.close();
  }
});

it('lets a later independent module release a suspended module (#826)', async () => {
  const session = await openPlaySession({
    trusted: true,
    stepTimeoutMs: 2000,
    html: html(`
    <script type="module">
      await new Promise(resolve => { globalThis.releasePeer = resolve; });
      globalThis.headValue = 73;
    </script>
    <script type="module">globalThis.releasePeer();</script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 73');
  } finally {
    await session.close();
  }
});

it.each(['inline', 'dependency', 'cached'])(
  'boots past a %s module awaiting story readiness (#826)',
  async (kind) => {
    const source = `await new Promise(resolve => document.addEventListener(':storyready', resolve, { once: true }));
    window.Story.set('health', 73);`;
    const url = `data:text/javascript,${encodeURIComponent(source)}`;
    const module = `<script type="module" src="${url}"></script>`;
    const head =
      kind === 'inline'
        ? `<script type="module">${source}</script>`
        : kind === 'dependency'
          ? `<script type="module">import ${JSON.stringify(url)};</script>`
          : module + module;
    const session = await openPlaySession({
      trusted: true,
      stepTimeoutMs: 2000,
      html: html(head),
    });
    try {
      expect(await session.get(['health'])).toEqual({ health: 73 });
    } finally {
      await session.close();
    }
  },
);

it('keeps native file and data modules working (#815)', async () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'spindle-head-modules-'));
  try {
    writeFileSync(
      resolve(directory, 'dependency.mjs'),
      'export const value = 70;',
    );
    writeFileSync(
      resolve(directory, 'main.mjs'),
      `import { value } from './dependency.mjs'; globalThis.headValue = value;`,
    );
    const fileUrl = pathToFileURL(resolve(directory, 'main.mjs')).href;
    const session = await openPlaySession({
      trusted: true,
      html: html(`<script type="module" src="${fileUrl}"></script>
        <script type="module" src="data:text/javascript,globalThis.headValue%20%2B%3D%203"></script>`),
    });
    try {
      expect((await session.observe()).text).toBe('Health: 73');
    } finally {
      await session.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('retains classic script order and document bases (#815)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<script type="module">globalThis.headValue *= 3;</script>
      <script src="classic.js"></script><script>globalThis.headValue += 2;</script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Health: 36');
  } finally {
    await session.close();
  }
});

it.each([
  ['missing.js', /Could not load head module .*missing.js: 404/],
  ['throws.js', /author module failed/],
] as const)(
  'rejects module loading failures: %s (#815)',
  async (src, error) => {
    await expect(
      openPlaySession({
        trusted: true,
        html: html(`<script type="module" src="${src}"></script>`),
      }),
    ).rejects.toThrow(error);
  },
);
