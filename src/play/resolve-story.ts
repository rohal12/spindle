import { glob, open, readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type * as TweeTs from '@rohal12/twee-ts';
import { html as htmlNames, parse, type DefaultTreeAdapterTypes } from 'parse5';
import { errorMessage } from '../utils/error-message';
import { loadOptional, type Importer } from './optional';

/** A story to play: compiled HTML, or a path to HTML, Twee or a project. */
export type StoryInput = { html: string } | { path: string };

export interface ResolvedStory {
  html: string;
  /** The file URL used to resolve relative assets for a path input. */
  documentUrl?: string;
  /** Things worth telling the caller; never errors. */
  notes: string[];
}

interface ResolveEnv {
  /** Where twee-ts looks for the Spindle format (its subfolders). */
  formatSearchDir: string;
  /** The installed Spindle version. */
  version: string;
  importer?: Importer;
}

type TweeTsModule = typeof TweeTs;

/**
 * twee-ts takes a format ID to be the name of the folder holding format.js,
 * not the name inside it. The package keeps its format in `dist/pkg/`, and
 * `formatSearchDir` is `dist/`.
 */
const FORMAT_FOLDER = 'pkg';
const HTML_PATH = /\.html?$/i;
const GLOB_CHARS = /[*?[\]{}]/;

/** `file:line: message` per error; just the message without a location. */
function formatDiagnostic(d: {
  message: string;
  file?: string;
  line?: number;
}): string {
  return d.file !== undefined && d.line !== undefined
    ? `${d.file}:${d.line}: ${d.message}`
    : d.message;
}

function diagnosticsError(
  diagnostics: readonly TweeTs.Diagnostic[],
  fallback: string,
): Error {
  const errors = diagnostics.filter((d) => d.level === 'error');
  return new Error(
    errors.length > 0 ? errors.map(formatDiagnostic).join('\n') : fallback,
  );
}

/** The files a glob pattern matches, sorted. */
async function expandGlob(pattern: string): Promise<string[]> {
  const matches: string[] = [];
  for await (const file of glob(pattern)) matches.push(file);
  return matches.sort();
}

/**
 * The project config less its output and format options. Those are ours: the
 * project's own would write a file, compile for another format, or fetch one.
 */
function withoutFormatOptions(
  config: TweeTs.TweeTsConfig,
): Partial<TweeTs.CompileOptions> {
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key]) =>
        !key.startsWith('format') &&
        !key.startsWith('output') &&
        key !== 'useTweegoPath' &&
        key !== 'noRemote',
    ),
  );
}

/** The compile sources and project config for a path (or glob). */
async function sourcesFor(
  tweeTs: TweeTsModule,
  path: string,
): Promise<{
  sources: string[];
  config: TweeTs.TweeTsConfig;
  outputDirectory: string;
}> {
  let isDirectory = false;
  try {
    isDirectory = (await stat(path)).isDirectory();
  } catch (err) {
    if (!GLOB_CHARS.test(path)) {
      throw new Error(
        `spindle: cannot read story ${path}: ${errorMessage(err)}`,
      );
    }
    // twee-ts does not expand globs.
    const sources = await expandGlob(path);
    if (sources.length === 0) {
      throw new Error(`spindle: no story files match ${path}`);
    }
    return { sources, config: {}, outputDirectory: process.cwd() };
  }
  if (!isDirectory)
    return { sources: [path], config: {}, outputDirectory: dirname(path) };
  // twee-ts resolves config paths and structured excludes against the project
  // directory itself. Rebasing them again would duplicate relative prefixes.
  const config = tweeTs.loadConfig(path) ?? {};
  if (config.sources?.length === 0) {
    throw new Error(`spindle: ${path} has a twee-ts config with no sources`);
  }
  return {
    sources: [...(config.sources ?? [resolve(path)])],
    config,
    outputDirectory: path,
  };
}

