// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Play from '../../types/play';
import { storyHtml } from '../headless/story-html';

const { openPlaySession } = (await import(
  pathToFileURL(resolve('dist/pkg/play.js')).href
)) as typeof Play;
let base: string;
const requests: string[] = [];
const malformedCss =
  '@import "theme.css"; :root { --initial-score: 11; color: red --initial-score: 19; }';
const server = createServer((req, res) => {
  requests.push(req.url!);
  if (req.url === '/assets/data.json' || req.url === '/alternate/data.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ url: req.url, method: req.method }));
    return;
  }
  if (req.url === '/assets/imports.css') {
    res.writeHead(302, { Location: '/theme/main.css' }).end();
    return;
  }
  if (req.url === '/theme/main.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(`
      @import "missing.css" supports(unsupported-property: value);
      @import url(palette.css) supports((grid-template-columns: 1fr 1fr) and (not (unsupported-property: value))) screen;
    `);
    return;
  }
  if (req.url === '/theme/palette.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(':root { --initial-score: 13; } .secret { display: none; }');
    return;
  }
  if (req.url === '/assets/print.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end('@import "missing-nested.css";');
    return;
  }
  if (req.url === '/assets/malformed.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(malformedCss);
    return;
  }
  if (req.url === '/assets/other/recover-urls.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(`/* url(keep-relative.png) */
      .fixture { background-image: url(images/paper.png); }
      @font-face { font-family: Sample; src: url("fonts/sample.woff2"); }
      .bad { color: red;`);
    return;
  }
  if (req.url === '/assets/trigger.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' }).end('');
    return;
  }
  if (req.url === '/assets/fallback.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(
      '@import "missing.css"; @import "theme.css"; .fallback { display: none; }',
    );
    return;
  }
  if (req.url !== '/assets/theme.css') {
    res.writeHead(404).end('Missing stylesheet');
    return;
  }
  // A delayed sheet must apply before both head scripts and story defaults.
  setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(':root { --initial-score: 7; } .secret { display: none; }');
  }, 50);
});
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

it('resolves authored fetch and Request against the current document base (#1090, #1099)', async () => {
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/story/index.html`,
    html: storyHtml({
      StoryVariables: '$result = []',
      Start: 'Ready',
    })
      .replace(
        '</tw-storydata>',
        `<script type="text/twine-javascript">
        const first = fetch('./data.json');
        document.querySelector('base').href = '/alternate/';
        const second = window.fetch('./data.json');
        const request = new Request('./data.json', { method: 'POST' });
        document.querySelector('base').href = '/later/';
        const copy = new Request(request);
        const invalid = fetch(Symbol('invalid')).then(
          () => false,
          error => error instanceof TypeError,
        );
        Promise.all([
          ...[first, second, fetch(copy)].map(response => response.then(r => r.json())),
          invalid,
          request.url,
          copy.clone() instanceof Request,
        ])
          .then(result => Story.set('result', result))
          .catch(error => Story.set('result', error.message));
      </script></tw-storydata>`,
      )
      .replace('<body>', '<head><base href="/assets/"></head><body>'),
  });
  try {
    await vi.waitFor(async () => {
      expect(await session.get(['result'])).toEqual({
        result: [
          { url: '/assets/data.json', method: 'GET' },
          { url: '/alternate/data.json', method: 'GET' },
          { url: '/alternate/data.json', method: 'POST' },
          true,
          `${base}/alternate/data.json`,
          true,
        ],
      });
    });
  } finally {
    await session.close();
  }
});

it('refreshes cached document and shadow styles after adopted sheet changes (#1092, #1093)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$values = []',
      Start: `{do}
        const host = document.createElement('div');
        document.body.append(host);
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<span>Shadow</span>';
        const child = shadow.querySelector('span');
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(':root { --doc: red } span { --shadow: blue }');
        const values = [];
        const read = () => values.push([
          getComputedStyle(document.documentElement).getPropertyValue('--doc'),
          getComputedStyle(child).getPropertyValue('--shadow'),
        ]);
        const documentSheets = document.adoptedStyleSheets;
        const shadowSheets = shadow.adoptedStyleSheets;
        const assigned = [sheet];
        document.adoptedStyleSheets = assigned;
        shadow.adoptedStyleSheets = assigned;
        assigned.length = 0;
        read();
        sheet.disabled = true;
        read();
        sheet.disabled = false;
        read();
        documentSheets.splice(0, 1);
        shadowSheets.length = 0;
        read();
        documentSheets.unshift(sheet);
        shadowSheets[0] = sheet;
        read();
        values.push([
          documentSheets === document.adoptedStyleSheets,
          shadowSheets === shadow.adoptedStyleSheets,
        ]);
        Story.set('values', values);
      {/do}`,
    }),
  });
  try {
    expect(await session.get(['values'])).toEqual({
      values: [
        ['red', 'blue'],
        ['', ''],
        ['red', 'blue'],
        ['', ''],
        ['red', 'blue'],
        [true, true],
      ],
    });
  } finally {
    await session.close();
  }
});

it('keeps media-query onchange in registration order across replacements (#1094)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$order = []',
      Start: `{do}
        const setWidth = width => window.happyDOM.setViewport({ width });
        setWidth(900);
        const query = matchMedia('(min-width: 600px)');
        const order = [];
        query.addEventListener('change', () => order.push('first'));
        query.onchange = () => order.push('original');
        query.addEventListener('change', () => order.push('last'));
        setWidth(500);
        query.onchange = function () { order.push(this === query ? 'replaced' : 'wrong receiver'); };
        setWidth(900);
        query.onchange = null;
        query.onchange = () => order.push('re-added');
        setWidth(500);
        Story.set('order', order);
      {/do}`,
    }),
  });
  try {
    expect(await session.get(['order'])).toEqual({
      order: [
        'first',
        'original',
        'last',
        'first',
        'replaced',
        'last',
        'first',
        'last',
        're-added',
      ],
    });
  } finally {
    await session.close();
  }
});

function html(
  head: string,
  content = '<span class="secret">SECRET</span>',
): string {
  return storyHtml({
    StoryVariables:
      '$score = Number(getComputedStyle(document.documentElement).getPropertyValue("--initial-score") || 0)\n$headScore = globalThis.headScore || 0',
    Start: `Score: {$score} / {$headScore}${content}`,
  }).replace(
    '<body>',
    `<head><base href="${base}/assets/">${head}
    <script>globalThis.headScore = Number(getComputedStyle(document.documentElement).getPropertyValue('--initial-score') || 0);</script>
    </head><body>`,
  );
}

