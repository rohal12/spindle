import { expect, it } from 'vitest';
import { Bindings } from '../../src/js-bindings';
import {
  discoverMacros,
  tokenizeMarkupTolerant,
  validateStoryMarkup,
  type ToolingMacro,
} from '../../src/tooling';
import { getMacroRegistry } from '../../src/registry';
import { validateMarkup } from '../../src/markup/validate';
import { sourcePositions } from '../../src/markup/line-column';
import { splitSigilTemplate } from '../../src/markup/code-attributes';
import { defaultCodeEnd } from '../../src/markup/code-end';
import { vi } from 'vitest';

it.each(['', 'function outer(){'])(
  'reuses enclosing-function ancestors in nested scopes %j (#841)',
  (prefix) => {
    const count = 2000;
    const uses: { name: string; at: number; object: number }[] = [];
    let source = prefix;
    for (let i = 0; i < count; i++) {
      const name = `c${i}`;
      const line = `{const ${name}={};use(${name});`;
      uses.push({
        name,
        at: source.length + line.lastIndexOf(name),
        object: source.length + line.indexOf('{}'),
      });
      source += line;
    }
    source += '}'.repeat(count) + (prefix ? '}' : '');
    const bindings = new Bindings(source);
    const groups = Reflect.get(bindings, 'groups') as { parent: unknown }[];
    let checks = 0;
    for (const group of groups) {
      const parent = group.parent;
      Object.defineProperty(group, 'parent', {
        get() {
          checks++;
          return parent;
        },
      });
    }
    const properties = new Set<string>();
    // Deepest first also exercises reuse of a cached ancestor on later queries.
    for (const use of [...uses].reverse())
      expect(bindings.objectOf(use.name, use.at, properties)).toBe(use.object);
    expect(checks).toBeLessThan(count * 4);
  },
);

it('discovers all distinct configs at increasing lexical depth (#841)', () => {
  const count = 4000;
  const source =
    Array.from(
      { length: count },
      (_, i) => `{const c${i}={name:"m${i}"};Story.defineMacro(c${i});`,
    ).join('') + '}'.repeat(count);
  expect(discoverMacros(source).map(({ name }) => name)).toEqual(
    Array.from({ length: count }, (_, i) => `m${i}`),
  );
});

it.each([false, true])(
  'indexes same-name configs in independent scopes (writes: %s, #827)',
  (writes) => {
    const count = 1000;
    const source = Array.from(
      { length: count },
      (_, i) =>
        `function f${i}(){const config={name:"m${i}"};${writes ? 'config.name = "changed";' : ''}Story.defineMacro(config);}`,
    ).join('\n');
    const filter = Array.prototype.filter;
    let candidates = 0;
    const spy = vi
      .spyOn(Array.prototype, 'filter')
      .mockImplementation(function (
        this: unknown[],
        ...args: Parameters<typeof filter>
      ) {
        if (this[0] && typeof this[0] === 'object' && 'scope' in this[0])
          candidates += this.length;
        return filter.apply(this, args);
      });
    let found;
    try {
      found = discoverMacros(source);
    } finally {
      spy.mockRestore();
    }
    expect(found?.map(({ name }) => name)).toEqual(
      writes ? [] : Array.from({ length: count }, (_, i) => `m${i}`),
    );
    expect(candidates).toBeLessThan(count * 20);
  },
);

it('bounds raw closer searches across unclosed do openers (#791)', () => {
  const source = '{do}\n'.repeat(800);
  const closer = new RegExp('\\{/do\\s*\\}').source;
  const exec = RegExp.prototype.exec;
  let searched = 0;
  const spy = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (
    this: RegExp,
    text: string,
  ) {
    if (this.global && this.source === closer)
      searched += text.length - this.lastIndex;
    return exec.call(this, text);
  });
  try {
    expect(tokenizeMarkupTolerant(source).tokens).toHaveLength(1600);
  } finally {
    spy.mockRestore();
  }
  expect(searched).toBeGreaterThan(0);
  expect(searched).toBeLessThanOrEqual(source.length * 2);
});

