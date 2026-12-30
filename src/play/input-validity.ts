import type * as HappyDom from 'happy-dom';
import { afterControlAttributeChange } from './form-data';
import { sanitizeTemporalValue, temporalInput } from './temporal-input';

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

function constraintParser(input: Input) {
  return (
    temporalInput(input.type)?.parse ??
    (isNumeric(input) ? readNumber : undefined)
  );
}

function readNumber(value: string): number | undefined {
  if (!htmlNumber.test(value)) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function decimalParts(value: number | bigint): [bigint, number] {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  return [BigInt(whole + fraction), Number(exponent) - fraction.length];
}

function integerScale(values: (number | bigint)[]) {
  const parts = values.map(decimalParts);
  const exponent = Math.min(...parts.map(([, power]) => power));
  return {
    exponent,
    values: parts.map(
      ([mantissa, power]) => mantissa * 10n ** BigInt(power - exponent),
    ),
  };
}

function allowedStep(
  input: Input,
  temporal?: ReturnType<typeof temporalInput>,
) {
  if (input.step.toLowerCase() === 'any') return;
  const authored = readNumber(input.step);
  const step =
    authored !== undefined && authored > 0 ? authored : (temporal?.step ?? 1);
  if (!temporal) return step;
  const scaled = step * temporal.scale;
  // Temporal controls represent whole days, months, weeks or milliseconds.
  return Math.max(1, Math.round(Number.isFinite(scaled) ? scaled : step));
}

function stepMismatch(input: Input): boolean | undefined {
  const parse = constraintParser(input);
  if (!parse) return;
  const temporal = temporalInput(input.type);
  const value = parse(input.value);
  const step = allowedStep(input, temporal);
  if (value === undefined || step === undefined) return false;
  const base = parse(input.min) ?? parse(input.defaultValue) ?? 0;

  // Put all three decimal numbers on the same integer scale before taking
  // the remainder. Number and range allow a small tolerance relative to the step.
  const {
    values: [current, start, increment],
  } = integerScale([value, base, step]);
  const remainder = (current! - start!) % increment!;
  if (temporal) return remainder !== 0n;
  const distance = remainder < 0n ? -remainder : remainder;
  const tolerance = 2n ** 24n;
  return (
    distance * tolerance > increment! &&
    (increment! - distance) * tolerance > increment!
  );
}

function rangeValue(input: Input, text: string): string {
  const minimum = readNumber(input.min);
  const min = minimum ?? 0;
  const max = readNumber(input.max) ?? 100;
  const value = Math.max(
    min,
    Math.min(max, readNumber(text) ?? min / 2 + max / 2),
  );
  const step = allowedStep(input);
  if (step === undefined || max < min) return String(value);

  const base = minimum ?? readNumber(input.defaultValue) ?? 0;
  const { exponent, values } = integerScale([value, base, step, min, max]);
  const [current, start, increment, lower, upper] = values as [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ];
  // Find the two adjacent steps, including with a negative distance from the
  // step base. At a tie the greater value wins.
  const offset = (((current - start) % increment) + increment) % increment;
  if (offset === 0n) return String(value);
  const down = current - offset;
  const up = down + increment;
  if (down < lower && up > upper) return String(value);
  const snapped =
    up <= upper && (down < lower || up - current <= offset) ? up : down;
  return String(Number(`${snapped}e${exponent}`));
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

function rangeMismatch(
  input: Input,
  bound: 'min' | 'max',
): boolean | undefined {
  const parse = constraintParser(input);
  if (!parse) return;
  const value = parse(input.value);
  const min = parse(input.min) ?? (input.type === 'range' ? 0 : undefined);
  const max = parse(input.max) ?? (input.type === 'range' ? 100 : undefined);
  if (value === undefined) return false;
  if (
    input.type === 'time' &&
    min !== undefined &&
    max !== undefined &&
    min > max
  )
    return value > max && value < min;
  return bound === 'min'
    ? min !== undefined && value < min
    : max !== undefined && value > max;
}

function overrideValidity(
  view: HappyDom.BrowserWindow,
  name: string,
  check: (element: unknown) => boolean | undefined,
): void {
  const prototype = view.ValidityState.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
  Object.defineProperty(prototype, name, {
    ...descriptor,
    get(this: Validity) {
      const { element } = this as unknown as { element: unknown };
      return check(element) ?? descriptor.get!.call(this);
    },
  });
}

function installLengthValidity(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): void {
  type Field = Input | HappyDom.HTMLTextAreaElement;
  const edited = new WeakSet<Field>();
  const key = (element: Field) => (element[symbols.proxy] ?? element) as Field;

  for (const prototype of [
    view.HTMLInputElement.prototype,
    view.HTMLTextAreaElement.prototype,
  ]) {
    const value = Object.getOwnPropertyDescriptor(prototype, 'value')!;
    Object.defineProperty(prototype, 'value', {
      ...value,
      set(this: Field, next: string | null) {
        value.set!.call(this, next);
        edited.delete(key(this));
      },
    });
    const dispatch = prototype.dispatchEvent;
    prototype.dispatchEvent = function (this: Field, event) {
      // Mark the edit before listeners can validate or replace the value.
      if (event.type === 'input' && (event as unknown as Event).isTrusted)
        edited.add(key(this));
      return dispatch.call(this as Input & HappyDom.HTMLTextAreaElement, event);
    };
  }

  for (const [flag, attribute] of [
    ['tooShort', 'minlength'],
    ['tooLong', 'maxlength'],
  ] as const) {
    overrideValidity(view, flag, (element) => {
      if (!(
        element instanceof view.HTMLInputElement ||
        element instanceof view.HTMLTextAreaElement
      ))
        return;
      if (
        element instanceof view.HTMLInputElement &&
        !patternTypes.has(element.type)
      )
        return false;
      if (element[symbols.value] === null || !edited.has(key(element)))
        return false;
      const length = element.value.length;
      const limit = /^[\t\n\f\r ]*\+?(\d+)/.exec(
        element.getAttribute(attribute) ?? '',
      );
      if (!limit) return false;
      return flag === 'tooShort'
        ? length > 0 && length < Number(limit[1])
        : length > Number(limit[1]);
    });
  }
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
      const temporal = temporalInput(this.type);
      if (temporal)
        return sanitizeTemporalValue(this.type, current, temporal.parse);
      return this.type === 'range' ? rangeValue(this, current) : current;
    },
    set(this: Input, next: string | null) {
      const type = this.type;
      const temporal = temporalInput(type);
      const text = String(next ?? '');
      if (temporal || type === 'range') {
        this[symbols.value] = temporal
          ? sanitizeTemporalValue(type, text, temporal.parse)
          : rangeValue(this, text);
        return;
      }
      value.set!.call(
        this,
        type === 'number' && readNumber(text) === undefined ? '' : next,
      );
    },
  });
  afterControlAttributeChange(inputPrototype, symbols, (input, attribute) => {
    const current = input[symbols.value];
    if (
      input.type === 'range' &&
      current !== null &&
      attribute.namespaceURI === null &&
      ['min', 'max', 'step', 'value'].includes(attribute.localName)
    )
      input[symbols.value] = rangeValue(input, current);
  });
  installLengthValidity(view, symbols);
  const checks = {
    badInput: (input: Input) =>
      isNumeric(input)
        ? input.value !== '' && readNumber(input.value) === undefined
        : undefined,
    stepMismatch,
    patternMismatch,
    // A DNS label or an address list can match the HTML email syntax even
    // when Happy DOM's single-address check rejects it.
    typeMismatch: (input: Input) => {
      if (input.type === 'url')
        return !!input.value && !URL.canParse(input.value);
      if (input.type === 'email' && input.multiple)
        return (
          !!input.value &&
          input.value.split(',').some((address) => !htmlEmail.test(address))
        );
      return undefined;
    },
    rangeUnderflow: (input: Input) => rangeMismatch(input, 'min'),
    rangeOverflow: (input: Input) => rangeMismatch(input, 'max'),
  };
  for (const [name, check] of Object.entries(checks)) {
    overrideValidity(view, name, (element) =>
      element instanceof view.HTMLInputElement ? check(element) : undefined,
    );
  }
}