/** The diagnostics a thrown twee-ts error carries, when it has any. */
function thrownDiagnostics(err: unknown): TweeTs.Diagnostic[] {
  const diagnostics = (err as { diagnostics?: unknown } | null)?.diagnostics;
  return Array.isArray(diagnostics) ? diagnostics : [];
}

async function compileTwee(
  path: string,
  env: ResolveEnv,
): Promise<{ html: string; documentUrl: string }> {
  const tweeTs = await loadOptional<TweeTsModule>(
    '@rohal12/twee-ts',
    'compiling Twee',
    env.importer,
  );
  const { sources, config, outputDirectory } = await sourcesFor(tweeTs, path);
  const output =
    config.output && config.output !== '-'
      ? config.output
      : resolve(outputDirectory, 'story.html');
  let result: TweeTs.CompileResult;
  try {
    result = await tweeTs.compile({
      ...withoutFormatOptions(config),
      sources,
      outputMode: 'html',
      formatPaths: [env.formatSearchDir],
      formatId: FORMAT_FOLDER,
      noRemote: true,
    });
  } catch (err) {
    // A fatal compile error is thrown with its diagnostics.
    const diagnostics = thrownDiagnostics(err);
    throw diagnostics.length > 0
      ? diagnosticsError(diagnostics, errorMessage(err))
      : err;
  }
  if (result.diagnostics.some((d) => d.level === 'error')) {
    throw diagnosticsError(result.diagnostics, 'spindle: Twee did not compile');
  }
  return { html: result.output, documentUrl: pathToFileURL(output).href };
}

/** The `format-version` of the story's `<tw-storydata>`, if it has one. */
function storyFormatVersion(html: string): string | undefined {
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if (
      'tagName' in node &&
      node.tagName === 'tw-storydata' &&
      node.namespaceURI === htmlNames.NS.HTML
    ) {
      return node.attrs.find(({ name }) => name === 'format-version')?.value;
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        pending.push(node.childNodes[i]!);
    }
  }
  return undefined;
}

/** `resolveStoryHtml` with its environment passed in, for tests. */
export async function resolveStoryHtmlWith(
  input: StoryInput,
  env: ResolveEnv,
): Promise<ResolvedStory> {
  let html: string | undefined;
  let documentUrl: string | undefined;
  if ('html' in input) {
    html = input.html;
  } else {
    if (HTML_PATH.test(input.path)) {
      try {
        const file = await open(input.path, 'r');
        try {
          if (!(await file.stat()).isDirectory()) {
            html = await file.readFile('utf8');
            documentUrl = pathToFileURL(input.path).href;
          }
        } finally {
          await file.close();
        }
      } catch (err) {
        throw new Error(
          `spindle: cannot read story ${input.path}: ${errorMessage(err)}`,
        );
      }
    }
    if (html === undefined)
      ({ html, documentUrl } = await compileTwee(input.path, env));
  }
  const notes: string[] = [];
  const compiledWith = storyFormatVersion(html);
  if (compiledWith !== undefined && compiledWith !== env.version) {
    notes.push(
      `The story was compiled with Spindle ${compiledWith}; it runs on the installed Spindle ${env.version}.`,
    );
  }
  return { html, notes, ...(documentUrl ? { documentUrl } : {}) };
}

/**
 * Turn a story into HTML: inline HTML as given, an `.html` path read, and
 * anything else (a `.twee` file, a glob or a project directory) compiled with
 * the installed Spindle format.
 */
export async function resolveStoryHtml(
  input: StoryInput,
): Promise<ResolvedStory> {
  // Relative to dist/pkg/play.js at runtime; @vite-ignore keeps the build
  // from inlining the files these URLs name.
  const { version } = JSON.parse(
    await readFile(
      new URL(/* @vite-ignore */ '../../package.json', import.meta.url),
      'utf8',
    ),
  ) as { version: string };
  return resolveStoryHtmlWith(input, {
    formatSearchDir: fileURLToPath(
      new URL(/* @vite-ignore */ '..', import.meta.url),
    ),
    version,
  });
}
