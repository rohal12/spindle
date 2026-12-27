import { defineInputMacro } from './input-macro';

const decimal = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;

function finiteDecimal(input: unknown): number | undefined {
  if (input === undefined || input === '') return 0;
  const number =
    typeof input === 'number' ||
    (typeof input === 'string' && input.trim() === input && decimal.test(input))
      ? Number(input)
      : NaN;
  return Number.isFinite(number) ? number : undefined;
}

defineInputMacro(
  'numberbox',
  'number',
  (input) => finiteDecimal(input) ?? 0,
  (input) => {
    const number = finiteDecimal(input);
    if (number === undefined)
      throw new TypeError('A numberbox value must be a finite decimal number');
    return number;
  },
);