it('applies matching supports rules in cascade order and excludes false groups (#1000)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style>
      :root { --initial-score: 1; }
      @supports (spindle-unknown-property: 1) { .secret { display: none; } }
      @supports (display: block) {
        :root { --initial-score: 4; }
        @media screen {
          @supports (not (spindle-unknown-property: 1)) and selector(.secret) {
            :root { --initial-score: 10; }
          }
        }
      }
      @supports (display: grid) {
        @supports (spindle-unknown-property: 1) { :root { --initial-score: 20; } }
      }
    </style>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 10 / 10SECRET');
  } finally {
    await session.close();
  }
});

it.each(['theme.css', () => `${base}/assets/theme.css`])(
  'awaits an external stylesheet before head scripts, defaults and observation: %s (#819)',
  async (href) => {
    const start = requests.length;
    const session = await openPlaySession({
      trusted: true,
      html: html(
        `<link rel="stylesheet" href="${typeof href === 'function' ? href() : href}">`,
      ),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 7 / 7');
      expect(requests.slice(start)).toEqual(['/assets/theme.css']);
    } finally {
      await session.close();
    }
  },
);

it.each(['imports.css', 'imports.css#theme'])(
  'resolves imports relative to the redirected stylesheet URL %s (#911)',
  async (href) => {
    const start = requests.length;
    const session = await openPlaySession({
      trusted: true,
      html: html(`<link rel="stylesheet" href="${href}">`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 13 / 13');
      expect(requests.slice(start)).toEqual([
        '/assets/imports.css',
        '/theme/main.css',
        '/theme/palette.css',
      ]);
    } finally {
      await session.close();
    }
  },
);

it('awaits inline head styles before following scripts and preserves cascade order (#918)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <style type="text/less">@import "ignored.less";</style>
      <style media="print">@import "ignored.css";</style>
      <style>
        @import "";
        @import url(" ");
        @import "http://[";
        @import "missing.css" supports(display: not-a-display-value);
        @import "missing.css" supports(selector(.panel:spindle-unknown));
        @import "missing.css" supports(selector(.panel, .details));
        @import "theme.css" supports((DISPLAY: grid !important) and selector(.panel:has(> img)));
        :root { --initial-score: 9; background-image: url("//["); }
      </style>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 9 / 9');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it('keeps inactive inline styles in the document and out of the cascade (#951)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <style media="print">@import "missing.css"; .secret { display: none; }</style>
      <style type="text/less">.secret { display: none; }</style>
      <style type="text/css; charset=utf-8">.secret { display: none; }</style>
      <style type=" text/css ">.secret { display: none; }</style>
      <style media="screen" type="TEXT/CSS" disabled>:root { --initial-score: 3; }</style>
      <script>
        if (document.head.querySelectorAll('style').length !== 5) throw Error('Missing head styles');
      </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 3 / 3SECRET');
    expect(requests.slice(start)).toEqual([]);
  } finally {
    await session.close();
  }
});

it('keeps document attributes available to selectors and author scripts (#952)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <style>html[lang=fr] body.demo[dir=rtl] .secret { display: none; }</style>
      <script>
        if (!document.querySelector('html[lang=fr] > head[data-theme]')) throw Error('Missing head attributes');
      </script>`)
      .replace('<html>', '<html lang="fr">')
      .replace('<head>', '<head data-theme="demo">')
      .replace('<body>', '<body class="demo" dir="rtl">'),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 0 / 0');
  } finally {
    await session.close();
  }
});

it('resolves a link against the base while preserving its authored href (#955)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <link rel="stylesheet" href="theme.css">
      <script>
        const link = document.querySelector('link[href="theme.css"]');
        if (!link?.sheet?.cssRules.length) throw Error('Missing loaded link');
        link.remove();
      </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 0 / 0SECRET');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it.each(['StyleSheet', '  preload StyleSheet  '])(
  'keeps authored rel %j and applies the sheet in document order (#968)',
  async (rel) => {
    const selector = `link[rel="${rel}" s]`;
    const session = await openPlaySession({
      trusted: true,
      html: html(`
        <style>:root { --initial-score: 3; }</style>
        <link rel="${rel}" href="theme.css">
        <script>
          const link = document.querySelector(${JSON.stringify(selector)});
          if (link?.rel !== ${JSON.stringify(rel)}) throw Error('Link rel changed');
          if (document.styleSheets[1] !== link.sheet) throw Error('Sheet missing from document');
          if (getComputedStyle(document.documentElement).getPropertyValue('--initial-score') !== '7') {
            throw Error('Sheet missing from cascade');
          }
        </script>
        <style>:root { --initial-score: 9; }</style>`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 9 / 9');
    } finally {
      await session.close();
    }
  },
);

it.each([
  ['media="print"', "theme.media = 'all'"],
  ['disabled', 'theme.disabled = false'],
])(
  'applies a stylesheet activated by window load before the first observation (#966): %s',
  async (attribute, activate) => {
    const session = await openPlaySession({
      trusted: true,
      html: html(`<link id="theme" rel="stylesheet" href="theme.css" ${attribute}>
      <script>
        window.addEventListener('load', () => {
          const theme = document.querySelector('#theme');
          ${activate};
        });
      </script>`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 0 / 0');
    } finally {
      await session.close();
    }
  },
);

it('awaits a chain of stylesheet activations started by window load (#966)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <link id="trigger" rel="stylesheet" href="trigger.css" media="print">
      <link id="theme" rel="stylesheet" href="theme.css" media="print">
      <script>
        const trigger = document.querySelector('#trigger');
        window.addEventListener('load', () => { trigger.media = 'all'; });
        trigger.addEventListener('load', () => {
          document.querySelector('#theme').media = 'all';
        });
      </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 0 / 0');
  } finally {
    await session.close();
  }
});

it('runs inline stylesheet load handlers against the authored link (#1047)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <script>
        document.addEventListener('load', (event) => {
          if (event.target.id === 'theme') globalThis.listenerRan = true;
        }, true);
      </script>
      <link id="theme" rel="stylesheet" href="theme.css" media="print"
        onload="globalThis.linkLoaded = this.id === 'theme' &amp;&amp; event.target === this">
      <link rel="stylesheet" href="trigger.css"
        onload="document.querySelector('#theme').media = 'all'">
    `).replace(
      'Score: {$score} / {$headScore}',
      'Score: {$score} / {$headScore} | {print globalThis.linkLoaded} / {print globalThis.listenerRan}',
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 7 / 7 | true / true');
  } finally {
    await session.close();
  }
});

