import { expect, it } from 'vitest';
import {
  changesBetween,
  deepClone,
  deepEqual,
  deepEqualStrict,
  shareEqual,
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
