// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadOptional } from '../../src/play/optional';
import { resolveStoryHtmlWith } from '../../src/play/resolve-story';
import { storyHtml } from '../headless/story-html';

const root = resolve(__dirname, '../..');
const env = {
  formatSearchDir: resolve(root, 'dist'),
  version: '1.2.3',
};

const STORY_DATA =
  ':: StoryData\n{"ifid":"D674C58C-DEFA-4F70-B7A2-27742230C0FC","format":"spindle"}\n\n';
const TWEE = `${STORY_DATA}:: StoryTitle\nPlay test\n\n:: Start\n[[Next]]\n\n:: Next\nThe end\n`;

const missing = (pkg: string) => async () => {
  throw Object.assign(new Error(`Cannot find package '${pkg}'`), {
    code: 'ERR_MODULE_NOT_FOUND',
  });
};

let tmp: string;
let tweeFile: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'spindle-play-'));
  tweeFile = join(tmp, 'story.twee');
  await writeFile(tweeFile, TWEE);
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('loadOptional', () => {
  it('returns the imported module', async () => {
    const mod = { ok: true };
    expect(
      await loadOptional('happy-dom', 'play sessions', async () => mod),
    ).toBe(mod);
  });
  it('names the feature and package when the package is missing', async () => {
    await expect(
      loadOptional('happy-dom', 'play sessions', missing('happy-dom')),
    ).rejects.toThrow(
      'spindle: play sessions needs happy-dom; install it with npm i -D happy-dom',
    );
  });
  it('rethrows a missing module that is not the package itself', async () => {
    const error = Object.assign(new Error("Cannot find module './other.js'"), {
      code: 'ERR_MODULE_NOT_FOUND',
    });
    await expect(
      loadOptional('happy-dom', 'play sessions', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
  it('rethrows a missing dependency of the package, whose path names it', async () => {
    const error = Object.assign(
      new Error(
        "Cannot find package 'x' imported from /app/node_modules/happy-dom/lib/index.js",
      ),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    await expect(
      loadOptional('happy-dom', 'play sessions', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
  it('rethrows any other import error unchanged', async () => {
    const error = new Error("Cannot find package 'happy-dom'");
    await expect(
      loadOptional('happy-dom', 'play sessions', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});

describe('resolveStoryHtmlWith', () => {
  it('returns inline html with no notes when versions match', async () => {
    const html = storyHtml({ Start: 'Hi' }).replace(
      'format-version="0.0.0"',
      'format-version="1.2.3"',
    );
    expect(await resolveStoryHtmlWith({ html }, env)).toEqual({
      html,
      notes: [],
    });
  });

  it('notes a format version mismatch', async () => {
    const { notes } = await resolveStoryHtmlWith(
      { html: storyHtml({ Start: 'Hi' }) },
      env,
    );
    expect(notes).toEqual([
      'The story was compiled with Spindle 0.0.0; it runs on the installed Spindle 1.2.3.',
    ]);
  });

  it.each(["'0.1.0'", '0.1.0', '"0.1.&#48;"'])(
    'reads version %s from the first actual story element (#948)',
    async (version) => {
      const html = `<!-- <tw-storydata format-version="comment"> -->
        <script>const fake = '<tw-storydata format-version="script">';</script>
        <template><tw-storydata format-version="inert"></tw-storydata></template>
        <TW-STORYDATA data-example=">" FORMAT-VERSION = ${version}></TW-STORYDATA>
        <tw-storydata format-version="later"></tw-storydata>`;
      const { notes } = await resolveStoryHtmlWith({ html }, env);
      expect(notes).toEqual([
        'The story was compiled with Spindle 0.1.0; it runs on the installed Spindle 1.2.3.',
      ]);
    },
  );

  it('reads an .html path', async () => {
    const html = storyHtml({ Start: 'Hi' });
    const file = join(tmp, 'story.html');
    await writeFile(file, html);
    expect((await resolveStoryHtmlWith({ path: file }, env)).html).toBe(html);
  });

  it.each(['.html', '.htm'])(
    'compiles a project directory ending in %s (#921)',
    async (extension) => {
      const dir = join(tmp, `project${extension}`);
      await mkdir(dir);
      await writeFile(join(dir, 'story.twee'), TWEE);
      const result = await resolveStoryHtmlWith({ path: dir }, env);
      expect(result.html).toContain('name="Next"');
      expect(result.documentUrl).toBe(
        pathToFileURL(join(dir, 'story.html')).href,
      );
    },
  );

  it('compiles a .twee file with the installed format', async () => {
    const { html } = await resolveStoryHtmlWith({ path: tweeFile }, env);
    expect(html).toContain('<tw-storydata');
    expect(html).toContain('name="Next"');
  });

  it('compiles a project directory, using its twee-ts.config.json sources', async () => {
    const dir = join(tmp, 'project');
    await mkdir(join(dir, 'story'), { recursive: true });
    await mkdir(join(dir, 'other'), { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({ sources: ['story'] }),
    );
    await writeFile(join(dir, 'story', 'a.twee'), TWEE);
    await writeFile(join(dir, 'other', 'b.twee'), ':: Unrelated\nNo\n');
    const { html } = await resolveStoryHtmlWith({ path: dir }, env);
    expect(html).toContain('name="Next"');
    expect(html).not.toContain('name="Unrelated"');
  });

  it('compiles every .tw/.twee file under a directory without a config', async () => {
    const dir = join(tmp, 'plain');
    await mkdir(join(dir, 'sub'), { recursive: true });
    await writeFile(join(dir, 'a.twee'), TWEE);
    await writeFile(join(dir, 'sub', 'b.tw'), ':: Extra\nMore\n');
    const { html } = await resolveStoryHtmlWith({ path: dir }, env);
    expect(html).toContain('name="Next"');
    expect(html).toContain('name="Extra"');
  });

  it('compiles a project directory the same from any working directory', async () => {
    const dir = join(tmp, 'project-paths');
    await mkdir(join(dir, 'story'), { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({
        sources: ['story'],
        headFile: 'head.html',
        modules: ['mod.js'],
        exclude: ['story/skip.twee'],
      }),
    );
    await writeFile(join(dir, 'head.html'), '<meta name="head-marker" />');
    await writeFile(join(dir, 'mod.js'), 'window.moduleMarker = 1;');
    await writeFile(join(dir, 'story', 'a.twee'), TWEE);
    await writeFile(join(dir, 'story', 'skip.twee'), ':: Skipped\nNo\n');
    const cwd = process.cwd();
    const elsewhere = join(tmp, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    process.chdir(elsewhere);
    try {
      const { html } = await resolveStoryHtmlWith({ path: dir }, env);
      expect(html).toContain('name="head-marker"');
      expect(html).toContain('window.moduleMarker');
      expect(html).toContain('name="Next"');
      expect(html).not.toContain('name="Skipped"');
    } finally {
      process.chdir(cwd);
    }
  });

  it('applies the project exclude from a working directory above the project', async () => {
    const dir = join(tmp, 'project-exclude');
    await mkdir(join(dir, 'story'), { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({ sources: ['story'], exclude: ['story/skip.twee'] }),
    );
    await writeFile(join(dir, 'story', 'a.twee'), TWEE);
    await writeFile(join(dir, 'story', 'skip.twee'), ':: Skipped\nNo\n');
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const { html } = await resolveStoryHtmlWith({ path: dir }, env);
      expect(html).toContain('name="Next"');
      expect(html).not.toContain('name="Skipped"');
    } finally {
      process.chdir(cwd);
    }
  });

  it('applies the project exclude when the project path has glob characters', async () => {
    const dir = join(tmp, 'proj[1]{a,b}');
    await mkdir(join(dir, 'story'), { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({ sources: ['story'], exclude: ['story/skip.twee'] }),
    );
    await writeFile(join(dir, 'story', 'a.twee'), TWEE);
    await writeFile(join(dir, 'story', 'skip.twee'), ':: Skipped\nNo\n');
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const { html } = await resolveStoryHtmlWith({ path: dir }, env);
      expect(html).toContain('name="Next"');
      expect(html).not.toContain('name="Skipped"');
    } finally {
      process.chdir(cwd);
    }
  });

  describe('the options passed to twee-ts', () => {
    /** Compiles `dir` with a fake twee-ts whose config is `config`. */
    async function compileOptions(
      dir: string,
      config: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      let options: Record<string, unknown> = {};
      const fake = {
        loadConfig: () => config,
        compile: async (o: Record<string, unknown>) => {
          options = o;
          return { output: storyHtml({ Start: 'Hi' }), diagnostics: [] };
        },
      };
      await resolveStoryHtmlWith(
        { path: dir },
        { ...env, importer: async () => fake },
      );
      return options;
    }

    it('preserves twee-ts 2 rebased paths and structured excludes (#612)', async () => {
      const dir = join(tmp, 'new-config');
      await mkdir(dir, { recursive: true });
      const config = {
        sources: ['new-config/story'],
        modules: ['new-config/app.js'],
        headFile: 'new-config/head.html',
        exclude: [{ base: dir, glob: 'story/skip.twee' }],
      };
      const options = await compileOptions(dir, config);
      expect(options).toMatchObject(config);
    });

    it('drops every format and output option of the project config', async () => {
      const dir = join(tmp, 'format-options');
      await mkdir(dir, { recursive: true });
      const options = await compileOptions(dir, {
        sources: [dir],
        output: 'out.html',
        outputMode: 'twee3',
        formatId: 'sugarcube-2',
        formatPaths: ['/elsewhere'],
        formatIndices: ['https://example.com/index.json'],
        formatUrls: ['https://example.com/format.js'],
        formatFetchTimeout: 5,
        useTweegoPath: true,
        noRemote: false,
        trim: false,
      });
      expect(options).toEqual({
        sources: [dir],
        trim: false,
        outputMode: 'html',
        formatPaths: [env.formatSearchDir],
        formatId: 'pkg',
        noRemote: true,
      });
    });

    it('preserves excludes already resolved by the compiler', async () => {
      const dir = join(tmp, 'absolute-exclude');
      await mkdir(dir, { recursive: true });
      const cwd = process.cwd();
      process.chdir(tmp);
      try {
        const options = await compileOptions(dir, {
          sources: ['.'],
          exclude: [
            join(dir, 'skip.twee'),
            join(tmp, 'other', '*.twee'),
            join(tmp, 'b[12]', 'x.twee'),
            'rel/*.twee',
          ],
        });
        expect(options.exclude).toEqual([
          join(dir, 'skip.twee'),
          join(tmp, 'other', '*.twee'),
          join(tmp, 'b[12]', 'x.twee'),
          'rel/*.twee',
        ]);
      } finally {
        process.chdir(cwd);
      }
    });
  });

  it('applies an absolute project exclude', async () => {
    const dir = join(tmp, 'project-absolute-exclude');
    await mkdir(join(dir, 'story'), { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({
        sources: ['story'],
        exclude: [join(dir, 'story', 'skip*.twee')],
      }),
    );
    await writeFile(join(dir, 'story', 'a.twee'), TWEE);
    await writeFile(join(dir, 'story', 'skip.twee'), ':: Skipped\nNo\n');
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const { html } = await resolveStoryHtmlWith({ path: dir }, env);
      expect(html).toContain('name="Next"');
      expect(html).not.toContain('name="Skipped"');
    } finally {
      process.chdir(cwd);
    }
  });

  it('compiles the files a glob matches', async () => {
    const dir = join(tmp, 'globbed');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.twee'), TWEE);
    await writeFile(join(dir, 'b.twee'), ':: Extra\nMore\n');
    const { html } = await resolveStoryHtmlWith(
      { path: join(dir, '*.twee') },
      env,
    );
    expect(html).toContain('name="Next"');
    expect(html).toContain('name="Extra"');
  });

  it('rejects a glob that matches nothing', async () => {
    await expect(
      resolveStoryHtmlWith({ path: join(tmp, 'none-*.twee') }, env),
    ).rejects.toThrow(/no story files match .*none-\*\.twee/);
  });

  it('rejects a project config with no sources', async () => {
    const dir = join(tmp, 'empty-sources');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'twee-ts.config.json'),
      JSON.stringify({ sources: [] }),
    );
    await expect(resolveStoryHtmlWith({ path: dir }, env)).rejects.toThrow(
      /empty-sources has a twee-ts config with no sources/,
    );
  });

  it('rejects with file:line diagnostics when Twee does not compile', async () => {
    const bad = join(tmp, 'bad.twee');
    // A passage name used twice is only a warning in twee-ts; an unterminated
    // metadata block is an error with a location.
    await writeFile(bad, `${STORY_DATA}:: Start {"position":\nHi\n`);
    await expect(resolveStoryHtmlWith({ path: bad }, env)).rejects.toThrow(
      /bad\.twee:\d+: /,
    );
  });

  it('rejects with the install message when twee-ts is missing', async () => {
    await expect(
      resolveStoryHtmlWith(
        { path: tweeFile },
        { ...env, importer: missing('@rohal12/twee-ts') },
      ),
    ).rejects.toThrow(
      'spindle: compiling Twee needs @rohal12/twee-ts; install it with npm i -D @rohal12/twee-ts',
    );
  });

  it('does not need twee-ts to read html', async () => {
    const html = storyHtml({ Start: 'Hi' });
    const { html: read } = await resolveStoryHtmlWith(
      { html },
      { ...env, importer: missing('@rohal12/twee-ts') },
    );
    expect(read).toBe(html);
  });

  it('rejects a path that does not exist', async () => {
    await expect(
      resolveStoryHtmlWith({ path: '/nope.twee' }, env),
    ).rejects.toThrow(/nope\.twee/);
  });
});
