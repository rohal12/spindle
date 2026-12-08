/**
 * Checks the npm package as published: every path declared in package.json
 * "exports" must be in the tarball, and the tooling entry point must load in
 * Node and expose its documented API. Requires `bun run build` first.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { build } from 'esbuild';

const projectRoot = resolve(import.meta.dirname!, '../..');
const packageJson = JSON.parse(
  readFileSync(resolve(projectRoot, 'package.json'), 'utf-8'),
);

function packedFiles(): Set<string> {
  // npm still runs the `prepare` script (husky) on pack despite
  // --ignore-scripts. HUSKY=0 makes it a no-op and --foreground-scripts=false
  // keeps its output out of the JSON on stdout.
  const out = execFileSync(
    'npm',
    [
      'pack',
      '--dry-run',
      '--json',
      '--ignore-scripts',
      '--foreground-scripts=false',
    ],
    {
      cwd: projectRoot,
      encoding: 'utf-8',
      env: { ...process.env, HUSKY: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const [pack] = JSON.parse(out) as [{ files: { path: string }[] }];
  return new Set(pack.files.map((f) => f.path));
}

describe('npm package', () => {
  const files = packedFiles();
  const exportTargets = Object.entries(
    packageJson.exports as Record<string, Record<string, string>>,
  ).flatMap(([entry, conditions]) =>
    Object.entries(conditions).map(([condition, target]) => ({
      entry,
      condition,
      path: target.replace(/^\.\//, ''),
    })),
  );

  it.each(exportTargets)('ships $path', ({ path }) => {
    expect(files.has(path)).toBe(true);
  });

  it('ships the play worker next to the play entry', () => {
    expect(files.has('dist/pkg/play-worker.js')).toBe(true);
  });

  it('ships the Node module hooks next to the headless entry (#815)', () => {
    expect(files.has('dist/pkg/headless-module-hooks.js')).toBe(true);
  });
});

describe('@rohal12/spindle/tooling', async () => {
  const tooling = await import(
    pathToFileURL(resolve(projectRoot, packageJson.exports['./tooling'].import))
      .href
  );

  it('exports runtime widget call parameters and metadata-aware pairing (#838, #839)', () => {
    const [definition] = tooling.widgetDefinitions(
      [
        {
          name: 'Widgets',
          tags: ['widget'],
          content:
            '{widget "do" @children @label:text}{@label}{@children}{/widget}',
        },
      ],
      tooling.builtinMacros,
    );
    const invocation = tooling.widgetInvocation(definition);
    expect(invocation).toEqual({
      params: ['@label'],
      holds: { '@label': 'text' },
    });
    expect(definition.params).toEqual(['@children', '@label']);
    const macros = [
      ...tooling.builtinMacros,
      {
        name: 'do',
        block: definition.block,
        subMacros: [],
        widget: invocation,
      },
    ];
    const source = '{do "Title"}{print "Hello"}{/do}';
    const paired = tooling.pairMarkup(
      tooling.tokenizeMarkupTolerant(source, { macros }).tokens,
      { macros, source },
    );
    expect(paired.errors).toEqual([]);
    expect(paired.nodes[0].body.close.start).toBe(source.indexOf('{/do}'));
    expect(paired.nodes[0].body.children[0].token).toMatchObject({
      type: 'macro',
      name: 'print',
    });
  });

  it('exports strict boundary queries that preserve completed inner spans (#785)', () => {
    const source = '{$x + "unterminated} {$y}';
    const endAt = tooling.indexStrictCodeEnds(source);
    expect(endAt(1)).toBe(-1);
    expect(endAt(source.indexOf('{$y}') + 1)).toBe(source.length - 1);
    const unmatched = '{$x'.repeat(4000);
    const unmatchedEndAt = tooling.indexStrictCodeEnds(unmatched);
    for (let start = 1; start < unmatched.length; start += 3) {
      expect(unmatchedEndAt(start)).toBe(-1);
    }
  });

  it('distinguishes builtin do bodies from replacement macros (#644)', () => {
    const source = '{do}Story.defineMacro({name:"textbox",render(){}});{/do}';
    const macros = [
      ...tooling.builtinMacros.filter(
        (macro: { name: string }) => macro.name !== 'do',
      ),
      { name: 'do', block: true, subMacros: [] },
    ];
    expect(tooling.passagePieces(source, macros)).toEqual([]);
    expect(tooling.passagePieces(source, tooling.builtinMacros)).toMatchObject([
      { kind: 'code', goal: 'statements' },
    ]);
  });

  it('exports defineMacro and getMacroRegistry', () => {
    expect(typeof tooling.defineMacro).toBe('function');
    expect(typeof tooling.getMacroRegistry).toBe('function');
    expect(
      tooling
        .getMacroRegistry()
        .some((m: { name: string }) => m.name === 'set'),
    ).toBe(true);
  });

  it('maps decoded passage-name blocks through the public tooling entry point (#793)', () => {
    const source = String.raw`{link "Go" "T{\u0024n + \"}\"}"}{/link}`;
    const piece = tooling
      .passagePieces(source, tooling.builtinMacros)
      .find((p: { kind: string }) => p.kind === 'passage');
    expect(piece.name).toBe('T{$n + "}"}');
    const start = piece.name.indexOf('{');
    const end = tooling.indexStrictCodeEnds(piece.name)(start + 1) + 1;
    expect(end).toBe(piece.name.length);
    expect(
      source.slice(
        tooling.pieceOffset(piece, start),
        tooling.pieceOffset(piece, end),
      ),
    ).toBe(String.raw`{\u0024n + \"}\"}`);
    expect(source.slice(piece.offset, piece.offset + piece.length)).toBe(
      String.raw`"T{\u0024n + \"}\"}"`,
    );
  });

  it('defineMacro throws for a parameter without a type, as Story.defineMacro does', () => {
    expect(() =>
      tooling.defineMacro({
        name: 'untyped',
        parameters: [{ name: 'amount' }],
        render: () => null,
      }),
    ).toThrow('The parameter "amount" of the macro {untyped} has no type.');
    expect(
      tooling
        .getMacroRegistry()
        .some((m: { name: string }) => m.name === 'untyped'),
    ).toBe(false);
  });

  it('exports parseStoryVariables for StoryVariables', () => {
    const schema = tooling.parseStoryVariables(
      '$hp = 100\n$name = "Hero"\n$pc = { stats: { str: 3 } }',
    );
    expect([...schema.keys()]).toEqual(['hp', 'name', 'pc']);
    expect(schema.get('hp')).toMatchObject({ type: 'number', default: 100 });
    expect(schema.get('pc').fields.get('stats').type).toBe('object');
  });

  it('exports parseStoryVariables for StoryTransients', () => {
    const schema = tooling.parseStoryVariables('%npcs = []', '%');
    expect(schema.get('npcs')).toMatchObject({ type: 'array', default: [] });
  });

  it('parseStoryVariables rejects unsupported values', () => {
    expect(() => tooling.parseStoryVariables('$x = undefined')).toThrow(
      /Unsupported type/,
    );
  });

  it('exports the parsing rules', () => {
    for (const name of [
      'lexJs',
      'lexTemplate',
      'parseCode',
      'analyzeCodeEffects',
      'analyzeCodeEffectsBatch',
      'macroArgumentSpans',
      'effectiveWidgetDefinitions',
      'completionContext',
      'findCodeEnd',
      'indexStrictCodeEnds',
      'scanStringLiteral',
      'parseSelectors',
      'tokenizeMarkup',
      'tokenizeMarkupTolerant',
      'transform',
      'passageTarget',
      'evaluatePassageName',
      'collectPassageReferences',
      'validateStoryMarkup',
      'collectStoryPassageReferences',
      'passagePieces',
      'pieceOffset',
      'pairMarkup',
      'isBlockMacro',
      'parseDeclarations',
      'isSigil',
      'splitArgs',
      'splitTopLevel',
      'readQuoted',
      'unescapeQuoted',
      'stripLooseQuotes',
      'endsWithOperator',
      'splitIncludeFlag',
      'parseWidgetDef',
      'widgetDefinitions',
      'variableReferences',
      'parseBoundVariable',
      'discoverMacros',
      'validateVariableReferences',
      'formatPassage',
    ]) {
      expect(typeof tooling[name], name).toBe('function');
    }
    expect(tooling.SIGIL_SCOPES.$).toBe('variable');
    expect(tooling.parseSelectors('.a#b x')).toEqual({
      className: 'a',
      id: 'b',
      end: 5,
    });
    expect(tooling.tokenizeMarkup('{$x}')[0].type).toBe('variable');
    expect(tooling.tokenizeMarkupTolerant('{$x} {if').errors).toHaveLength(1);
    expect(tooling.transform('$x')).toBe('__variables["x"]');
    expect(
      tooling
        .collectPassageReferences('[[Go->Hall]] {goto "Roof"}')
        .map((r: { macro: string }) => r.macro),
    ).toEqual(['link', 'goto']);
  });

  it('exports the runtime binding reader and editable input references (#654)', () => {
    const rawArgs = String.raw` "$\u0078.na\u006de"`;
    const binding = tooling.parseBoundVariable(rawArgs);
    expect(binding).toMatchObject({
      name: 'x',
      path: ['name'],
      explicitSigil: true,
    });
    expect(rawArgs.slice(binding.nameStart, binding.nameEnd)).toBe(
      String.raw`\u0078`,
    );
    for (const term of ['"x"', 'x', String.raw`"$\u0078"`]) {
      const source = `{textbox ${term}}`;
      const refs = tooling.variableReferences(source, tooling.builtinMacros, {
        all: true,
      });
      expect(refs).toHaveLength(1);
      expect(refs[0]).toMatchObject({ sigil: '$', name: 'x', path: [] });
      const { nameStart, nameEnd } = refs[0].binding;
      expect(source.slice(0, nameStart) + 'y' + source.slice(nameEnd)).toBe(
        `{textbox ${term.replace(/x|\\u0078/, 'y')}}`,
      );
    }
  });

  it('validates against the macros it is given, with no state', () => {
    const passages = [
      { name: 'Start', content: '{shout "hi"}x{/shout} {set $a = 1}' },
    ];
    const shout = { name: 'shout', block: true, subMacros: [] };
    const codes = (macros: unknown[]): string[] =>
      tooling
        .validateStoryMarkup(passages, macros)
        .map((d: { code: string }) => d.code);
    // Two sets in one process: what one knows does not leak into the other
    expect(codes([...tooling.builtinMacros, shout])).toEqual([]);
    // Not a block macro for them: its closer closes nothing
    expect(codes(tooling.builtinMacros)).toEqual(['stray-closer']);
    expect(codes([...tooling.builtinMacros, shout])).toEqual([]);
    // The global registry is for the convenience functions only
    expect(tooling.validateMarkup(passages).length).toBeGreaterThan(0);
  });

  it.each([
    ['{print $obj.', 'code'],
    ['{print "$obj.', 'literal'],
  ])('ships completionContext for %s (#636)', (source, kind) => {
    const context = tooling.completionContext(
      source,
      source.length,
      tooling.builtinMacros,
    );
    expect(context.kind).toBe(kind);
    if (context.kind === 'code') {
      expect(context.code).toBe('$obj.');
      expect(tooling.pieceOffset(context, context.cursor)).toBe(source.length);
    }
  });

  it('exports the built-in macros as data', () => {
    expect(Array.isArray(tooling.builtinMacros)).toBe(true);
    expect(Object.isFrozen(tooling.builtinMacros)).toBe(true);
    expect(
      tooling.builtinMacros.some((m: { name: string }) => m.name === 'set'),
    ).toBe(true);
    expect(tooling.getMacroRegistry()).toHaveLength(
      tooling.builtinMacros.length,
    );
  });

  it('still sees the built-in macros when a bundler bundles it', async () => {
    // A bundle reads no file next to it: it has its own directory
    const dir = mkdtempSync(join(tmpdir(), 'spindle-bundle-'));
    try {
      const outfile = join(dir, 'bundle.mjs');
      await build({
        entryPoints: [
          resolve(projectRoot, packageJson.exports['./tooling'].import),
        ],
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile,
        logLevel: 'silent',
      });
      const bundled = await import(pathToFileURL(outfile).href);
      expect(bundled.builtinMacros.length).toBeGreaterThan(0);
      expect(
        bundled
          .getMacroRegistry()
          .some((m: { name: string }) => m.name === 'set'),
      ).toBe(true);
      // The formatter uses the Markdown parser to recognize literal fences,
      // and the published bundle must preserve them in Node without a DOM.
      const fenced =
        '```python\n\tprint("hello world from the story")    \n```\n';
      expect(await bundled.formatPassage(fenced, { maxLineLength: 20 })).toBe(
        fenced,
      );
      expect(
        bundled.validateMarkup([{ name: 'P', content: '{set $a = 1}' }]),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not load or bundle the runtime', () => {
    // Imported or inlined, Preact, zustand and immer would show
    // by name in the bundle (their sources and import specifiers)
    const bundle = readFileSync(
      resolve(projectRoot, 'dist/pkg/story-variables.js'),
      'utf-8',
    );
    expect(bundle.match(/\b(?:preact|zustand|immer)\b/g)).toBeNull();
  });
});
