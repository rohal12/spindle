import { domainToASCII } from 'node:url';
import type * as HappyDom from 'happy-dom';
import Color from 'colorjs.io';
import { resetInputValue } from '../utils/form-reset-events';
import {
  afterControlAttributeChange,
  afterControlConnection,
} from './form-data';
import {
  emptyWeekValue,
  formatInputTime,
  formatTemporalStep,
  sanitizeTemporalValue,
  temporalInput,
  temporalTimestamp,
} from './temporal-input';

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
const htmlNumber =
  /^-?(?:(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|\d+\.e[+-]?\d+)$/i;
const htmlEmail =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function asciiEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 0) return address;
  const domain = address.slice(at + 1);
  if (
    !/[^\x00-\x7F]/.test(domain) ||
    /[^a-zA-Z0-9.\-\u0080-\u{10FFFF}]/u.test(domain)
  )
    return address;
  // The suffix prevents the URL parser from interpreting a numeric final
  // label as IPv4. Validate the result as an email address afterwards.
  const suffix = '.example';
  const ascii = domainToASCII(domain + suffix);
  if (!ascii.endsWith(suffix)) return address;
  const converted = address.slice(0, at + 1) + ascii.slice(0, -suffix.length);
  return htmlEmail.test(converted) ? converted : address;
}

function sanitizeAddress(text: string, email: boolean, list: boolean): string {
  const singleLine = text.replace(/[\r\n]/g, '');
  const sanitize = (part: string) => {
    const trimmed = part.replace(/^[\t\f ]+|[\t\f ]+$/g, '');
    return email ? asciiEmail(trimmed) : trimmed;
  };
  return list
    ? singleLine.split(',').map(sanitize).join(',')
    : sanitize(singleLine);
}

function sanitizeColor(text: string): string {
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  const trimmed = text.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  // The browser accepts padded hex colors, but rejects padded color names.
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}(?:[0-9a-f]{2})?)$/i.test(trimmed))
    text = trimmed;
  else if (!text.includes('(') && text !== text.trim()) return '#000000';
  try {
    return new Color(text)
      .to('srgb')
      .toGamut({ method: 'clip' })
      .toString({ format: 'hex', alpha: false, collapse: false });
  } catch {
    return '#000000';
  }
}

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

function integerScale<const Values extends readonly (number | bigint)[]>(
  values: Values,
) {
  const parts = values.map(decimalParts);
  const exponent = Math.min(...parts.map(([, power]) => power));
  return {
    exponent,
    values: parts.map(
      ([mantissa, power]) => mantissa * 10n ** BigInt(power - exponent),
    ) as { [Index in keyof Values]: bigint },
  };
}

function stepOffset(value: bigint, base: bigint, step: bigint): bigint {
  return (((value - base) % step) + step) % step;
}