it('waits for a stylesheet load navigation and sheets rendered at its destination (#1051)', async () => {
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/assets/story.html`,
    html: storyHtml({
      StoryVariables: '',
      Start: `{button "Add sheet"}{do}
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'theme.css';
        link.onload = () => {
          link.remove();
          Story.goto('Next');
        };
        document.head.append(link);
      {/do}{/button}`,
      Next:
        '<style>@import "imports.css";</style>Destination' +
        '<span class="secret">{button "Secret"}{/button}</span>' +
        '{button "Next action"}{/button}',
    }),
  });
  try {
    const { actions } = await session.observe();
    const next = await session.step(actions[0]!.id);
    expect(next.passage).toBe('Next');
    expect(next.text).toContain('Destination');
    expect(next.actions.map(({ label }) => label)).toEqual(['Next action']);
  } finally {
    await session.close();
  }
});

it('runs the inline error handler on a stylesheet added during play (#1047)', async () => {
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/assets/story.html`,
    html: storyHtml({
      StoryVariables: '$failed = ""',
      Start: `{button "Add missing sheet"}{do}
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'missing.css';
        link.id = 'missing-theme';
        link.setAttribute('onerror', 'Story.set("failed", event.target.id)');
        document.head.append(link);
      {/do}{/button}`,
    }),
  });
  try {
    const { actions } = await session.observe();
    const add = actions.find(({ label }) => label === 'Add missing sheet')!;
    await session.step(add.id);
    expect((await session.get(['failed'])).failed).toBe('missing-theme');
  } finally {
    await session.close();
  }
});

it('disables and re-enables the built-in stylesheet synchronously (#967)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$colors = []',
      StoryInit: `{do}
        const color = () => getComputedStyle(document.body).backgroundColor;
        const enabled = color();
        Story.setCSS(false);
        const disabled = color();
        Story.setCSS(true);
        $colors = [enabled, disabled, color()];
      {/do}`,
      Start: 'Ready',
    }),
  });
  try {
    const { colors } = await session.get();
    const [before, disabled, restored] = colors as string[];
    expect(before).toBeTruthy();
    expect(disabled).not.toBe(before);
    expect(restored).toBe(before);
  } finally {
    await session.close();
  }
});

it.each([
  ['print', 'screen'],
  ['(max-width: 1em)', '(min-width: 1em)'],
  ['print, (max-width: 1em)', 'print, (min-width: 1em)'],
])(
  'filters dynamic head styles from %s to %s and back (#977)',
  async (inactive, active) => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '$display = ""',
        Start: `<span class="target">Visible</span>
        <svg><defs><text id="label" class="target">Icon label</text></defs><use href="#label"/></svg>
        {button "Add CSS"}{do}
          const style = document.createElement("style");
          style.id = "dynamic-css";
          style.media = ${JSON.stringify(inactive)};
          style.textContent = ".target { display: none; }";
          document.head.append(style);
        {/do}{/button}
        {button "Change media"}{do}
          const style = document.getElementById("dynamic-css");
          style.media = style.media === ${JSON.stringify(inactive)} ? ${JSON.stringify(active)} : ${JSON.stringify(inactive)};
          $display = getComputedStyle(document.querySelector(".target")).display;
        {/do}{/button}
        Display: {$display}`,
      }),
    });
    try {
      const initial = await session.observe();
      const add = initial.actions.find(({ label }) => label === 'Add CSS')!;
      const change = initial.actions.find(
        ({ label }) => label === 'Change media',
      )!;
      for (const [id, visible] of [
        [add.id, true],
        [change.id, false],
        [change.id, true],
      ] as const) {
        const { text } = await session.step(id);
        expect(text.includes('Visible')).toBe(visible);
        expect(text.includes('Icon label')).toBe(visible);
        if (id === change.id) {
          expect(text.includes('Display: none')).toBe(!visible);
        }
      }
    } finally {
      await session.close();
    }
  },
);

it('exposes inactive inline sheets to head scripts without applying them (#979)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style id="print" media="print">:root { --initial-score: 20; }</style>
      <style id="other-type" type="text/plain">:root { --initial-score: 9; }</style>
      <script>
        const sheet = document.getElementById('print').sheet;
        if (sheet.cssRules.length !== 1 || document.styleSheets[0] !== sheet)
          throw Error('Missing print rules');
        if (document.getElementById('other-type').sheet !== null)
          throw Error('Non-CSS style exposed as a stylesheet');
        sheet.insertRule('.secret { display: none; }', 1);
      </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 0 / 0SECRET');
  } finally {
    await session.close();
  }
});

