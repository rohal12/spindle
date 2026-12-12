import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

it('publishes native HTML effect sources from the tooling entry (#854)', async () => {
  const tooling = (await import(
    pathToFileURL(resolve('dist/pkg/tooling.js')).href
  )) as typeof import('../../src/tooling');
  const result = tooling.htmlExecutableSources(
    '<button onclick="Array.prototype.foo &#61; 7">Native</button>',
  );
  expect(result.unknown).toEqual([]);
  expect(result.sources[0]!.code).toBe('Array.prototype.foo = 7');
  expect(
    tooling.analyzeCodeEffectsBatch(result.sources, {})[0]!.uncertain,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ reason: 'prototype-write' }),
    ]),
  );
});