function isStepMismatch(offset: bigint, step: bigint, temporal: boolean) {
  if (temporal) return offset !== 0n;
  const tolerance = 2n ** 24n;
  return offset * tolerance > step && (step - offset) * tolerance > step;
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
  return isStepMismatch(
    stepOffset(current, start, increment),
    increment,
    !!temporal,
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
  const {
    exponent,
    values: [current, start, increment, lower, upper],
  } = integerScale([value, base, step, min, max]);
  // Find the two adjacent steps, including with a negative distance from the
  // step base. At a tie the greater value wins.
  const offset = stepOffset(current, start, increment);
  if (offset === 0n) return String(value);
  const down = current - offset;
  const up = down + increment;
  if (down < lower && up > upper) return String(value);
  const snapped =
    up <= upper && (down < lower || up - current <= offset) ? up : down;
  return String(Number(`${snapped}e${exponent}`));
}

const attributeValueTypes = new Set([
  'hidden',
  'submit',
  'image',
  'reset',
  'button',
  'checkbox',
  'radio',
]);

function sanitizedValue(input: Input, type: string, current: string): string {
  const email = type === 'email';
  if (type === 'url' || email)
    return sanitizeAddress(current, email, email && input.multiple);
  if (type === 'color') return sanitizeColor(current);
  if (type === 'number' && readNumber(current) === undefined) return '';
  if (['text', 'search', 'tel', 'password'].includes(type))
    return current.replace(/[\r\n]/g, '');
  const temporal = temporalInput(type);
  if (temporal) return sanitizeTemporalValue(type, current, temporal.parse);
  if (type === 'range') return rangeValue(input, current);
  return current;
}

function stepInput(
  input: Input,
  count: number,
  view: HappyDom.BrowserWindow,
): void {
  const { type } = input;
  const temporal = temporalInput(type);
  const parse = constraintParser(input);
  const step = allowedStep(input, temporal);
  if (!parse || step === undefined)
    throw new view.DOMException(
      'This input has no allowed step.',
      'InvalidStateError',
    );

  const minimum = parse(input.min);
  const base = minimum ?? parse(input.defaultValue) ?? 0;
  const min = minimum ?? temporal?.min ?? (type === 'range' ? 0 : undefined);
  const max =
    parse(input.max) ?? temporal?.max ?? (type === 'range' ? 100 : undefined);
  if (min !== undefined && max !== undefined && min > max) return;

  const value = parse(input.value);
  const initial = value ?? (type === 'week' ? emptyWeekValue : 0);
  const {
    exponent,
    values: [current, start, increment, lower, upper],
  } = integerScale([initial, base, step, min ?? 0, max ?? 0]);
  const offset = stepOffset(current, start, increment);
  const first = lower + stepOffset(start, lower, increment);
  const last = upper - stepOffset(upper, start, increment);
  if (min !== undefined && max !== undefined && first > last) return;

  // Snapping an off-step value in the requested direction consumes one step.
  let remaining = count;
  let next = current;
  if (isStepMismatch(offset, increment, !!temporal)) {
    if (remaining > 0) {
      next += increment - offset;
      remaining--;
    } else if (remaining < 0) {
      next -= offset;
      remaining++;
    }
  } else {
    next += offset * 2n < increment ? -offset : increment - offset;
  }
  next += BigInt(remaining) * increment;
  if (min !== undefined && next < lower) next = first;
  if (max !== undefined && next > upper) next = last;
  // Clamping may reverse a step when the current value is already out of range.
  if (
    value !== undefined &&
    ((remaining > 0 && next < current) || (remaining < 0 && next > current))
  )
    return;

  if (temporal) {
    const unscaled =
      exponent >= 0
        ? next * 10n ** BigInt(exponent)
        : next / 10n ** BigInt(-exponent);
    const formatted = formatTemporalStep(type, unscaled, step, BigInt(base));
    if (formatted !== undefined) input.value = formatted;
  } else {
    const number = Number(`${next}e${exponent}`);
    if (Number.isFinite(number)) input.value = String(number);
  }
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

function installValueConversions(view: HappyDom.BrowserWindow): void {
  const input = view.HTMLInputElement.prototype;
  const number = Object.getOwnPropertyDescriptor(input, 'valueAsNumber')!;
  const date = Object.getOwnPropertyDescriptor(input, 'valueAsDate')!;
  Object.defineProperties(input, {
    valueAsNumber: {
      ...number,
      get(this: Input) {
        if (this.type === 'month')
          return Number(temporalInput('month')!.parse(this.value));
        if (['date', 'datetime-local', 'week'].includes(this.type))
          return temporalTimestamp(this.type, this.value);
        return number.get!.call(this);
      },
      set(this: Input, next: number) {
        const value = +next;
        if (Math.abs(value) === Infinity)
          throw new view.TypeError('valueAsNumber cannot be infinite.');
        if (this.type === 'time') {
          this.value = Number.isNaN(value)
            ? ''
            : formatInputTime(Math.floor(value));
          return;
        }
        if (this.type === 'month') {
          const { min, max } = temporalInput('month')!;
          const rounded = Math.sign(value) * Math.round(Math.abs(value));
          this.value =
            rounded >= Number(min) && rounded <= Number(max)
              ? (formatTemporalStep('month', BigInt(rounded), 0, 0n) ?? '')
              : '';
          return;
        }
        number.set!.call(this, value);
      },
    },
    valueAsDate: {
      ...date,
      get(this: Input) {
        if (!['date', 'month', 'week'].includes(this.type))
          return date.get!.call(this);
        const timestamp = temporalTimestamp(this.type, this.value);
        return Number.isNaN(timestamp) ? null : new view.Date(timestamp);
      },
      set(this: Input, next: Date | null) {
        if (this.type !== 'time') return date.set!.call(this, next);
        let milliseconds = NaN;
        if (next != null) {
          try {
            milliseconds = Date.prototype.getTime.call(next);
          } catch {
            throw new view.TypeError('valueAsDate requires a Date or null.');
          }
        }
        this.value = Number.isFinite(milliseconds)
          ? formatInputTime(milliseconds)
          : '';
      },
    },
  });
}

export async function installInputValidity(
  view: HappyDom.BrowserWindow,
  symbols: typeof HappyDom.PropertySymbol,
): Promise<void> {
  const { default: HTMLParser } =
    await import('happy-dom/lib/html-parser/HTMLParser.js');
  type Parser = {
    nextElement: HappyDom.Element;
    parseEndOfStartTag(attributes: string, selfClosed: boolean): void;
  };
  const parser = HTMLParser.prototype as unknown as Parser;
  const { parseEndOfStartTag } = parser;
  const parsing = new WeakSet<Input>();
  parser.parseEndOfStartTag = function (attributes, selfClosed) {
    const element = this.nextElement;
    if (!(element instanceof view.HTMLInputElement))
      return parseEndOfStartTag.call(this, attributes, selfClosed);
    // A parsed control starts with its complete set of authored attributes.
    parsing.add(element);
    try {
      parseEndOfStartTag.call(this, attributes, selfClosed);
    } finally {
      parsing.delete(element);
    }
  };
  const inputPrototype = view.HTMLInputElement.prototype;
  installValueConversions(view);
  inputPrototype.stepUp = function (count = 1) {
    stepInput(this, count | 0, view);
  };
  inputPrototype.stepDown = function (count = 1) {
    stepInput(this, -(count | 0), view);
  };
  const value = Object.getOwnPropertyDescriptor(inputPrototype, 'value')!;
  const cleanValues = new WeakMap<HappyDom.Element, string>();
  const cloneNode = inputPrototype[symbols.cloneNode];
  inputPrototype[symbols.cloneNode] = function (deep) {
    const clone = cloneNode.call(this, deep);
    const clean = cleanValues.get(this[symbols.proxy] ?? this);
    if (clean !== undefined)
      cleanValues.set(clone[symbols.proxy] ?? clone, clean);
    return clone;
  };
  Object.defineProperty(inputPrototype, resetInputValue, {
    configurable: true,
    value(this: Input) {
      const key = this[symbols.proxy] ?? this;
      cleanValues.delete(key);
      if (this.type === 'range')
        cleanValues.set(key, rangeValue(this, this.defaultValue));
    },
  });
  Object.defineProperty(inputPrototype, 'value', {
    ...value,
    get(this: Input) {
      const raw = value.get!.call(this) as string;
      const clean =
        this[symbols.value] === null
          ? cleanValues.get(this[symbols.proxy] ?? this)
          : undefined;
      return sanitizedValue(this, this.type, clean ?? raw);
    },
    set(this: Input, next: string | null) {
      const type = this.type;
      const temporal = temporalInput(type);
      if (temporal || type === 'range') {
        const text = String(next ?? '');
        this[symbols.value] = temporal
          ? sanitizeTemporalValue(type, text, temporal.parse)
          : rangeValue(this, text);
        return;
      }
      if (type === 'url' || type === 'email') {
        const sanitized = sanitizeAddress(
          String(next ?? ''),
          type === 'email',
          type === 'email' && this.multiple,
        );
        value.set!.call(this, sanitized);
        this[symbols.value] = sanitized;
        return;
      }
      if (type === 'number') {
        const text = String(next ?? '');
        next = readNumber(text) === undefined ? '' : text;
      }
      if (type === 'color') next = sanitizeColor(String(next ?? ''));
      value.set!.call(this, next);
    },
  });
  afterControlConnection(inputPrototype, symbols.connectedToNode, (input) => {
    const key = input[symbols.proxy] ?? input;
    // The HTML parser sets an element's attributes before inserting it.
    if (input.type === 'range' && !cleanValues.has(key))
      cleanValues.set(key, rangeValue(input, input.defaultValue));
  });
  afterControlAttributeChange(
    inputPrototype,
    symbols,
    (input, attribute, previous) => {
      if (attribute.namespaceURI !== null || parsing.has(input)) return;
      const name = attribute.localName;
      const key = input[symbols.proxy] ?? input;
      const type = input.type;
      const current = input[symbols.value];
      const clean = cleanValues.get(key);
      if (name === 'type') {
        const oldType = previous?.value?.toLowerCase() ?? 'text';
        const oldValueMode =
          !attributeValueTypes.has(oldType) && oldType !== 'file';
        if (type === 'file' || attributeValueTypes.has(type)) {
          cleanValues.delete(key);
          if (type === 'file' && oldType !== 'file') {
            input[symbols.value] = null;
            input[symbols.files] = new view.FileList();
          } else if (type !== 'file' && oldValueMode) {
            const oldValue = sanitizedValue(
              input,
              oldType,
              current ?? clean ?? input.defaultValue,
            );
            input[symbols.value] = null;
            if (oldValue) input.setAttribute('value', oldValue);
          }
          return;
        }
        if (!oldValueMode) {
          // Entering value mode starts with the attribute and a clean value.
          input[symbols.value] = null;
          cleanValues.delete(key);
        } else if (current !== null) {
          input[symbols.value] = sanitizedValue(
            input,
            type,
            sanitizedValue(input, oldType, current),
          );
          return;
        } else {
          const oldValue = sanitizedValue(
            input,
            oldType,
            clean ?? input.defaultValue,
          );
          cleanValues.set(key, sanitizedValue(input, type, oldValue));
          return;
        }
      }
      if (type !== 'range') {
        if (name === 'value') cleanValues.delete(key);
        return;
      }
      if (!['min', 'max', 'step', 'value', 'type'].includes(name)) return;
      if (current !== null && name !== 'type') {
        input[symbols.value] = rangeValue(input, current);
      } else {
        const live = cleanValues.get(key);
        cleanValues.set(
          key,
          rangeValue(
            input,
            name === 'value'
              ? input.defaultValue
              : (live ?? input.defaultValue),
          ),
        );
      }
    },
  );
  installLengthValidity(view, symbols);
  const checks = {
    badInput: (input: Input) =>
      isNumeric(input)
        ? input.value !== '' && readNumber(input.value) === undefined
        : undefined,
    stepMismatch,
    patternMismatch,
    typeMismatch: (input: Input) => {
      if (input.type === 'url')
        return !!input.value && !URL.canParse(input.value);
      if (input.type === 'email') {
        const value = input.value;
        if (!value) return false;
        const addresses = input.multiple ? value.split(',') : [value];
        return addresses.some((address) => !htmlEmail.test(address));
      }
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
