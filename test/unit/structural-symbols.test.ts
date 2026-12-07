import { hasOwn } from '../../src/utils/namespace';
import { afterEach, expect, it } from 'vitest';
import { clearRegistry, registerClass } from '../../src/class-registry';
import {
  changesBetween,
  deepClone,
  deepEqual,
  deepEqualStrict,
  shareEqual,
  sharedPaths,
} from '../../src/structural';

it('compares enumerable symbol keys by identity and value (#810)', () => {
  const key = Symbol('key');
  const before = { label: 'same', [key]: { n: 0 } };
  for (const after of [
    { label: 'same', [key]: { n: 2 } },
    { label: 'same', [Symbol('key')]: { n: 0 } },
    { label: 'same' },
  ]) {
    expect(deepEqual(before, after)).toBe(false);
    expect(deepEqualStrict(before, after)).toBe(false);
    expect(changesBetween({ cache: before }, { cache: after })).toEqual([
      { path: ['cache'], deleted: false, value: after },
    ]);
    expect(shareEqual(before, after)).toEqual(after);
  }
  expect(deepEqual(before, deepClone(before))).toBe(true);
  expect(deepEqualStrict(before, deepClone(before))).toBe(true);
  expect(shareEqual(before, deepClone(before))).toBe(before);
});

it('retains symbol fields and cycles when sharing other changed fields', () => {
  const key = Symbol('self');
  const before: Record<string | symbol, unknown> = { label: 'before' };
  before[key] = before;
  const after = deepClone(before);
  after.label = 'after';
  const shared = shareEqual(before, after);
  expect(shared.label).toBe('after');
  expect(shared[key]).toBe(shared);
  expect(before.label).toBe('before');
});

it('ignores non-enumerable symbol fields consistently with cloning', () => {
  const key = Symbol('hidden');
  const before = Object.defineProperty({}, key, { value: 1 });
  const after = Object.defineProperty({}, key, { value: 2 });
  expect(deepEqual(before, after)).toBe(true);
  expect(deepEqualStrict(before, deepClone(before))).toBe(true);
  expect(changesBetween({ cache: before }, { cache: after })).toEqual([]);
});

it('distinguishes enumerable symbol keys from hidden keys on the other value', () => {
  const first = Symbol('key');
  const second = Symbol('key');
  const before = Object.defineProperty({ [first]: 1 }, second, { value: 2 });
  const after = Object.defineProperty({ [second]: 2 }, first, { value: 1 });
  for (const [a, b] of [
    [before, after],
    [after, before],
  ]) {
    expect(deepEqual(a, b)).toBe(false);
    expect(deepEqualStrict(a, b)).toBe(false);
    expect(shareEqual(a, b)).toEqual(deepClone(b));
    expect(changesBetween({ cache: a }, { cache: b })).toEqual([
      { path: ['cache'], deleted: false, value: b },
    ]);
  }
});

afterEach(clearRegistry);

it.each([Array, Map, Set, Date, RegExp])(
  'preserves enumerable symbols through structural operations on %s subclasses (#830)',
  (Base) => {
    class Cache extends (Base as new () => object) {}
    registerClass('Cache', Cache);
    const score = Symbol('score');
    const self = Symbol('self');
    const hidden = Symbol('hidden');
    const before = Object.assign(new Cache(), { [score]: { n: 1 } });
    Object.defineProperty(before, hidden, { value: 'private' });
    Object.assign(before, { [self]: before });
    const copy = deepClone(before) as unknown as Record<symbol, unknown>;
    expect(copy).toBeInstanceOf(Cache);
    expect(copy[score]).toEqual({ n: 1 });
    expect(copy[score]).not.toBe(before[score]);
    expect(copy[self]).toBe(copy);
    expect(hasOwn(copy, hidden)).toBe(false);
    expect(deepEqualStrict(before, copy)).toBe(true);
    expect(shareEqual(before, copy)).toBe(before);
    expect(
      sharedPaths({ cache: before }).some((paths) => paths.length > 1),
    ).toBe(true);

    for (const after of [
      Object.assign(new Cache(), { [score]: { n: 2 } }),
      Object.assign(new Cache(), { [Symbol('score')]: { n: 1 } }),
      new Cache(),
    ]) {
      Object.assign(after, { [self]: after });
      expect(deepEqual(before, after)).toBe(false);
      expect(deepEqualStrict(before, after)).toBe(false);
      expect(changesBetween({ cache: before }, { cache: after })).toEqual([
        { path: ['cache'], deleted: false, value: after },
      ]);
      const shared = shareEqual(before, after) as Record<symbol, unknown>;
      expect(shared).not.toBe(before);
      expect(deepEqualStrict(shared, after)).toBe(true);
      expect(shared[self]).toBe(shared);
    }
  },
);