it('tolerates many writes to one macro config without argument spreading (#724)', () => {
  const source =
    'let config = {name: "example"};\n' +
    'config = 0;\n'.repeat(130_000) +
    'Story.defineMacro(config);';
  expect(discoverMacros(source)).toEqual([]);
});

it('indexes companion metadata once for many definitions and tokens (#684)', () => {
  const n = 2000;
  let reads = 0;
  const macros: ToolingMacro[] = Array.from({ length: n }, (_, i) => ({
    get name() {
      reads++;
      return `m${i}`;
    },
    block: false,
    get subMacros() {
      reads++;
      return [];
    },
  }));
  const source = '{m0}'.repeat(n);
  expect(
    validateStoryMarkup([{ name: 'Start', content: source }], macros),
  ).toEqual([]);
  expect(tokenizeMarkupTolerant(source, { macros }).errors).toEqual([]);
  expect(reads).toBeLessThan(n * 100);
});

it('discovers a macro after many unmatched bracket kinds in bounded time (#640)', () => {
  const source =
    'const cfg={name:"Valid"};\n' +
    '('.repeat(24000) +
    ']'.repeat(24000) +
    '\nStory.defineMacro(cfg);';
  const start = performance.now();
  expect(discoverMacros(source).map(({ name }) => name)).toEqual(['Valid']);
  expect(performance.now() - start).toBeLessThan(1500);
});

