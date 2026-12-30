export const cssMediaNumber = String.raw`[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?`;

type Viewport = Pick<Window, 'innerWidth' | 'innerHeight'>;
// Exponent of the dimension being parsed (length or resolution). Products
// and quotients can have other exponents before resolving to the final type.
type Quantity = { value: number; dimension: number };

const quantityPattern = new RegExp(`(${cssMediaNumber})([a-z]*)`, 'iy');
const functionPattern = /(?:calc|min|max|clamp|round)?\(/iy;
const roundingStrategy = /(?:nearest|up|down|to-zero)(?![\w-])/iy;
const rounders = new Map([
  ['nearest', Math.round],
  ['up', Math.ceil],
  ['down', Math.floor],
  ['to-zero', Math.trunc],
]);
const mathConstants = new Map([
  ['e', Math.E],
  ['pi', Math.PI],
  ['infinity', Infinity],
  ['-infinity', -Infinity],
  ['nan', NaN],
]);
const constantPattern = /(?:-?infinity|nan|pi|e)(?![\w-])/iy;
const whitespace = String.raw`[\t\n\f\r ]`;
const comment = String.raw`/\*[^*]*(?:\*(?!/)[^*]*)*\*/`;
const trivia = `(?:${whitespace}|${comment})*`;
const spacedTrivia = `(?:${comment})*${whitespace}${trivia}`;
const triviaPattern = new RegExp(trivia, 'y');
const productPattern = new RegExp(`${trivia}(\\*|/(?!\\*))${trivia}`, 'y');
const sumPattern = new RegExp(`${spacedTrivia}([+-])${spacedTrivia}`, 'y');
const absoluteUnits = new Map([
  ['px', 1],
  ['in', 96],
  ['cm', 96 / 2.54],
  ['mm', 96 / 25.4],
  ['q', 96 / 101.6],
  ['pt', 96 / 72],
  ['pc', 16],
]);

// Media queries use initial font metrics. With no layout engine, use the CSS
// fallbacks for glyph metrics and a 16px initial font with a 1.2 line height.
const fontUnits = new Map([
  ['em', 16],
  ['ex', 8],
  ['ch', 8],
  ['cap', 11.2],
  ['ic', 16],
  ['lh', 19.2],
]);

function pixelsPerUnit(unit: string, view: Viewport): number | undefined {
  const absolute = absoluteUnits.get(unit);
  if (absolute !== undefined) return absolute;
  const font = fontUnits.get(unit.replace(/^r/, ''));
  if (font !== undefined) return font;
  // The emulated viewport has no retractable browser UI. Small, large and
  // dynamic viewport units refer to the same dimensions.
  const { innerWidth: width, innerHeight: height } = view;
  switch (unit.replace(/^[sld](?=v)/, '')) {
    case 'vw':
    case 'vi':
      return width / 100;
    case 'vh':
    case 'vb':
      return height / 100;
    case 'vmin':
      return Math.min(width, height) / 100;
    case 'vmax':
      return Math.max(width, height) / 100;
  }
  return undefined;
}

function roundValue(value: number, interval: number, strategy: string): number {
  const step = Math.abs(interval);
  if (step === 0 || Number.isNaN(step)) return NaN;
  if (!Number.isFinite(value)) return step === Infinity ? NaN : value;
  if (step === Infinity) {
    if (strategy === 'up' && value > 0) return Infinity;
    if (strategy === 'down' && value < 0) return -Infinity;
    return value < 0 || Object.is(value, -0) ? -0 : 0;
  }
  const quotient = value / step;
  if (!Number.isFinite(quotient) || Number.isInteger(quotient)) return value;
  return rounders.get(strategy)!(quotient) * step;
}

class DimensionExpression {
  private index = 0;

  constructor(
    private source: string,
    private unitFactor: (unit: string) => number | undefined,
  ) {}

  parse(allowUnitlessZero: boolean): number | undefined {
    const result = this.atom(false);
    if (
      this.index === this.source.length &&
      result &&
      (result.dimension === 1 ||
        (allowUnitlessZero && result.dimension === 0 && result.value === 0))
    )
      return Number.isNaN(result.value) ? 0 : result.value;
    return undefined;
  }

  private take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.index;
    const match = pattern.exec(this.source);
    if (match) this.index = pattern.lastIndex;
    return match;
  }

  private atom(inMath: boolean): Quantity | undefined {
    const quantity = this.take(quantityPattern);
    if (quantity) {
      const value = Number(quantity[1]);
      const unit = quantity[2]!.toLowerCase();
      if (!unit) return { value, dimension: 0 };
      const factor = this.unitFactor(unit);
      if (factor !== undefined) return { value: value * factor, dimension: 1 };
      return;
    }

    const constant = inMath && this.take(constantPattern);
    if (constant)
      return {
        value: mathConstants.get(constant[0].toLowerCase())!,
        dimension: 0,
      };
    const opener = this.take(functionPattern)?.[0].toLowerCase();
    if (!opener || (opener === '(' && !inMath)) return;
    let strategy = 'nearest';
    if (opener === 'round(') {
      this.take(triviaPattern);
      const keyword = this.take(roundingStrategy);
      if (keyword) {
        strategy = keyword[0].toLowerCase();
        this.take(triviaPattern);
        if (!this.take(/,/y)) return;
      }
    }
    const args: Quantity[] = [];
    do {
      this.take(triviaPattern);
      const result = this.expression(false);
      if (!result) return;
      args.push(result);
      this.take(triviaPattern);
    } while (this.take(/,/y));
    if (!this.take(/\)/y)) return;
    const first = args[0]!;
    const [, second, third] = args;
    const { dimension } = first;
    // Grouping and single-argument min/max can carry intermediate powers.
    if (opener === '(' || opener === 'calc(')
      return args.length === 1 ? first : undefined;
    if (args.length === 1 && (opener === 'min(' || opener === 'max('))
      return first;
    if (dimension !== 0 && dimension !== 1) return;
    if (args.some((arg) => arg.dimension !== dimension)) return;
    switch (opener) {
      case 'min(':
        return {
          value: Math.min(...args.map((arg) => arg.value)),
          dimension,
        };
      case 'max(':
        return {
          value: Math.max(...args.map((arg) => arg.value)),
          dimension,
        };
      case 'clamp(':
        if (args.length === 3)
          return {
            value: Math.max(first.value, Math.min(second!.value, third!.value)),
            dimension,
          };
        break;
      case 'round(':
        if (args.length === 2 || (args.length === 1 && dimension === 0))
          return {
            value: roundValue(first.value, second?.value ?? 1, strategy),
            dimension,
          };
    }
    return undefined;
  }

  private expression(product: boolean): Quantity | undefined {
    const operand = () => (product ? this.atom(true) : this.expression(true));
    let result = operand();
    while (result) {
      const operator = this.take(product ? productPattern : sumPattern)?.[1];
      if (!operator) return result;
      const right = operand();
      if (!right) return;
      const left = result;
      if (operator === '*') {
        result = {
          value: left.value * right.value,
          dimension: left.dimension + right.dimension,
        };
      } else if (operator === '/') {
        result = {
          value: left.value / right.value,
          dimension: left.dimension - right.dimension,
        };
      } else {
        if (left.dimension !== right.dimension) return;
        result = {
          value:
            operator === '+'
              ? left.value + right.value
              : left.value - right.value,
          dimension: left.dimension,
        };
      }
    }
    return undefined;
  }
}

/** Resolve a CSS media length against the current viewport. */
export function mediaLengthValue(
  source: string,
  view: Viewport,
): number | undefined {
  return new DimensionExpression(source, (unit) =>
    pixelsPerUnit(unit, view),
  ).parse(true);
}

export function mediaResolutionMath(
  source: string,
  unitFactor: (unit: string) => number | undefined,
): number | undefined {
  const result = new DimensionExpression(source, unitFactor).parse(false);
  return result === undefined ? undefined : Math.max(0, result);
}
