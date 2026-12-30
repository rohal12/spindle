export const cssMediaNumber = String.raw`[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?`;

type Viewport = Pick<Window, 'innerWidth' | 'innerHeight'>;
type Quantity = { value: number; length: boolean };

const lengthPattern = new RegExp(`(${cssMediaNumber})([a-z]*)`, 'iy');
const functionPattern = /(?:calc|min|max|clamp)?\(/iy;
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

class LengthExpression {
  private index = 0;

  constructor(
    private source: string,
    private view: Viewport,
  ) {}

  parse(): number | undefined {
    const result = this.atom(false);
    if (
      this.index === this.source.length &&
      result &&
      (result.length || result.value === 0) &&
      Number.isFinite(result.value)
    )
      return result.value;
    return undefined;
  }

  private take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.index;
    const match = pattern.exec(this.source);
    if (match) this.index = pattern.lastIndex;
    return match;
  }

  private atom(inMath: boolean): Quantity | undefined {
    const dimension = this.take(lengthPattern);
    if (dimension) {
      const value = Number(dimension[1]);
      const unit = dimension[2]!.toLowerCase();
      if (!unit) return { value, length: false };
      const factor = pixelsPerUnit(unit, this.view);
      if (factor !== undefined) return { value: value * factor, length: true };
      return;
    }

    const opener = this.take(functionPattern)?.[0].toLowerCase();
    if (!opener || (opener === '(' && !inMath)) return;
    const args: Quantity[] = [];
    do {
      this.take(/\s*/y);
      const result = this.expression(false);
      if (!result) return;
      args.push(result);
      this.take(/\s*/y);
    } while (this.take(/,/y));
    if (!this.take(/\)/y)) return;
    const [first, second, third] = args;
    if (args.some((arg) => arg.length !== first!.length)) return;
    switch (opener) {
      case '(':
      case 'calc(':
        return args.length === 1 ? first : undefined;
      case 'min(':
        return {
          value: Math.min(...args.map((arg) => arg.value)),
          length: first!.length,
        };
      case 'max(':
        return {
          value: Math.max(...args.map((arg) => arg.value)),
          length: first!.length,
        };
      case 'clamp(':
        if (args.length === 3)
          return {
            value: Math.max(
              first!.value,
              Math.min(second!.value, third!.value),
            ),
            length: first!.length,
          };
    }
    return undefined;
  }

  private expression(product: boolean): Quantity | undefined {
    const operand = () => (product ? this.atom(true) : this.expression(true));
    let result = operand();
    while (result) {
      const operator = this.take(
        product ? /\s*([*/])\s*/y : /\s+([+-])\s+/y,
      )?.[1];
      if (!operator) return result;
      const right = operand();
      if (!right) return;
      const left = result;
      if (operator === '*') {
        if (left.length && right.length) return;
        result = {
          value: left.value * right.value,
          length: left.length || right.length,
        };
      } else if (operator === '/') {
        if (!left.length && right.length) return;
        result = {
          value: left.value / right.value,
          length: left.length && !right.length,
        };
      } else {
        if (left.length !== right.length) return;
        result = {
          value:
            operator === '+'
              ? left.value + right.value
              : left.value - right.value,
          length: left.length,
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
  return new LengthExpression(source, view).parse();
}
