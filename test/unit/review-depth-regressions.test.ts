import { expect, it } from 'vitest';
import { discoverMacros } from '../../src/tooling';
import { formatPassage } from '../../src/format/format-passage';

it.each(['if (true) ', 'for (;;) ', 'while (true) ', 'with (obj) '])(
  'discovers a for-header config through deep %s bodies (#797)',
  (statement) => {
    const source =
      'for (let config={name:"m"};;) ' +
      statement.repeat(8000) +
      'Story.defineMacro(config); Story.defineMacro(config);';
    expect(discoverMacros(source).map((macro) => macro.name)).toEqual(['m']);
  },
);

it.each(['<pre>x</pre>', '```x```'])(
  'leaves markup beyond the nesting limit unchanged around %s (#798)',
  async (inner) => {
    const source = '<div>'.repeat(12000) + inner + '</div>'.repeat(12000);
    expect(await formatPassage(source)).toBe(source);
  },
);
