import { afterEach, expect, it } from 'vitest';
import { parseText } from '../../src/interpolation';
import { registerBlockMacro, unregisterBlockMacro } from '../../src/markup/ast';
import {
  clearWidgets,
  registerWidget,
} from '../../src/widgets/widget-registry';

afterEach(() => {
  clearWidgets();
  unregisterBlockMacro('cachebox');
});

it('invalidates cached parse errors when widget block classification changes (#821)', () => {
  const source = '{cachebox}Body{/cachebox}';
  const initial = parseText(source);
  expect(initial).toHaveProperty('error');
  registerWidget('cachebox', [], [], true);
  const block = parseText(source);
  expect(block).toHaveProperty('nodes');
  registerWidget('CACHEBOX', [], [], true);
  expect(parseText(source)).toBe(block);
  registerWidget('cachebox', [], [], false);
  expect(parseText(source)).toHaveProperty('error');
  clearWidgets();
  registerBlockMacro('cachebox');
  expect(parseText(source)).toHaveProperty('nodes');
  unregisterBlockMacro('cachebox');
  expect(parseText(source)).toHaveProperty('error');
});