it('awaits Story Stylesheet imports before Story JavaScript and defaults (#918)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html('').replace(
      '</tw-storydata>',
      `<style type="text/twine-css">
        @import "missing.css" supports(not (display: grid));
        @import "theme.css" supports((unsupported-property: value) or (display: grid));
      </style>
      <script type="text/twine-javascript">
        globalThis.headScore = globalThis.headScore * 10 +
          Number(getComputedStyle(document.documentElement).getPropertyValue('--initial-score') || 0);
      </script></tw-storydata>`,
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 7 / 7');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it('ignores missing inactive imports and keeps available media rules for viewport changes (#934)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`
      <style>
        @import "missing.css" print;
        @import "print.css" print;
        @import "theme.css" (min-width: 4000px);
      </style>
      <script>
        globalThis.resizeStory = () => window.happyDOM.setViewport({ width: 4000 });
      </script>`).replace(
      '</tw-storydata>',
      `<script type="text/twine-javascript">
        Story.on('storyinit', () => globalThis.resizeStory());
      </script></tw-storydata>`,
    ),
  });
  try {
    // The score is read before the resize. The secret is hidden afterward.
    expect((await session.observe()).text).toBe('Score: 0 / 0');
  } finally {
    await session.close();
  }
});

it.each(['screen', 'print, screen'])(
  'rejects missing imports when a media alternative matches: %s (#934, #989)',
  async (media) => {
    await expect(
      openPlaySession({
        trusted: true,
        html: html(`<style>@import "missing.css" ${media};</style>`),
      }),
    ).rejects.toThrow(/stylesheet.*missing\.css/i);
  },
);

it('applies matching media alternatives in CSS rules and imports (#989)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style>
      @import "theme.css" print, screen;
      @media screen {
        @media print, (min-width: 1px) {
          :root { --initial-score: 12; }
        }
      }
      @media print, (min-width: 10000px) {
        :root { --initial-score: 99; }
      }
    </style>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 12 / 12');
  } finally {
    await session.close();
  }
});

it('matches media alternatives in story scripts and updates live query lists (#1072)', async () => {
  const media = '(min-width: 1px), (max-width: 0px)';
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: `$initial = window.query.matches
        $unknown = matchMedia('(max-width: 0px), unknown-device').matches
        $afterResize = false
        $stylesheet = getComputedStyle(document.documentElement).getPropertyValue('--matched')`,
      Start: `{button "Resize"}{do}document.defaultView.happyDOM.setViewport({ width: 12000 });{/do}{/button}`,
    })
      .replace(
        '<body>',
        `<head>
        <style>@media ${media} { :root { --matched: yes; } }</style>
        <script>
          window.query = matchMedia('${media}');
          window.resizeQuery = document.defaultView.matchMedia('print, (min-width: 10000px)');
        </script>
      </head><body>`,
      )
      .replace(
        '</tw-storydata>',
        `<script type="text/twine-javascript">
          window.resizeQuery.addEventListener('change', event => {
            Story.set('afterResize', event.matches);
          });
        </script></tw-storydata>`,
      ),
  });
  try {
    expect(await session.get(['initial', 'stylesheet', 'unknown'])).toEqual({
      initial: true,
      stylesheet: 'yes',
      unknown: false,
    });
    await session.step((await session.observe()).actions[0]!.id);
    expect(await session.get(['afterResize'])).toEqual({ afterResize: true });
  } finally {
    await session.close();
  }
});

it('preserves grouped media conditions and discards malformed alternatives (#1177)', async () => {
  const grouped = '((min-width: 1px) and (orientation: landscape))';
  const malformed =
    'screen and (min-width: 1000px) or (orientation: landscape)';
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style>
      @media ${grouped} { :root { --initial-score: 12; } .secret { display: none; } }
      @media ${malformed} { :root { --initial-score: 99; } }
    </style>
    <script>
      window.happyDOM.setViewport({ width: 600, height: 400 });
      window.groupedMedia = matchMedia(${JSON.stringify(grouped)});
      window.matches = [
        groupedMedia.matches,
        matchMedia(${JSON.stringify(malformed)}).matches,
        matchMedia('${malformed}, ${grouped}').matches,
        matchMedia('screen and ((max-width: 0px) or (orientation: landscape))').matches,
        matchMedia('not ((width) and (height) or (orientation: landscape))').matches,
        matchMedia('not (orientation: portrait) and (width)').matches,
        matchMedia('not ((max-width: 0px) or (orientation: portrait))').matches,
        matchMedia('(width) junk').matches,
        matchMedia('(100px < width > 200px)').matches,
        matchMedia('not (orientation: sideways)').matches,
        matchMedia('not (width: 1px: 2px)').matches,
        matchMedia('not (min-width)').matches,
        matchMedia('(min-width/**/: 1px)').matches,
        matchMedia('(599.5px < width <= 600px)').matches,
        matchMedia('(width>=600px)').matches,
        matchMedia('(width = 600px)').matches,
      ];
    </script>`).replace(
      '$score =',
      '$media = window.groupedMedia.media\n$matches = window.matches\n$score =',
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 12 / 12');
    expect(await session.get(['matches', 'media'])).toEqual({
      matches: [
        true,
        false,
        true,
        true,
        false,
        false,
        true,
        false,
        false,
        false,
        false,
        false,
        true,
        true,
        true,
        true,
      ],
      media: grouped,
    });
  } finally {
    await session.close();
  }
});

it('shares numeric media features and CSS lengths between queries and styles (#1189, #1190, #1192)', async () => {
  const cases = [
    ['(resolution: 1dppx)', true],
    ['(resolution: 96dpi)', true],
    ['(resolution: 37.8dpcm)', true],
    ['(resolution: 38dpcm)', false],
    ['(37.8dpcm <= resolution < 2dppx)', true],
    ['(min-resolution: 1dpi)', true],
    ['(max-resolution: 0.5dppx)', false],
    ['(96dpi <= resolution < 2x)', true],
    ['(resolution > -1dppx)', false],
    ['not (min-resolution: -1dppx)', false],
    ['(resolution > calc(1dpi + 1dpi))', true],
    ['(color)', true],
    ['(color: 8)', true],
    ['(min-color: 9)', false],
    ['(color: 8.5)', false],
    ['(aspect-ratio > 1/10)', true],
    ['(1 / 1 < aspect-ratio)', true],
    ['(1 / 1 < aspect-ratio <= 3 / 2)', true],
    ['(16 / 9 > aspect-ratio >= 1)', true],
    ['(aspect-ratio = 3/2)', true],
    ['(aspect-ratio > 3/2)', false],
    ['(width > 1ch)', true],
    ['(min-width: 1dvw)', true],
    ['(min-width: calc(10px + 10px))', true],
    ['(min-width: calc(10px /* note */ + 10px/**/))', true],
    ['not (min-width: calc(10px/**/+ 10px))', false],
    ['(width>=calc(10px /* > 0 */ + 10px))', true],
    ['(width: calc(100dvw - 0.001px))', true],
    ['(width < calc(1px/0))', true],
    [String.raw`(\77 idth > 10px)`, true],
    ['(calc(100dvw - 1px) < width <= calc(2*300px))', true],
    ['(width > calc(10px + 600px))', false],
    ['(height: clamp(200px, 100svh, 450px))', true],
    ['(max-height: min(calc(2 * (250px - 20px)), 600px))', true],
    ['(max-height: calc(100lvh - 1px))', false],
    ['not (width > calc(1px + 1))', false],
    ['not (width > calc(1px+2px))', false],
    ['((width > 1ch) and (aspect-ratio > 1/10))', true],
  ] as const;
  const session = await openPlaySession({
    trusted: true,
    html: html(
      `<style>
      @media (color) { .color { display: none } }
      @media (resolution: 1dppx) { .resolution { display: none } }
      @media (1/1 < aspect-ratio <= 3/2) { .aspect { display: none } }
      @media (min-width: calc(10px /* note */ + 10px)) { .length { display: none } }
    </style>
    <script>
      window.happyDOM.setViewport({ width: 600, height: 400 });
      window.matches = ${JSON.stringify(cases)}.map(([query]) => matchMedia(query).matches);
    </script>`,
      '<span class="color">color</span><span class="resolution">resolution</span><span class="aspect">aspect</span><span class="length">length</span>',
    ).replace('$score =', '$matches = window.matches\n$score ='),
  });
  try {
    expect(await session.get(['matches'])).toEqual({
      matches: cases.map(([, expected]) => expected),
    });
    expect((await session.observe()).text).toBe('Score: 0 / 0');
  } finally {
    await session.close();
  }
});

