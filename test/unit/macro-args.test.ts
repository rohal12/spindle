import { describe, it, expect } from 'vitest';
import {
  DELAY_PARAMETER,
  MacroArgumentError,
  evaluatePassageName,
  parseMacroArgs,
  readBoundVariable,
} from '../../src/components/macros/macro-args';
import type { StoryData } from '../../src/parser';

describe('parseMacroArgs', () => {
  it.each([
    '2147483648ms',
    '2147483.648s',
    'invalid',
    '100msx',
    '-1ms',
    '1e999',
  ])('rejects the invalid timer delay %j (#976)', (delay) => {
    expect(() => parseMacroArgs(delay, [DELAY_PARAMETER])).toThrow(
      /delay between 0 and 2147483647ms/,
    );
  });

  it('accepts the platform timer limit (#976)', () => {
    expect(parseMacroArgs('2147483647ms', [DELAY_PARAMETER])).toEqual({
      delay: 2_147_483_647,
    });
  });

  it.each([
    ['a', 'b', 'c'],
    ['a', 'c', 'b'],
    ['b', 'a', 'c'],
    ['b', 'c', 'a'],
    ['c', 'a', 'b'],
    ['c', 'b', 'a'],
  ])('consumes boundary flag runs in order %s %s %s (#789)', (...flags) => {
    const declared = ['a', 'b', 'c'].map((name) => ({
      name,
      type: 'flag' as const,
    }));
    expect(parseMacroArgs(flags.join(' '), declared)).toEqual({
      a: true,
      b: true,
      c: true,
    });
    const params = [
      ...declared,
      { name: 'label', type: 'text', required: true },
    ] as const;
    for (let split = 0; split <= flags.length; split++) {
      const source = [
        ...flags.slice(0, split),
        '"Hello"',
        ...flags.slice(split),
      ].join(' ');
      const toolingSpans = new Map();
      expect(parseMacroArgs(source, params, undefined, toolingSpans)).toEqual({
        a: true,
        b: true,
        c: true,
        label: 'Hello',
      });
      for (const param of params) {
        const [start, end] = toolingSpans.get(param);
        expect(source.slice(start, end)).toBe(
          param.name === 'label' ? '"Hello"' : param.name,
        );
      }
    }
  });

  it('keeps operands and the lone required argument beside multiple flags (#789)', () => {
    const params = [
      { name: 'compact', type: 'flag' },
      { name: 'muted', type: 'flag' },
      { name: 'value', type: 'expression', required: true },
    ] as const;
    expect(parseMacroArgs('compact muted', params)).toEqual({
      compact: false,
      muted: true,
      value: 'compact',
    });
    expect(parseMacroArgs('compact + muted', params)).toEqual({
      compact: false,
      muted: false,
      value: 'compact + muted',
    });
    expect(parseMacroArgs('compact "a" + muted', params)).toEqual({
      compact: true,
      muted: false,
      value: '"a" + muted',
    });
  });

  it('keeps a leading-dot number after a flag distinct from member access (#594)', () => {
    const params = [
      { name: 'inline', type: 'flag' },
      { name: 'value', type: 'expression', required: true },
    ] as const;
    expect(parseMacroArgs('inline .5', params)).toEqual({
      inline: true,
      value: '.5',
    });
    expect(parseMacroArgs('inline .field', params)).toEqual({
      inline: false,
      value: 'inline .field',
    });
  });

  it('gives the last parameter the rest of the arguments', () => {
    expect(
      parseMacroArgs('$hp $str * 2', [
        { name: 'target', type: 'variable' },
        { name: 'amount', type: 'expression' },
      ]),
    ).toEqual({ target: '$hp', amount: '$str * 2' });
  });

  it('gives the last expression or text parameter what the others leave', () => {
    const params = [
      { name: 'current', type: 'expression' },
      { name: 'max', type: 'expression' },
      { name: 'label', type: 'string' },
    ] as const;
    expect(parseMacroArgs('$a $b + 1 "HP"', params)).toEqual({
      current: '$a',
      max: '$b + 1',
      label: 'HP',
    });
    // A string after an operator is an operand
    expect(parseMacroArgs('$a $b ?? "5"', params)).toEqual({
      current: '$a',
      max: '$b ?? "5"',
      label: undefined,
    });
  });

  it('keeps quoted strings and brackets in one term', () => {
    expect(
      parseMacroArgs(`"a b" [1, 2] 'c "d"'`, [
        { name: 'first', type: 'string' },
        { name: 'second', type: 'expression' },
        { name: 'third', type: 'text' },
      ]),
    ).toEqual({ first: 'a b', second: '[1, 2]', third: 'c "d"' });
  });

  it('reads text loosely and strings strictly', () => {
    const text = [{ name: 'label', type: 'text' }] as const;
    const string = [{ name: 'label', type: 'string' }] as const;
    expect(parseMacroArgs(String.raw`"Say \"hi\""`, text).label).toBe(
      'Say "hi"',
    );
    expect(parseMacroArgs('"Red', text).label).toBe('Red');
    expect(parseMacroArgs('Go now', text).label).toBe('Go now');
    expect(() => parseMacroArgs('Go now', string)).toThrow(MacroArgumentError);
  });

  it('takes flags off either end', () => {
    const params = [
      { name: 'inline', type: 'flag' },
      { name: 'passage', type: 'expression' },
    ] as const;
    expect(parseMacroArgs('"A" inline', params)).toEqual({
      inline: true,
      passage: '"A"',
    });
    expect(parseMacroArgs('inline "A"', params)).toEqual({
      inline: true,
      passage: '"A"',
    });
    expect(parseMacroArgs('"a" + inline', params)).toEqual({
      inline: false,
      passage: '"a" + inline',
    });
  });

  // #499: a flag with no positional argument beside it is the whole text
  it('takes flags when nothing else is given', () => {
    const one = [{ name: 'compact', type: 'flag' }] as const;
    expect(parseMacroArgs('compact', one)).toEqual({ compact: true });
    expect(parseMacroArgs('', one)).toEqual({ compact: false });
    expect(parseMacroArgs('other', one)).toEqual({ compact: false });

    const two = [
      { name: 'compact', type: 'flag' },
      { name: 'muted', type: 'flag' },
    ] as const;
    expect(parseMacroArgs('compact', two)).toEqual({
      compact: true,
      muted: false,
    });
    expect(parseMacroArgs('muted', two)).toEqual({
      compact: false,
      muted: true,
    });
    expect(parseMacroArgs('compact muted', two)).toEqual({
      compact: true,
      muted: true,
    });
    expect(parseMacroArgs('muted compact', two)).toEqual({
      compact: true,
      muted: true,
    });
  });

  it('takes a lone flag beside an optional argument only', () => {
    const optional = [
      { name: 'compact', type: 'flag' },
      { name: 'label', type: 'expression' },
    ] as const;
    expect(parseMacroArgs('compact', optional)).toEqual({
      compact: true,
      label: undefined,
    });
    // A required argument takes the lone word: {include inline} includes
    // the passage held by the variable `inline`
    const required = [
      { name: 'inline', type: 'flag' },
      { name: 'passage', type: 'passage', required: true },
    ] as const;
    expect(parseMacroArgs('inline', required)).toEqual({
      inline: false,
      passage: 'inline',
    });
    expect(parseMacroArgs('inline inline', required)).toEqual({
      inline: true,
      passage: 'inline',
    });
  });

  it('splits at separators', () => {
    const loop = [
      { name: 'variables', type: 'names' },
      { name: 'of', type: 'separator' },
      { name: 'list', type: 'expression' },
    ] as const;
    expect(parseMacroArgs('@item, @i of $list', loop)).toEqual({
      variables: ['@item', '@i'],
      of: true,
      list: '$list',
    });
    expect(parseMacroArgs('@item in $list', loop)).toEqual({
      variables: ['@item in $list'],
      of: false,
      list: undefined,
    });

    const assignment = [
      { name: 'target', type: 'variable' },
      { name: '=', type: 'separator' },
      { name: 'expression', type: 'expression' },
    ] as const;
    expect(parseMacroArgs('$x = $a == 1 || $b != 2', assignment)).toEqual({
      target: '$x',
      '=': true,
      expression: '$a == 1 || $b != 2',
    });
    expect(parseMacroArgs('$x == 1', assignment)['=']).toBe(false);
  });

  it('reads delays, numbers and options', () => {
    expect(
      parseMacroArgs('2s 5', [
        { name: 'delay', type: 'delay' },
        { name: 'count', type: 'number' },
      ]),
    ).toEqual({ delay: 2000, count: 5 });
    expect(
      parseMacroArgs('"$x" goto "A" priority 3 once other "B"', [
        { name: 'condition', type: 'string' },
        {
          name: 'options',
          type: 'options',
          parameters: [
            { name: 'goto', type: 'string' },
            { name: 'priority', type: 'number' },
            { name: 'once', type: 'flag' },
          ],
        },
      ]),
    ).toEqual({
      condition: '$x',
      options: { goto: 'A', priority: 3, once: true },
    });
  });

  it('leaves missing arguments unset', () => {
    expect(
      parseMacroArgs('', [
        { name: 'a', type: 'expression' },
        { name: 'b', type: 'flag' },
        { name: 'c', type: 'options' },
      ]),
    ).toEqual({ a: undefined, b: false, c: {} });
  });
});

