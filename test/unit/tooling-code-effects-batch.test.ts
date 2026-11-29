import { describe, expect, it } from 'vitest';
import {
  analyzeCodeEffectsBatch,
  parseDeclarations,
  passagePieces,
  pieceOffset,
  type CodeShapeBindings,
} from '../../src/tooling';

const declarations = (source: string, sigil: '$' | '%' = '$') =>
  new Map(
    parseDeclarations(source, sigil).declarations.map((d) => [
      d.name,
      d.schema,
    ]),
  );
const bindings: CodeShapeBindings = {
  $: declarations('$flags = []\n$list = []\n$n = 1\n$unknown = window.value'),
  '%': declarations('%queue = []', '%'),
};
const analyze = (...code: string[]) =>
  analyzeCodeEffectsBatch(
    code.map((code) => ({ code, goal: 'statements' })),
    bindings,
  );

describe('whole-story shape safety (#805)', () => {
  it('retains useful array advisories with harmless calls and unrelated unset/primitive reads', () => {
    const effects = analyze(
      '$flags.seen; $flags.length; $flags.includes("a"); %queue.head',
      '$missingCode; $n; $list.nope',
    );
    expect(effects).toEqual([
      { mutations: [], uncertain: [] },
      { mutations: [], uncertain: [] },
    ]);
  });

  it.each(['includes', 'indexOf', 'lastIndexOf'])(
    'recognizes a consumed standard %s call',
    (method) => {
      expect(
        analyze(`_result = $flags["${method}"]("a", $n)`)[0]?.uncertain,
      ).toEqual([]);
    },
  );

  it.each([
    '$flags.seen = 7; _v = $flags.seen',
    'Array.prototype.seen = 7',
    'Object.defineProperty(Array.prototype, "seen", {value: 7})',
    'unknown()',
    '$flags.map(callback)',
    '$flags.includes({valueOf() { unknown() }})',
    '$flags.includes(...args)',
    'const alias = $flags',
    '$unknown',
    '_unknown',
    'return this',
  ])('retains global uncertainty for %s', (source) => {
    expect(analyze(source).flatMap((e) => e.uncertain).length).toBeGreaterThan(
      0,
    );
  });

  it.each(['$flags = []', '$flags.includes = replacement', '$flags[0] = obj'])(
    'does not assume a standard method after any receiver mutation: %s',
    (mutation) => {
      expect(
        analyze('$flags.includes("a")', mutation)[0]?.uncertain,
      ).toContainEqual(expect.objectContaining({ reason: 'call' }));
    },
  );

  it('does not treat assigned or unknown bindings as unset or primitive', () => {
    expect(
      analyze('$missingCode; $n', '$missingCode = []; $n = []')[0]?.uncertain,
    ).toHaveLength(2);
    expect(
      analyzeCodeEffectsBatch(
        [{ code: '$missingCode', goal: 'expression' }],
        {},
      )[0]?.uncertain,
    ).toHaveLength(1);
  });

  it('retains direct mutations to suppress advisories for the affected binding', () => {
    const [effects] = analyze('$flags.seen = 7; $flags.seen');
    expect(effects?.uncertain).toEqual([]);
    expect(effects?.mutations[0]?.target).toEqual({
      sigil: '$',
      name: 'flags',
      path: ['seen'],
    });
  });

  it('preserves code-piece offsets for consumers', () => {
    const source = '{action "$flags.f\\u006fo = 7"}';
    const pieces = passagePieces(source, [
      {
        name: 'action',
        block: false,
        subMacros: [],
        parameters: [{ name: 'code', type: 'string', holds: 'statements' }],
      },
    ]).filter((p) => p.kind === 'code');
    const [effects] = analyzeCodeEffectsBatch(pieces, bindings);
    const mutation = effects!.mutations[0]!;
    expect(
      source.slice(
        pieceOffset(pieces[0]!, mutation.start),
        pieceOffset(pieces[0]!, mutation.end),
      ),
    ).toBe('$flags.f\\u006fo');
  });

  it('throws for invalid pieces rather than treating them as safe', () => {
    expect(() => analyze('$flags.includes("a")', '$n =')).toThrow();
  });
});