it('shares display capabilities and typed rounding between queries and styles (#1198–#1200)', async () => {
  const cases = [
    ['(color-gamut)', true],
    ['(color-gamut: srgb)', true],
    ['(color-gamut: p3)', false],
    ['not (color-gamut: rec2020)', true],
    ['(update: fast)', true],
    ['(update: slow)', false],
    ['(update: none)', false],
    ['(overflow-block: scroll)', true],
    ['(overflow-block: paged)', false],
    ['not (overflow-block: optional-paged)', false],
    ['(width: calc(100vw * 1px / 1px))', true],
    ['(width: calc(800px * 800px / 800px))', true],
    ['(width: calc(calc(800px * 1px) / 1px))', true],
    ['(width: calc(max(800px * 1px) / 1px))', true],
    ['(width: calc(1600 * (1 / 2px) * 1px * 1px))', true],
    ['(width: max(400px * 2px / 1px, 600px))', true],
    ['not (width: calc(max(400px * 2px, 600px * 1px) / 1px))', false],
    ['not (width: calc(800px * 1px))', false],
    ['not (width: calc(800px * 1px + 0px))', false],
    ['not (width: calc(800px / 1px))', false],
    ['(width: round(800px, 10px))', true],
    ['(min-width: round(799px, 10px))', true],
    ['(width: round(795px, -10px))', true],
    ['(width: round(nearest, 794px, 10px))', false],
    ['(width: round(UP, 791px, 10px))', true],
    ['(width: round(down, 809px, 10px))', true],
    ['(width: round(to-zero, 809px, 10px))', true],
    ['(width: calc(round(799.7) * 1px))', true],
    ['(width: round(799px * 1px / 1px, 10px))', true],
    ['not (width: round(800px))', false],
    ['not (width: round(800px, 10))', false],
  ] as const;
  const rules = cases.map(
    ([query], index) => `@media ${query} { .case-${index} { display: none } }`,
  );
  const spans = cases.map(
    (_, index) => `<span class="case-${index}">Case${index}</span>`,
  );
  const session = await openPlaySession({
    trusted: true,
    html: html(
      `<style>${rules.join('\n')}</style>
      <script>
        window.happyDOM.setViewport({ width: 800, height: 600 });
        window.matches = ${JSON.stringify(cases)}.map(([query]) => matchMedia(query).matches);
      </script>`,
      spans.join(' '),
    ).replace('$score =', '$matches = window.matches\n$score ='),
  });
  try {
    expect(await session.get(['matches'])).toEqual({
      matches: cases.map(([, expected]) => expected),
    });
    const observation = await session.observe();
    expect(observation.text.match(/Case\d+/g)).toEqual(
      cases.flatMap(([, matches], index) => (matches ? [] : [`Case${index}`])),
    );
  } finally {
    await session.close();
  }
});

it('treats unknown media types as false before applying negation (#1173)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style>
      @import "missing.css" projection and (min-width: 1px);
      @media not projection and (min-width: 1px) {
        :root { --initial-score: 12; }
        .secret { display: none; }
      }
      @media touchscreen and (min-width: 1px) {
        :root { --initial-score: 99; }
      }
    </style>
    <script>
      window.unknownMatches = [
        matchMedia('projection and (min-width: 1px)').matches,
        matchMedia('not projection and (min-width: 1px)').matches,
        matchMedia('only touchscreen and (min-width: 1px), (max-width: 0px)').matches,
        matchMedia('projection, screen').matches,
        matchMedia('not projection and (width) and (color)').matches,
        matchMedia('not projection and (width) or (color)').matches,
        matchMedia('not projection and (width) trailing').matches,
        matchMedia('not projection and url(foo)').matches,
        matchMedia('not only').matches,
        matchMedia('not 12').matches,
        matchMedia(${JSON.stringify(String.raw`scr\65 en and (min-width: 1px)`)}).matches,
        matchMedia(${JSON.stringify(String.raw`not \70 rojection and (width)`)}).matches,
      ];
    </script>`).replace(
      '$score =',
      '$matches = window.unknownMatches\n$score =',
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 12 / 12');
    expect(await session.get(['matches'])).toEqual({
      matches: [
        false,
        true,
        false,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        true,
        true,
      ],
    });
  } finally {
    await session.close();
  }
});

it('recomputes styles after inserting and deleting CSSOM rules (#1076)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$displays = window.displays',
      Start: 'Start',
    }).replace(
      '<body>',
      `<head>
        <style>.probe { display: block } @media screen { .probe { color: red } }</style>
        <script>
          const target = document.head.appendChild(document.createElement('span'));
          target.className = 'probe';
          const sheet = document.querySelector('style').sheet;
          const group = sheet.cssRules[1];
          const display = () => getComputedStyle(target).display;
          window.displays = [display()];
          sheet.insertRule('.probe { display: none }', 2);
          window.displays.push(display());
          sheet.deleteRule(2);
          window.displays.push(display());
          group.insertRule('.probe { display: inline }', 1);
          window.displays.push(display());
          group.deleteRule(1);
          window.displays.push(display());
          target.remove();
        </script>
      </head><body>`,
    ),
  });
  try {
    expect(await session.get(['displays'])).toEqual({
      displays: ['block', 'none', 'block', 'inline', 'block'],
    });
  } finally {
    await session.close();
  }
});

it('recomputes styles after editing CSS rule declarations (#1084)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$styles = window.styles',
      Start: 'Start',
    }).replace(
      '<body>',
      `<head>
        <style>
          .probe { display: block }
          @media screen {
            .probe { color: blue; color: var(--missing); display: inline }
          }
        </style>
        <script>
          const target = document.head.appendChild(document.createElement('span'));
          target.className = 'probe';
          const read = () => {
            const { color, display } = getComputedStyle(target);
            return [display, color];
          };
          window.styles = [read()];
          const sheet = document.querySelector('style').sheet;
          const declarations = sheet.cssRules[1].cssRules[0].style;
          declarations.setProperty('display', 'none');
          window.styles.push(read());
          declarations.removeProperty('display');
          window.styles.push(read());
          declarations.cssText = 'color: red; color: var(--missing); display: flex';
          window.styles.push(read());
          declarations.display = 'grid';
          window.styles.push(read());
          target.remove();
        </script>
      </head><body>`,
    ),
  });
  try {
    expect(await session.get(['styles'])).toEqual({
      styles: [
        ['inline', 'blue'],
        ['none', 'blue'],
        ['block', 'blue'],
        ['flex', 'red'],
        ['grid', 'red'],
      ],
    });
  } finally {
    await session.close();
  }
});

it('emits media-query change events once per crossing (#1079)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$events = {}',
      Start: `{do}
        const query = matchMedia('print, (min-width: 600px)');
        const setWidth = width => window.happyDOM.setViewport({ width });
        setWidth(1000);
        const events = { modern: [], legacy: [], handler: [], once: [], phases: [] };
        const modern = event => events.modern.push(event.matches);
        const legacy = event => events.legacy.push(event.matches);
        query.addEventListener('change', modern);
        query.addEventListener('change', modern);
        query.addListener(legacy);
        query.onchange = event => events.handler.push(event.matches);
        query.addEventListener('change', event => events.once.push(event.matches), { once: true });
        const phased = event => events.phases.push(event.matches);
        query.addEventListener('change', phased);
        query.addEventListener('change', phased, true);
        query.removeEventListener('change', phased, true);
        setWidth(1200);
        setWidth(400);
        query.removeEventListener('change', phased);
        query.addEventListener('change', phased, true);
        query.removeEventListener('change', phased);
        setWidth(450);
        query.removeListener(legacy);
        setWidth(800);
        query.removeEventListener('change', phased, true);
        query.removeEventListener('change', modern);
        query.onchange = null;
        setWidth(400);
        Story.set('events', events);
      {/do}`,
    }),
  });
  try {
    expect(await session.get(['events'])).toEqual({
      events: {
        modern: [false, true],
        legacy: [false],
        handler: [false, true],
        once: [false],
        phases: [false, true],
      },
    });
  } finally {
    await session.close();
  }
});

it('applies passage-local imports on mount and navigation and removes them on exit (#1028)', async () => {
  const start = requests.length;
  const choice = '<span class="secret">[[Next]]</span>';
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '',
      Start:
        '<style>@import "data:text/css,.secret%7Bdisplay%3Anone%7D";</style>' +
        choice,
      Imported: '<style>@import "theme.css";</style>' + choice,
      Next: 'Continue ' + choice,
    }).replace('<body>', `<head><base href="${base}/assets/"></head><body>`),
  });
  try {
    expect((await session.observe()).actions).toEqual([]);
    expect((await session.goto('Imported')).actions).toEqual([]);
    const observation = await session.goto('Next');
    expect(observation.text).toContain('Next');
    expect(observation.actions.map(({ label }) => label)).toEqual(['Next']);
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it('loads imports from passage stylesheet links on mount and navigation (#1034)', async () => {
  const start = requests.length;
  const link = '<link rel="stylesheet" href="imports.css">';
  const choice = '<span class="secret">[[Next]]</span>';
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/assets/story.html`,
    html: storyHtml({
      StoryVariables: '',
      Start: link + choice,
      Imported: link + choice,
      Next: 'Continue ' + choice,
    }),
  });
  try {
    for (const observation of [
      await session.observe(),
      await session.goto('Imported'),
    ]) {
      expect(observation.text).not.toContain('Next');
      expect(observation.actions).toEqual([]);
    }
    expect(
      (await session.goto('Next')).actions.map(({ label }) => label),
    ).toEqual(['Next']);
    expect(requests.slice(start)).toEqual([
      '/assets/imports.css',
      '/theme/main.css',
      '/theme/palette.css',
      '/assets/imports.css',
      '/theme/main.css',
      '/theme/palette.css',
    ]);
  } finally {
    await session.close();
  }
});

