import type * as HappyDom from 'happy-dom';

type Input = HappyDom.HTMLInputElement;
type Validity = HappyDom.BrowserWindow['ValidityState']['prototype'];

const patternTypes = new Set([
  'text',
  'search',
  'tel',
  'url',
  'email',
  'password',
]);
const htmlNumber = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
const htmlEmail =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function isNumeric(input: Input): boolean {
  return input.type === 'number' || input.type === 'range';
}

function readNumber(value: string): number | undefined {
  if (!htmlNumber.test(value)) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function decimalParts(value: number): [bigint, number] {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  return [BigInt(whole + fraction), Number(exponent) - fraction.length];
}

function numericStepMismatch(input: Input): boolean {
  const value = readNumber(input.value);
  if (value === undefined || input.step.toLowerCase() === 'any') return false;
  const base = readNumber(input.min) ?? readNumber(input.defaultValue) ?? 0;
  const authoredStep = readNumber(input.step);
  const step =
    authoredStep !== undefined && authoredStep > 0 ? authoredStep : 1;

  // Put all three decimal numbers on the same integer scale before taking
  // the remainder. Allow the browser's small tolerance relative to the step.
  const parts = [value, base, step].map(decimalParts);
  const scale = Math.min(...parts.map(([, exponent]) => exponent));
  const [current, start, increment] = parts.map(
    ([mantissa, exponent]) => mantissa * 10n ** BigInt(exponent - scale),
  ) as [bigint, bigint, bigint];
  const remainder = (current - start) % increment;
  const distance = remainder < 0n ? -remainder : remainder;
  const tolerance = 2n ** 24n;
  return (
    distance * tolerance > increment &&
    (increment - distance) * tolerance > increment
  );
}

function patternMismatch(input: Input): boolean {
  if (!patternTypes.has(input.type) || !input.value) return false;
  const pattern = input.getAttribute('pattern');
  if (pattern === null) return false;
  let expression: RegExp;
  try {
    // Validate the source on its own before adding the full-match wrapper.
    new RegExp(pattern, 'v');
    expression = new RegExp(`^(?:${pattern})$`, 'v');
  } catch {
    return false;
  }
  const values =
    input.type === 'email' && input.multiple
      ? input.value.split(',')
      : [input.value];
  return values.some((value) => !expression.test(value));
}

function dateOrdinal(value: string): bigint | undefined {
  const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return;
  const year = BigInt(match[1]!);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year === 0n || month < 1 || month > 12 || day < 1) return;
  const leap = year % 4n === 0n && (year % 100n !== 0n || year % 400n === 0n);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!
    ? year * 10000n + BigInt(month * 100 + day)
    : undefined;
}

function rangeMismatch(
  input: Input,
  bound: 'min' | 'max',
): boolean | undefined {
  const parse =
    input.type === 'date'
      ? dateOrdinal
      : isNumeric(input)
        ? readNumber
        : undefined;
  if (!parse) return;
  const value = parse(input.value);
  const limit = parse(input[bound]);
  if (value === undefined || limit === undefined) return false;
  return bound === 'min' ? value < limit : value > limit;
}

export function installInputValidity(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  const inputPrototype = view.HTMLInputElement.prototype;
  const value = Object.getOwnPropertyDescriptor(inputPrototype, 'value')!;
  Object.defineProperty(inputPrototype, 'value', {
    ...value,
    get(this: Input) {
      const current = value.get!.call(this) as string;
      if (this.type === 'number' && readNumber(current) === undefined)
        return '';
      if (this.type === 'date' && dateOrdinal(current) === undefined) return '';
      return current;
    },
    set(this: Input, next: string | null) {
      const type = this.type;
      if (type === 'number' || type === 'date') {
        const text = String(next ?? '');
        if (type === 'date') {
          this[symbols.value] = dateOrdinal(text) === undefined ? '' : text;
          return;
        }
        next = readNumber(text) === undefined ? '' : text;
      }
      value.set!.call(this, next);
    },
  });
  const prototype = view.ValidityState.prototype;
  const checks = {
    badInput: (input: Input) =>
      isNumeric(input)
        ? input.value !== '' && readNumber(input.value) === undefined
        : undefined,
    stepMismatch: (input: Input) =>
      isNumeric(input) ? numericStepMismatch(input) : undefined,
    patternMismatch,
    // A DNS label or an address list can match the HTML email syntax even
    // when Happy DOM's single-address check rejects it.
    typeMismatch: (input: Input) =>
      input.type === 'email' && input.multiple
        ? !!input.value &&
          input.value.split(',').some((address) => !htmlEmail.test(address))
        : undefined,
    rangeUnderflow: (input: Input) => rangeMismatch(input, 'min'),
    rangeOverflow: (input: Input) => rangeMismatch(input, 'max'),
  };
  for (const [name, check] of Object.entries(checks)) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      get(this: Validity) {
        const { element } = this as unknown as { element: Input };
        return (
          (element instanceof view.HTMLInputElement
            ? check(element)
            : undefined) ?? descriptor.get!.call(this)
        );
      },
    });
  }
}
