import { defineInputMacro } from './input-macro';

const decimal = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;

defineInputMacro('numberbox', 'number', (input) => {
  if (input === undefined || input === '') return 0;
  const number =
    typeof input === 'number' ||
    (typeof input === 'string' && input.trim() === input && decimal.test(input))
      ? Number(input)
      : NaN;
  if (!Number.isFinite(number))
    throw new TypeError('A numberbox value must be a finite decimal number');
  return number;
});