it('loads deferred body stylesheets before story initialization (#1039)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables:
        '$score = Number(getComputedStyle(document.documentElement).getPropertyValue("--initial-score"))',
      Start: 'Score: {$score}<span class="secret">SECRET</span>',
    }).replace(
      '<body>',
      `<head><script type="module">
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '${base}/assets/theme.css';
      document.body.append(link);
    </script></head><body>`,
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 7');
  } finally {
    await session.close();
  }
});

it('applies closed shadow styles before defaults and after runtime mutations (#1053, #1057)', async () => {
  const session = await openPlaySession({
    trusted: true,
    documentUrl: `${base}/assets/story.html`,
    html: storyHtml({
      StoryVariables: '$display = globalThis.secretDisplay()',
      Start: `Initial: {$display}
        <div id="host">{button "Unslotted"}{/button}</div>
        {button "Attach"}{do}
          const root = document.querySelector('#host').attachShadow({ mode: 'closed' });
          globalThis.storyShadow = root;
          root.innerHTML = '<style>@import "theme.css";</style><div>Shadow content <span class="secret">SECRET</span></div>';
        {/do}{/button}
        {button "Edit"}{do}
          globalThis.storyShadow.querySelector('style').textContent = '@import "trigger.css";';
        {/do}{/button}`,
    }).replace(
      '<body>',
      `<head><script type="module">
        const host = document.createElement('div');
        document.body.append(host);
        const root = host.attachShadow({ mode: 'closed' });
        root.innerHTML = '<style>@import "theme.css";</style><span class="secret">Text</span>';
        globalThis.secretDisplay = () => getComputedStyle(root.querySelector('span')).display;
      </script></head><body>`,
    ),
  });
  try {
    const initial = await session.observe();
    expect(initial.text).toContain('Initial: none');
    const attached = await session.step(
      initial.actions.find(({ label }) => label === 'Attach')!.id,
    );
    expect(attached.text).toContain('Shadow content');
    expect(attached.text).not.toMatch(/SECRET|Unslotted/);
    expect(attached.actions.map(({ label }) => label)).toEqual([
      'Attach',
      'Edit',
    ]);
    const edited = await session.step(
      attached.actions.find(({ label }) => label === 'Edit')!.id,
    );
    expect(edited.text).toContain('SECRET');
  } finally {
    await session.close();
  }
});

it('expands imports on shadow attachment and tracks later changes (#1040)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '',
      Start: `<div id="host"></div><div class="secret">Light text</div>
        {button "Edit CSS"}{do}
          const style = document.querySelector('#host').shadowRoot.querySelector('style');
          style.firstChild.data = '@import "${base}/assets/theme.css";';
        {/do}{/button}
        {button "Replace CSS"}{do}
          const root = document.querySelector('#host').shadowRoot;
          root.querySelector('style').textContent = '';
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '${base}/assets/imports.css';
          root.append(link);
        {/do}{/button}
        {button "Attach another root"}{do}
          const root = document.querySelector('#later').attachShadow({ mode: 'open' });
          root.innerHTML = '<style>@import "${base}/assets/theme.css";</style><div>Later <span class="secret">LATER SECRET</span></div>';
        {/do}{/button}<div id="later"></div>`,
    }).replace(
      '<body>',
      `<head><script>
      window.addEventListener('load', () => {
        const root = document.querySelector('#host').attachShadow({ mode: 'open' });
        root.innerHTML = '<style>@import url(data:text/css,.secret%7Bdisplay%3Anone%7D);</style><div>Shadow text <span class="secret">SHADOW SECRET</span></div>';
      });
    </script></head><body>`,
    ),
  });
  try {
    let observation = await session.observe();
    expect(observation.text).toContain('Shadow text');
    const step = (label: string) =>
      session.step(
        observation.actions.find((action) => action.label === label)!.id,
      );
    for (const label of ['Edit CSS', 'Replace CSS', 'Attach another root']) {
      expect(observation.text).toContain('Light text');
      expect(observation.text).not.toContain('SECRET');
      observation = await step(label);
    }
    expect(observation.text).toContain('Later');
    expect(observation.text).toContain('Light text');
    expect(observation.text).not.toContain('SECRET');
  } finally {
    await session.close();
  }
});