describe('readBoundVariable', () => {
  it('reads the first term', () => {
    expect(readBoundVariable(' "$name" "Enter name"')).toBe('"$name"');
    expect(readBoundVariable('')).toBe('');
  });
});

describe('evaluatePassageName', () => {
  // Only the passages' names matter
  const state = {
    storyData: {
      passages: new Map([
        ['Start', {}],
        ['7', {}],
      ]),
    } as unknown as StoryData,
    currentPassage: 'Start',
  };

  it('gives the value of the expression, as a string', () => {
    expect(evaluatePassageName('"Start"', () => 'Start', state)).toBe('Start');
    expect(evaluatePassageName('3 + 4', () => 7, state)).toBe('7');
  });

  it('throws what the expression throws: there is no text fallback', () => {
    const evaluate = () => {
      throw new SyntaxError('bad');
    };
    expect(() => evaluatePassageName("Bob's room", evaluate, state)).toThrow(
      'bad',
    );
  });

  it('throws for a name no passage has, naming it and the current passage', () => {
    expect(() => evaluatePassageName('$x', () => 'Nowhere', state)).toThrow(
      'No passage named "Nowhere" (in passage "Start")',
    );
  });
});

describe('parseMacroArgs: keyword options (#256)', () => {
  const params = [
    { name: 'condition', type: 'string' },
    {
      name: 'options',
      type: 'options',
      parameters: [
        { name: 'goto', type: 'string' },
        { name: 'priority', type: 'number' },
        { name: 'once', type: 'flag' },
      ],
    },
  ] as const;

  it('reads quoted values and flags', () => {
    expect(parseMacroArgs('"$x" goto "Hall" priority 5 once', params)).toEqual({
      condition: '$x',
      options: { goto: 'Hall', priority: 5, once: true },
    });
  });

  it.each([['goto Hall'], ['goto 123'], ['goto'], ['goto once']])(
    'rejects a string option written as `%s`',
    (options) => {
      expect(() => parseMacroArgs(`"$x" ${options}`, params)).toThrow(
        MacroArgumentError,
      );
    },
  );

  it('leaves out an omitted optional keyword', () => {
    expect(parseMacroArgs('"$x" once', params).options).toEqual({ once: true });
  });

  it.each([[`goto"Hall"`], [`goto'Hall'`]])(
    'reads a quoted value written directly after its keyword: `%s` (#263)',
    (options) => {
      expect(parseMacroArgs(`"$x" ${options} once`, params).options).toEqual({
        goto: 'Hall',
        once: true,
      });
    },
  );

  it('still needs whitespace before a number (#263)', () => {
    expect(parseMacroArgs('"$x" priority5', params).options).toEqual({});
  });
});