it.each(['', '}', '{$ok}'])(
  'does not rescan unclosed code-attribute sigils before %j (#641)',
  (suffix) => {
    const literal = '{$x '.repeat(2000);
    const value = "console.log('" + literal + suffix + "')";
    const scan = vi.spyOn(defaultCodeEnd, 'closeBrace');
    try {
      expect(splitSigilTemplate(value)).toEqual(
        suffix
          ? [
              {
                text:
                  "console.log('" +
                  (suffix === '}' ? literal.slice(0, -4) : literal),
              },
              { expr: suffix === '}' ? '$x ' : '$ok' },
              { text: "')" },
            ]
          : [{ text: value }],
      );
      expect(scan.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      scan.mockRestore();
    }
    if (!suffix)
      expect(
        validateStoryMarkup(
          [{ name: 'Start', content: `<div onclick="${value}"></div>` }],
          [],
          { tolerant: true },
        ),
      ).toEqual([]);
  },
);

it('keeps later closed and incomplete attribute expressions (#641)', () => {
  // Syntax-error recovery can end at an inner brace even though the outer
  // interpolation is not balanced; indexing must retain that diagnostic span.
  expect(splitSigilTemplate('{$x + {a: }')).toEqual([{ expr: '$x + {a: ' }]);
  expect(splitSigilTemplate('{$x + "}"}')).toEqual([{ expr: '$x + "}"' }]);
  expect(splitSigilTemplate('{$x { {$ok} tail')).toEqual([
    { text: '{$x { ' },
    { expr: '$ok' },
    { text: ' tail' },
  ]);
  expect(splitSigilTemplate('literal {$x {', true)).toEqual([
    { text: 'literal ' },
    { expr: '$x {' },
  ]);
});

it('indexes UTF-16 columns, CRLF, newline offsets and EOF', () => {
  const position = sourcePositions('a\r\n😀b\n');
  expect([0, 1, 2, 3, 5, 6, 7].map(position)).toEqual([
    { line: 1, column: 1 },
    { line: 1, column: 2 },
    { line: 1, column: 3 },
    { line: 2, column: 1 },
    { line: 2, column: 3 },
    { line: 2, column: 4 },
    { line: 3, column: 1 },
  ]);
});

it('resolves a reused macro config without repeatedly scanning its uses (#622)', () => {
  const source =
    'const c={name:"foo",description:"' +
    'a'.repeat(2000) +
    '"};\n' +
    'Story.defineMacro(c);\n'.repeat(200);
  const matchAll = String.prototype.matchAll;
  let bindingScans = 0;
  String.prototype.matchAll = function (this: string, pattern: RegExp) {
    if (pattern.source === '(?<![\\w$])c(?![\\w$])') bindingScans++;
    return matchAll.call(this, pattern);
  };
  let found;
  try {
    found = discoverMacros(source);
  } finally {
    String.prototype.matchAll = matchAll;
  }
  expect(found).toHaveLength(200);
  expect(found!.every((macro) => macro.name === 'foo')).toBe(true);
  expect(bindingScans).toBeLessThanOrEqual(1);
});

it('indexes distinct config identifiers without one full scan per name (#779)', () => {
  const count = 1000;
  const source = Array.from(
    { length: count },
    (_, i) =>
      `const c${i}={name:"macro${i}",render(){return null}};Story.defineMacro(c${i});`,
  ).join('\n');
  const matchAll = String.prototype.matchAll;
  let fullScans = 0;
  String.prototype.matchAll = function (this: string, pattern: RegExp) {
    if (this.length === source.length) fullScans++;
    return matchAll.call(this, pattern);
  };
  let found;
  try {
    found = discoverMacros(source);
  } finally {
    String.prototype.matchAll = matchAll;
  }
  expect(found?.map(({ name }) => name)).toEqual(
    Array.from({ length: count }, (_, i) => `macro${i}`),
  );
  expect(fullScans).toBeLessThan(10);
});

it.each([false, true])(
  'bounds declaration-list scans for distinct configs (reverse uses: %s, #801)',
  (reverse) => {
    const count = 1000;
    const names = Array.from({ length: count }, (_, i) => `c${i}`);
    const source =
      'const ' +
      names.map((name) => `${name}={name:"${name}"}`).join(',') +
      ';\n' +
      (reverse ? [...names].reverse() : names)
        .map((name) => `Story.defineMacro(${name});`)
        .join('\n');
    const charAt = String.prototype.charAt;
    let reads = 0;
    String.prototype.charAt = function (at) {
      if (this.length === source.length) reads++;
      return charAt.call(this, at);
    };
    let found;
    try {
      found = discoverMacros(source);
    } finally {
      String.prototype.charAt = charAt;
    }
    expect(found?.map(({ name }) => name)).toEqual(
      reverse ? [...names].reverse() : names,
    );
    expect(reads).toBeLessThan(source.length * 30);
  },
);

it.each([
  ['arrays', '['.repeat(3000) + '0' + ']'.repeat(3000)],
  ['objects', '{extra:'.repeat(3000) + '0' + '}'.repeat(3000)],
  ['spreads', '{...'.repeat(3000) + '{}' + '}'.repeat(3000)],
  ['groups', '('.repeat(3000) + '0' + ')'.repeat(3000)],
  ['templates', '`x${'.repeat(3000) + '0' + '}`'.repeat(3000)],
])('bounds config reading for deeply nested %s (#631)', (_kind, value) => {
  const source = `Story.defineMacro({extra: ${value}, name: "First", block: true});
Story.defineMacro({name: "Later"});`;
  expect(
    discoverMacros(source).map(({ name, block }) => [name, block]),
  ).toEqual([
    ['First', true],
    ['Later', false],
  ]);
});

it('keeps properties after a deeply nested config spread (#631)', () => {
  const source = `Story.defineMacro({...${'{...'.repeat(3000)}{}${'}'.repeat(3000)}, name: "After"});`;
  expect(discoverMacros(source).map(({ name }) => name)).toEqual(['After']);
});

it('reports long unknown names without quadratic suggestion work (#623)', () => {
  const name = 'a'.repeat(2000);
  const min = Math.min;
  let comparisons = 0;
  Math.min = (...values: number[]) => {
    comparisons++;
    return min(...values);
  };
  let diagnostics;
  try {
    diagnostics = validateStoryMarkup(
      [
        { name: 'Start', content: `[[${name}b]]` },
        { name: name + 'c', content: '' },
      ],
      getMacroRegistry(),
    );
  } finally {
    Math.min = min;
  }
  expect(diagnostics).toMatchObject([
    { code: 'unknown-passage', data: { name: name + 'b' } },
  ]);
  expect(comparisons).toBeLessThan(100_000);
});

it('bounds suggestion comparisons across many candidate macros (#623)', () => {
  const min = Math.min;
  let comparisons = 0;
  Math.min = (...values: number[]) => {
    comparisons++;
    return min(...values);
  };
  let diagnostics;
  try {
    diagnostics = validateMarkup(
      [{ name: 'Start', content: `{${'b'.repeat(80)}}` }],
      {
        isKnownMacro: () => false,
        macroNames: Array.from({ length: 1000 }, (_, i) => 'a'.repeat(80) + i),
      },
    );
  } finally {
    Math.min = min;
  }
  expect(diagnostics).toMatchObject([{ code: 'unknown-macro' }]);
  expect(comparisons).toBeLessThan(110_000);
});

it.each([false, true])(
  'positions many diagnostics without rescanning source prefixes (tolerant: %s, #624)',
  (tolerant) => {
    const source = (tolerant ? '{/bad}\n' : '{bad}\n').repeat(400);
    const indexOf = String.prototype.indexOf;
    let scans = 0;
    String.prototype.indexOf = function (this: string, search, position) {
      if (this === source && search === '\n') scans++;
      return indexOf.call(this, search, position);
    };
    let diagnostics;
    try {
      diagnostics = validateMarkup([{ name: 'Start', content: source }], {
        isKnownMacro: () => false,
        tolerant,
      });
    } finally {
      String.prototype.indexOf = indexOf;
    }
    expect(diagnostics).toHaveLength(400);
    expect(diagnostics![0]).toMatchObject({ line: 1, column: 1, start: 0 });
    expect(diagnostics![399]).toMatchObject({
      line: 400,
      column: 1,
      start: (tolerant ? 7 : 6) * 399,
    });
    expect(scans).toBeLessThan(2000);
  },
);

it('bounds scope-group lookups across many distinct macro configs (#779)', () => {
  const count = 1000;
  const uses: { name: string; at: number; object: number }[] = [];
  let source = '';
  for (let i = 0; i < count; i++) {
    const name = `c${i}`;
    const line = `const ${name}={};use(${name});\n`;
    uses.push({
      name,
      at: source.length + line.lastIndexOf(name),
      object: source.length + line.indexOf('{'),
    });
    source += line;
  }
  const bindings = new Bindings(source);
  // Count interval inspections, independent of machine speed and JIT warmup.
  const groups = Reflect.get(bindings, 'groups') as { open: number }[];
  let reads = 0;
  for (const group of groups) {
    const open = group.open;
    Object.defineProperty(group, 'open', {
      get() {
        reads++;
        return open;
      },
    });
  }
  const properties = new Set<string>();
  for (const use of uses) {
    expect(bindings.objectOf(use.name, use.at, properties)).toBe(use.object);
  }
  expect(reads).toBeLessThan(count * 100);
});

it('checks mutating callees without scanning every preceding statement (#779)', () => {
  const count = 1000;
  const source = Array.from(
    { length: count },
    (_, i) => `const c${i}={name:"macro${i}"};Story.defineMacro(c${i});`,
  ).join('\n');
  const test = RegExp.prototype.test;
  let characters = 0;
  RegExp.prototype.test = function (text: string) {
    if (this.source.startsWith('(?:Object|Reflect)')) characters += text.length;
    return test.call(this, text);
  };
  try {
    expect(discoverMacros(source)).toHaveLength(count);
  } finally {
    RegExp.prototype.test = test;
  }
  expect(characters).toBeLessThan(source.length * 2);
});