it('dispatches one stylesheet load inside nested closed shadow roots (#1059)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({ StoryVariables: '$loads = 0', Start: 'Ready' }).replace(
      '<body>',
      `<head><script>
        window.addEventListener('load', () => {
          const host = document.createElement('div');
          const inner = document.createElement('div');
          document.body.append(host);
          host.attachShadow({ mode: 'closed' }).append(inner);
          const root = inner.attachShadow({ mode: 'closed' });
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '${base}/assets/theme.css';
          link.addEventListener('load', () => Story.set('loads', Story.get('loads') + 1));
          root.append(link);
        });
      </script></head><body>`,
    ),
  });
  try {
    expect(await session.get(['loads'])).toEqual({ loads: 1 });
  } finally {
    await session.close();
  }
});

it.each([
  '<style>@import "missing.css"; @import "theme.css"; .fallback { display: none; }</style>',
  '<link rel="stylesheet" href="fallback.css">',
])(
  'keeps fallback CSS and other imports after a passage import fails (#1041)',
  async (sheet) => {
    const session = await openPlaySession({
      trusted: true,
      documentUrl: `${base}/assets/story.html`,
      html: storyHtml({
        StoryVariables: '$error = ""',
        Start: `${sheet}<div>Shown <span class="fallback">Fallback</span><span class="secret">Imported</span></div>`,
      }).replace(
        '<body>',
        `<head><script>
      window.addEventListener('error', (event) => Story.set('error', event.message));
    </script></head><body>`,
      ),
    });
    try {
      expect((await session.observe()).text).toBe('Shown');
      expect((await session.get(['error'])).error).toMatch(
        /stylesheet.*missing\.css/i,
      );
    } finally {
      await session.close();
    }
  },
);

it('applies imports after a head style is appended and after its text is edited (#986)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '',
      Start: `<span class="secret">SECRET</span>
        {button "Add CSS"}{do}
          const style = document.createElement('style');
          style.id = 'dynamic-import';
          style.textContent = '@import "theme.css";';
          document.head.append(style);
        {/do}{/button}
        {button "Edit CSS"}{do}
          document.getElementById('dynamic-import').firstChild.data =
            '@import "data:text/css,.secret%7Bdisplay%3Ainline%7D";';
        {/do}{/button}`,
    }).replace('<body>', `<head><base href="${base}/assets/"></head><body>`),
  });
  try {
    const { text, actions } = await session.observe();
    expect(text).toContain('SECRET');
    const add = actions.find(({ label }) => label === 'Add CSS')!;
    const edit = actions.find(({ label }) => label === 'Edit CSS')!;
    expect((await session.step(add.id)).text).not.toContain('SECRET');
    expect((await session.step(edit.id)).text).toContain('SECRET');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it('expands imports when a head style is enabled through its disabled property (#986)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '',
      Start: `<span class="secret">SECRET</span>
        {button "Enable CSS"}{do}
          document.getElementById('disabled-import').disabled = false;
        {/do}{/button}`,
    }).replace(
      '<body>',
      `<head><script>
        const disabledStyle = document.createElement('style');
        disabledStyle.id = 'disabled-import';
        disabledStyle.disabled = true;
        disabledStyle.textContent = '@import "data:text/css,.secret%7Bdisplay%3Anone%7D";';
        document.head.append(disabledStyle);
      </script></head><body>`,
    ),
  });
  try {
    const { text, actions } = await session.observe();
    expect(text).toContain('SECRET');
    const enable = actions.find(({ label }) => label === 'Enable CSS')!;
    expect((await session.step(enable.id)).text).not.toContain('SECRET');
  } finally {
    await session.close();
  }
});

it('loads imports once for a head link added at startup and reloads it when href changes (#993)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: storyHtml({
      StoryVariables: '$loads = 0',
      Start: `Loads: {$loads}<span class="secret">SECRET</span>
        {button "Change theme"}{do}
          document.getElementById('theme').href = 'imports.css';
        {/do}{/button}
        {button "Add theme"}{do}
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = 'imports.css';
          document.getElementById('theme').remove();
          document.head.append(link);
        {/do}{/button}`,
    }).replace(
      '<body>',
      `<head><base href="${base}/assets/"><script>
        window.addEventListener('load', () => {
          const link = document.createElement('link');
          link.id = 'theme';
          link.rel = 'stylesheet';
          link.href = 'trigger.css';
          link.addEventListener('load', () => Story.set('loads', Story.get('loads') + 1));
          document.head.append(link);
        });
      </script></head><body>`,
    ),
  });
  try {
    const { text, actions } = await session.observe();
    expect(text).toContain('Loads: 1SECRET');
    const change = actions.find(({ label }) => label === 'Change theme')!;
    const add = actions.find(({ label }) => label === 'Add theme')!;
    expect((await session.step(change.id)).text).toContain('Loads: 2');
    expect((await session.observe()).text).not.toContain('SECRET');
    expect((await session.step(add.id)).text).not.toContain('SECRET');
    expect(requests.slice(start)).toEqual([
      '/assets/trigger.css',
      '/assets/imports.css',
      '/theme/main.css',
      '/theme/palette.css',
      '/assets/imports.css',
      '/theme/main.css',
      '/theme/palette.css',
    ]);
  } finally {
    await session.close();
  }
});

it('awaits a replacement stylesheet before the next blocking script (#993)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`<script>
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'trigger.css';
      link.addEventListener('load', () => { link.href = 'imports.css'; }, { once: true });
      document.head.append(link);
    </script>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 13 / 13');
    expect(requests.slice(start)).toEqual([
      '/assets/trigger.css',
      '/assets/imports.css',
      '/theme/main.css',
      '/theme/palette.css',
    ]);
  } finally {
    await session.close();
  }
});

