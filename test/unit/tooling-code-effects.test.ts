import { describe, expect, it } from 'vitest';
import {
  analyzeCodeEffects,
  parseCode,
  passagePieces,
  pieceOffset,
} from '../../src/tooling';

describe('public mutation and shape facts (#803)', () => {
  it('distinguishes member mutations from root writes without changing binding roles', () => {
    const source = '$arr.foo = 7; _v = $arr.foo;';
    expect(analyzeCodeEffects(source, 'statements')).toEqual({
      mutations: [
        {
          start: 0,
          end: 8,
          target: { sigil: '$', name: 'arr', path: ['foo'] },
          read: false,
        },
        {
          start: 14,
          end: 16,
          target: { sigil: '_', name: 'v', path: [] },
          read: false,
        },
      ],
      uncertain: [{ start: 19, end: 27, reason: 'escape' }],
    });
    expect(
      parseCode(source, 'statements').refs.map((r) => [r.read, r.write]),
    ).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
  });

  it.each([
    ['$a.foo += 1', ['foo'], true],
    ['++$a.foo', ['foo'], true],
    ['delete $a.foo', ['foo'], false],
    ['delete $a?.foo', ['foo'], false],
    ['[$a.foo] = [1]', ['foo'], false],
    ['({x: $a.foo} = {x: 1})', ['foo'], false],
    ['for ($a.foo of []) {}', ['foo'], false],
    ['$a["foo"][0] = 1', ['foo', '0'], false],
    ['$a = []', [], false],
  ] as const)('attributes %s to its target', (source, path, read) => {
    const result = analyzeCodeEffects(source, 'statements');
    expect(result.mutations).toHaveLength(1);
    expect(result.mutations[0]).toMatchObject({
      target: { sigil: '$', name: 'a', path },
      read,
    });
    expect(result.uncertain).toEqual([]);
  });

  it('retains unknown computed path segments and their source spans', () => {
    const source = '"😀"; %arr[_key].foo = 7';
    const result = analyzeCodeEffects(source, 'statements');
    expect(result.mutations).toEqual([
      {
        start: 6,
        end: 20,
        target: { sigil: '%', name: 'arr', path: [null, 'foo'] },
        read: false,
      },
    ]);
    expect(result.uncertain).toContainEqual({
      start: 6,
      end: 20,
      reason: 'computed-write',
    });
  });

  it.each([
    ['Array.prototype.foo = 7', 'prototype-write'],
    ['delete Array?.prototype.foo', 'prototype-write'],
    ['$a.__proto__.foo = 7', 'prototype-write'],
    ['alias.foo = 7', 'indirect-write'],
    ['Object.defineProperty($a, "foo", {value: 7})', 'call'],
    ['Reflect.set($a, _key, 7)', 'call'],
    ['eval("Array.prototype.foo = 7")', 'call'],
    ['new Constructor()', 'call'],
    ['tag`text`', 'call'],
    ['const alias = $a', 'escape'],
    ['with (obj) { $a.foo = 7 }', 'dynamic-scope'],
  ] as const)('marks shape inference unsafe for %s', (source, reason) => {
    expect(analyzeCodeEffects(source, 'statements').uncertain).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason })]),
    );
  });

  it.each(['$arr.foo', '$arr[0]', '$arr.length', '$arr.map'])(
    'keeps plain reads and ordinary array members usable: %s',
    (source) => {
      expect(analyzeCodeEffects(source)).toEqual({
        mutations: [],
        uncertain: [],
      });
    },
  );

  it.each([
    '$proto = Array.prototype; $proto.foo = 7',
    '$alias = $holder.arr; $alias.foo = 7',
    'const alias = Array.prototype; alias.foo = 7',
    '$aliases = [$holder.arr]',
    'return Array.prototype',
    'const {prototype: proto} = Array; $p = proto; $p.foo = 7',
    '$alias = this',
    '({$alias = Array.prototype} = {}); $alias.foo = 7',
    'for ($alias of [Array.prototype]) { $alias.foo = 7 }',
    'for ($alias of [$holder.arr]) { $alias.foo = 7 }',
    'class C { static alias = Array.prototype }',
  ])('marks escaping member values unsafe: %s', (source) => {
    expect(analyzeCodeEffects(source, 'statements').uncertain).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'escape' })]),
    );
  });

  it('reports indirect mutation targets without pretending they name a story binding', () => {
    expect(
      analyzeCodeEffects('Array.prototype.foo = 7', 'statements').mutations,
    ).toEqual([{ start: 0, end: 19, target: null, read: false }]);
  });

  it('maps decoded code-piece mutation spans back to their original source', () => {
    const source = '{action "$arr.f\\u006fo = 7"}';
    const [piece] = passagePieces(source, [
      {
        name: 'action',
        block: false,
        subMacros: [],
        parameters: [{ name: 'code', type: 'string', holds: 'statements' }],
      },
    ]).filter((p) => p.kind === 'code');
    expect(piece).toBeDefined();
    const [mutation] = analyzeCodeEffects(piece!.code, piece!.goal).mutations;
    expect(mutation!.target).toEqual({
      sigil: '$',
      name: 'arr',
      path: ['foo'],
    });
    expect(
      source.slice(
        pieceOffset(piece!, mutation!.start),
        pieceOffset(piece!, mutation!.end),
      ),
    ).toBe('$arr.f\\u006fo');
  });

  it.each(['$arr.foo =', 'let $arr = []'])(
    'rejects invalid code so callers can treat it as unknown: %s',
    (source) => {
      expect(() => analyzeCodeEffects(source, 'statements')).toThrow();
    },
  );
});