it.each([
  '<style id="theme">.secret { display: none; }</style>',
  '<link id="theme" rel="stylesheet" href="theme.css">',
])(
  'honors CSSOM disabled changes to %s immediately and during play (#995)',
  async (head) => {
    const session = await openPlaySession({
      trusted: true,
      html: storyHtml({
        StoryVariables: '',
        Start: `<span class="secret">SECRET</span>
        {button "Enable theme"}{do}
          themeSheet.disabled = false;
          if (getComputedStyle(document.querySelector('.secret')).display !== 'none')
            throw Error('Expected the enabled sheet to hide the target immediately');
        {/do}{/button}
        {button "Disable theme"}{do}
          themeSheet.disabled = true;
          if (getComputedStyle(document.querySelector('.secret')).display === 'none')
            throw Error('Expected the disabled sheet to reveal the target immediately');
        {/do}{/button}`,
      }).replace(
        '<body>',
        `<head><base href="${base}/assets/">${head}<script>
        const themeSheet = document.getElementById('theme').sheet;
        themeSheet.disabled = true;
        if (!Array.from(document.styleSheets).includes(themeSheet))
          throw Error('Disabled sheet missing from CSSOM');
      </script></head><body>`,
      ),
    });
    try {
      const { text, actions } = await session.observe();
      expect(text).toContain('SECRET');
      const enable = actions.find(({ label }) => label === 'Enable theme')!;
      const disable = actions.find(({ label }) => label === 'Disable theme')!;
      expect((await session.step(enable.id)).text).not.toContain('SECRET');
      expect((await session.step(disable.id)).text).toContain('SECRET');
    } finally {
      await session.close();
    }
  },
);

it('expands leading imports before malformed declarations (#936)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style>
      @import "theme.css";
      p { broken; color: red; }
      @import "missing.css";
    </style>`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 7 / 7');
  } finally {
    await session.close();
  }
});

it.each([malformedCss, '@import "malformed.css" screen;'])(
  'leaves malformed declarations for the DOM to recover with %s (#936)',
  async (source) => {
    const session = await openPlaySession({
      trusted: true,
      html: html(`<style>${source}</style>`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 11 / 11');
    } finally {
      await session.close();
    }
  },
);

it('rebases valid declarations while leaving the recovered CSS intact (#945)', async () => {
  const session = await openPlaySession({
    trusted: true,
    html: html(`<style id="recovered">@import "other/recover-urls.css";</style>
      <script>window.recoveredCSS = document.querySelector('#recovered').textContent;</script>`).replace(
      '$score = Number',
      '$recovered = window.recoveredCSS\n$score = Number',
    ),
  });
  try {
    const css = (await session.get(['recovered'])).recovered;
    expect(css).toContain(`url("${base}/assets/other/images/paper.png")`);
    expect(css).toContain(`url("${base}/assets/other/fonts/sample.woff2")`);
    expect(css).toContain('/* url(keep-relative.png) */');
    expect(css).toMatch(/\.bad \{ color: red;\s*$/);
  } finally {
    await session.close();
  }
});

it.each([
  ':popover-open',
  'my-widget::part(label)',
  'my-widget::part(foo/**/bar)',
  String.raw`my-widget::part(\31 foo)`,
  String.raw`my-widget::part(foo\)bar):not(:hover:active)::before::marker`,
])(
  'expands imports guarded by supported selector %s (#937)',
  async (selector) => {
    const session = await openPlaySession({
      trusted: true,
      html: html(`<style>
        @import "missing.css" supports(selector(my-widget::part()));
        @import "missing.css" supports(selector(my-widget::part(foo, bar)));
        @import "missing.css" supports(selector(my-widget::part(2foo)));
        @import "missing.css" supports(selector(my-widget::part(foo) > span));
        @import "missing.css" supports(selector(my-widget::part(foo).active));
        @import "missing.css" supports(selector(my-widget::part(foo):first-child));
        @import "missing.css" supports(selector(my-widget::part(foo)::before::after));
        @import "missing.css" supports(selector(:is(my-widget::part(foo))));
        @import "theme.css" supports(selector(${selector}));
      </style>`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 7 / 7');
    } finally {
      await session.close();
    }
  },
);

it('preserves stylesheet order and skips disabled, alternate and unrelated links (#819)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`<link rel="stylesheet" href="theme.css">
      <style>:root { --initial-score: 9; }</style>
      <link rel="icon" href="missing.ico">
      <link rel="stylesheet" type="text/less" href="author.less">
      <link rel="stylesheet" href="disabled.css" disabled>
      <link rel="alternate stylesheet" href="alternate.css" title="Alternate">
      <link rel="stylesheet" href="print.css" media="print">`),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 9 / 9');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});

it('rejects a failed author stylesheet instead of booting with missing styles (#819)', async () => {
  await expect(
    openPlaySession({
      trusted: true,
      html: html('<link rel="stylesheet" href="missing.css">'),
    }),
  ).rejects.toThrow(/stylesheet.*missing\.css/i);
});

it.each([
  ['print', `globalThis.theme.media = 'screen';`],
  ['(min-width: 4000px)', `window.happyDOM.setViewport({ width: 4000 });`],
])(
  'loads a head link when its media starts matching (#961): %s',
  async (media, activate) => {
    const start = requests.length;
    const session = await openPlaySession({
      trusted: true,
      html: html(`<link id="theme" rel="StyleSheet" href="imports.css" media="${media}">
      <script>globalThis.theme = document.querySelector('#theme');</script>`).replace(
        '</tw-storydata>',
        `<script type="text/twine-javascript" role="script">
        Story.on('storyinit', () => {
          globalThis.theme.addEventListener('load', event => {
            event.stopImmediatePropagation();
            if (document.querySelector('#theme') !== globalThis.theme) throw Error('Link replaced');
            if (globalThis.theme.getAttribute('href') !== 'imports.css') throw Error('Link URL changed');
            Story.set('score', Number(getComputedStyle(document.documentElement).getPropertyValue('--initial-score')));
          });
          ${activate}
        });
      </script></tw-storydata>`,
      ),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 13 / 0');
      expect(requests.slice(start)).toEqual([
        '/assets/imports.css',
        '/theme/main.css',
        '/theme/palette.css',
      ]);
    } finally {
      await session.close();
    }
  },
);

it.each(['', ' \t\n '])(
  'ignores an empty stylesheet URL instead of loading the document base: %j (#819)',
  async (href) => {
    const start = requests.length;
    const session = await openPlaySession({
      trusted: true,
      html: html(`<link rel="stylesheet" href="${href}">`),
    });
    try {
      expect((await session.observe()).text).toBe('Score: 0 / 0SECRET');
      expect(requests.slice(start)).toEqual([]);
    } finally {
      await session.close();
    }
  },
);

it('resolves a stylesheet after preceding classic scripts change the base (#819)', async () => {
  const start = requests.length;
  const session = await openPlaySession({
    trusted: true,
    html: html(`<script>document.querySelector('base').href = '${base}/assets/';</script>
      <link rel="stylesheet" href="theme.css">`).replace(
      `${base}/assets/`,
      `${base}/wrong/`,
    ),
  });
  try {
    expect((await session.observe()).text).toBe('Score: 7 / 7');
    expect(requests.slice(start)).toEqual(['/assets/theme.css']);
  } finally {
    await session.close();
  }
});
