/**
 * The parsing rules `@rohal12/spindle/tooling` exports (src/tooling.ts):
 * the same functions the runtime parses with.
 */
import { describe, it, expect } from 'vitest';
import { getMacroRegistry } from '../../src/registry';
import { parseMarkup } from '../../src/markup/parse';
import { astContainsChildren } from '../../src/widgets/ast-scanner';
import {
  parseStoryVariables,
  validatePassages,
} from '../../src/story-variables';
import {
  MarkupError,
  SIGIL_SCOPES,
  endsWithOperator,
  findCodeEnd,
  isSigil,
  lexJs,
  lexTemplate,
  parseSelectors,
  readQuoted,
  scanStringLiteral,
  splitArgs,
  splitIncludeFlag,
  splitTopLevel,
  stripLooseQuotes,
  tokenizeMarkup,
  tokenizeMarkupTolerant,
  transform,
  unescapeQuoted,
  collectStoryPassageReferences,
  passagePieces,
  evaluatePassageName,
  passageTarget,
  parseWidgetDef,
  widgetDefinitions,
  variableReferences,
  validateVariableReferences,
  parseDeclarations,
  discoverMacros,
  validateStoryMarkup,
} from '../../src/tooling';

describe('tooling API: the JavaScript lexer', () => {
  it('lexJs reports code, literals and variables, every character once', () => {
    const code: string[] = [];
    const literals: string[] = [];
    const variables: string[] = [];
    const src = '$a + "$b" /* $c */ + `x${%t}`';
    expect(
      lexJs(src, {
        code: (ch) => code.push(ch),
        literal: (text) => literals.push(text),
        variable: (sigil, name) => variables.push(sigil + name),
      }),
    ).toBe(src.length);
    expect(variables).toEqual(['$a', '%t']);
    expect(literals).toContain('"$b"');
    expect(literals).toContain('/* $c */');
  });

  it('lexJs decides regex versus division by what precedes', () => {
    const literals: string[] = [];
    lexJs('a / b / c; x = /[`]/g', { literal: (t) => literals.push(t) });
    expect(literals).toEqual(['/[`]/g']);
    const after: string[] = [];
    lexJs('f(a) /x/ 2', { literal: (t) => after.push(t) });
    expect(after).toEqual([]);
  });

  it('lexTemplate returns the index past the closing backtick', () => {
    const src = '`a${`b`}c` rest';
    expect(lexTemplate(src, 0)).toBe(src.indexOf(' rest'));
  });

  it('scanStringLiteral stops at the closing quote', () => {
    expect(scanStringLiteral('"a\\"b" c', 0)).toEqual({
      end: 6,
      closed: true,
    });
    expect(scanStringLiteral('"open', 0)).toEqual({ end: 5, closed: false });
  });

  it('findCodeEnd finds the brace that closes the code', () => {
    const src = '{$a + "}" + 1} after';
    expect(findCodeEnd(src, 1)).toBe(src.indexOf('} after'));
    expect(findCodeEnd('{$a + "', 1)).toBe(-1);
  });
});

describe('tooling API: tokens and selectors', () => {
  it('tokenizeMarkup gives flat tokens with offsets', () => {
    const tokens = tokenizeMarkup('Hi {$name}, [[Go->Hall]]{if $x}');
    expect(tokens.map((t) => t.type)).toEqual([
      'text',
      'variable',
      'text',
      'link',
      'macro',
    ]);
    const link = tokens[3]!;
    expect(link).toMatchObject({ target: 'Hall', start: 12, end: 24 });
  });

  it('tokenizeMarkup throws a MarkupError for an unclosed brace', () => {
    expect(() => tokenizeMarkup('{if $x')).toThrow(MarkupError);
  });

  it('knows the sigils', () => {
    expect(SIGIL_SCOPES['$']).toBe('variable');
    expect(isSigil('%')).toBe(true);
    expect(isSigil('a')).toBe(false);
    expect(isSigil(undefined)).toBe(false);
  });

  it('parseSelectors reads class and id selectors and where they end', () => {
    expect(parseSelectors('.big.red#hero {$x}')).toEqual({
      className: 'big red',
      id: 'hero',
      end: 14,
    });
    expect(parseSelectors('.a-{$n} rest')).toEqual({
      className: 'a-{$n}',
      end: 8,
    });
    expect(parseSelectors('{.a ', 1)).toEqual({ className: 'a', end: 4 });
    expect(parseSelectors('plain')).toEqual({ end: 0 });
  });
});

describe('tooling API: argument rules', () => {
  it('splits arguments at top-level commas and values', () => {
    expect(splitArgs('"a, b", f(1, 2), [3, 4]')).toEqual([
      '"a, b"',
      'f(1, 2)',
      '[3, 4]',
    ]);
    expect(splitArgs('"Label" "target"')).toEqual(['"Label"', '"target"']);
    expect(splitTopLevel('a b(c d) e', (ch) => ch === ' ')).toEqual([
      'a',
      'b(c d)',
      'e',
    ]);
  });

  it('reads quoted strings', () => {
    expect(readQuoted('x "a\\"b" y', 2)).toEqual({ value: 'a"b', end: 8 });
    expect(readQuoted('"open', 0)).toBeNull();
    expect(unescapeQuoted('a\\"b\\\\n')).toBe('a"b\\n');
    expect(stripLooseQuotes('"Red')).toBe('Red');
  });

  it('endsWithOperator tells incomplete expressions', () => {
    expect(endsWithOperator('$a +')).toBe(true);
    expect(endsWithOperator('$a')).toBe(false);
    expect(endsWithOperator('/x+/')).toBe(false);
  });

  it('splitIncludeFlag takes the inline flag off either end', () => {
    expect(splitIncludeFlag('inline "Room"')).toEqual({
      inline: true,
      passage: '"Room"',
    });
    expect(splitIncludeFlag('$next inline')).toEqual({
      inline: true,
      passage: '$next',
    });
    expect(splitIncludeFlag('"inline"')).toEqual({
      inline: false,
      passage: '"inline"',
    });
    expect(splitIncludeFlag('"a" + inline')).toEqual({
      inline: false,
      passage: '"a" + inline',
    });
  });
});

describe('tooling API: tolerant tokens', () => {
  const tolerant = (src: string) => tokenizeMarkupTolerant(src);

  it('gives the tokens of well-formed markup, and no errors', () => {
    const src = 'Hi {$a}, [[Go->Hall]] {if $x}yes{/if}';
    expect(tolerant(src)).toEqual({ tokens: tokenizeMarkup(src), errors: [] });
  });

  it.each([
    ['an unclosed macro', 'Hi {$a} then {if $x', 13],
    ['an unclosed link', 'a {$b} [[Go->Hal', 7],
    ['an unclosed attribute value', 'x {$b} <a href="oops', 15],
  ])('keeps the tokens before %s', (_, src, offset) => {
    const { tokens, errors } = tolerant(src);
    expect(errors.map((e) => e.offset)).toEqual([offset]);
    expect(tokens.filter((t) => t.type === 'variable')).toHaveLength(1);
    // Every character is in exactly one token, in order
    let at = 0;
    for (const t of tokens) {
      expect(t.start).toBe(at);
      at = t.end;
    }
    expect(at).toBe(src.length);
  });

  it('reads on after an error, with offsets in the source', () => {
    const src = '{if $x\n[[a]] {$b} [[open\n{$c}';
    const { tokens, errors } = tolerant(src);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ offset: 0, line: 1, column: 1 });
    expect(errors[1]).toMatchObject({ line: 2 });
    const link = tokens.find((t) => t.type === 'link')!;
    expect(src.slice(link.start, link.end)).toBe('[[a]]');
    const variables = tokens.filter((t) => t.type === 'variable');
    expect(variables.map((t) => src.slice(t.start, t.end))).toEqual([
      '{$b}',
      '{$c}',
    ]);
  });
});

describe('tooling API: passage targets', () => {
  it('reads a quoted name as its JavaScript literal, else an expression', () => {
    expect(passageTarget('"Hall"')).toEqual({ kind: 'name', name: 'Hall' });
    expect(passageTarget(' "\\u0048all" ')).toEqual({
      kind: 'name',
      name: 'Hall',
    });
    expect(passageTarget('$room')).toEqual({
      kind: 'expression',
      expression: '$room',
    });
    expect(passageTarget('"a" + $b')).toEqual({
      kind: 'expression',
      expression: '"a" + $b',
    });
  });

  it.each([
    ['a legacy octal escape', '"\\1"'],
    ['\\0 before a digit', '"\\08"'],
    ['\\u and \\x escapes', '"\\u0048\\x61ll"'],
    ['a braced code point', '"\\u{1F600}"'],
    ['a line continuation', '"Ha\\\nll"'],
    ['single quotes', "'it\\'s'"],
  ])('reads %s as JavaScript does (#262)', (_, literal) => {
    expect(passageTarget(literal)).toEqual({
      kind: 'name',
      name: new Function(`return ${literal}`)(),
    });
  });

  it.each([['"\\u{110000}"'], ['"\\x4"'], ['"a\nb"']])(
    'reads the literal %s, which JavaScript rejects, as an expression (#262)',
    (literal) => {
      expect(() => new Function(`return ${literal}`)).toThrow(SyntaxError);
      expect(passageTarget(literal).kind).toBe('expression');
    },
  );

  it('evaluates a name as the story does', () => {
    const state = {
      storyData: { passages: new Map([['Hall', {}]]) },
      currentPassage: 'Start',
    } as never;
    expect(evaluatePassageName('$x', () => 'Hall', state)).toBe('Hall');
    expect(() => evaluatePassageName('$x', () => 'Nope', state)).toThrow(
      'No passage named "Nope" (in passage "Start")',
    );
  });

  it('transforms sigil references into namespace lookups', () => {
    expect(transform('$a + _b + @c + %d + "$e"')).toBe(
      `__variables["a"] + __temporary["b"] + __locals["c"] + __transient["d"] + "$e"`,
    );
    expect(transform('$a = 1; _b++', 'statements')).toBe(
      `__variables["a"] = 1; __temporary["b"]++`,
    );
    expect(() => transform('$__proto__')).toThrow(SyntaxError);
  });
});

describe('tooling API: passage references', () => {
  const macros = getMacroRegistry();
  const refs = (src: string) => collectStoryPassageReferences(src, macros);
  const at = (src: string, ref: { start: number; end: number }) =>
    src.slice(ref.start, ref.end);

  it('finds links, macro arguments, watch actions and dialog bodies', () => {
    const src = [
      '[[Go->Hall]]',
      '{goto "Cellar"}',
      '{include $room}',
      '{link "Go" "Attic"}{/link}',
      '{watch "$x" goto "Roof" dialog "Hint"}',
      '{dialog "Title"}Basement{/dialog}',
    ].join('\n');
    const found = refs(src);
    expect(found.map((r) => [r.macro, r.target, at(src, r)])).toEqual([
      ['link', { kind: 'name', name: 'Hall' }, 'Hall'],
      ['goto', { kind: 'name', name: 'Cellar' }, '"Cellar"'],
      ['include', { kind: 'expression', expression: '$room' }, '$room'],
      ['link', { kind: 'name', name: 'Attic' }, '"Attic"'],
      ['watch', { kind: 'name', name: 'Roof' }, '"Roof"'],
      ['watch', { kind: 'name', name: 'Hint' }, '"Hint"'],
      ['dialog', { kind: 'name', name: 'Basement' }, 'Basement'],
    ]);
  });

  it('returns references in source order whatever the order of keywords (#277)', () => {
    const src = '{watch "$x" dialog "B" goto "A"}';
    const found = refs(src);
    expect(found.map((r) => at(src, r))).toEqual(['"B"', '"A"']);
    expect(found[0]!.start).toBeLessThan(found[1]!.start);
  });

  it.each([
    ['an escaped name', '{watch "x" goto "H\\"all"}', '"H\\"all"', 'H"all'],
    [
      'a name also in the condition',
      '{watch "$x == \'a\'" goto "a"}',
      '"a"',
      'a',
    ],
    ['a name after the keyword', '{watch "x" goto"Hall"}', '"Hall"', 'Hall'],
    ['a quoted {dialog} body', '{dialog "T"}"Hall"{/dialog}', '"Hall"', 'Hall'],
    [
      'a spaced {dialog} body',
      "{dialog 'T'}\n 'Hall' \n{/dialog}",
      "'Hall'",
      'Hall',
    ],
    ['a {goto} name with spaces', '{goto   "Hall"  }', '"Hall"', 'Hall'],
    ['a macro named as its argument', '{goto goto}', 'goto', undefined],
  ])('spans %s as written, quotes included (#260)', (_, src, written, name) => {
    const [ref, ...rest] = refs(src);
    expect(rest).toEqual([]);
    expect(at(src, ref!)).toBe(written);
    expect(ref!.target).toEqual(
      name === undefined
        ? { kind: 'expression', expression: written }
        : { kind: 'name', name },
    );
  });

  it.each([
    ['[[Hall->Hall]]', 8],
    ['[[Hall|Hall]]', 7],
    ['[[Hall<-Hall]]', 2],
    ['[[ Hall | Hall ]]', 10],
    ['[[.c#i Hall->Hall]]', 13],
  ])(
    'spans the target of %s, not a label with its text (#261)',
    (src, start) => {
      expect(refs(src)).toEqual([
        {
          macro: 'link',
          target: { kind: 'name', name: 'Hall' },
          start,
          end: start + 4,
        },
      ]);
    },
  );

  it('uses the effective link widget to resolve bracket references (#1163)', () => {
    const source = '[[Go->Hlla]]';
    const passages = [
      {
        name: 'Library',
        tags: ['widget'],
        content: '{widget "link" @label @target}{@target}{/widget}',
      },
      { name: 'Start', content: source },
    ];
    expect(validateStoryMarkup(passages, macros, { tolerant: true })).toEqual(
      [],
    );
    const [widget] = widgetDefinitions(passages, macros);
    const effective = [
      ...macros,
      { name: 'link', subMacros: [], block: false, widget: widget! },
    ];
    expect(collectStoryPassageReferences(source, effective)).toEqual([]);
    expect(refs(source)).toMatchObject([
      {
        macro: 'link',
        target: { kind: 'name', name: 'Hlla' },
        start: 6,
        end: 10,
      },
    ]);

    passages[0]!.content =
      '{widget "link" @label @target:passage}{@target}{/widget}';
    expect(
      validateStoryMarkup(passages, macros, { tolerant: true }),
    ).toMatchObject([
      { code: 'unknown-passage', start: 6, end: 10, data: { name: 'Hlla' } },
    ]);
  });

  it('attributes bracket arguments by widget position and retains their source spans (#1163)', () => {
    const source = String.raw`[[  T\x61rget <- Label  ]]`;
    const widget = {
      name: 'link',
      block: true,
      subMacros: [],
      widget: {
        params: ['@label', '@children', '@target'],
        holds: { '@label': 'passage' as const, '@target': 'passage' as const },
      },
    };
    const effective = [widget, ...macros];
    expect(
      collectStoryPassageReferences(source, effective).map((ref) => [
        ref.target,
        at(source, ref),
      ]),
    ).toEqual([
      [{ kind: 'name', name: String.raw`T\x61rget` }, String.raw`T\x61rget`],
      [{ kind: 'name', name: 'Label' }, 'Label'],
    ]);
    expect(collectStoryPassageReferences('[[Same]]', effective)).toHaveLength(
      1,
    );
  });

  it('checks markup and code only in the declared link widget arguments (#1163)', () => {
    const source = '[[{$literal}->$expression]]';
    const widget = {
      name: 'link',
      block: false,
      subMacros: [],
      widget: {
        params: ['@label', '@target'],
        holds: { '@target': 'expression' as const },
      },
    };
    const effective = [...macros, widget];
    expect(passagePieces(source, effective)).toMatchObject([
      {
        kind: 'code',
        code: '$expression',
        offset: source.indexOf('$expression'),
      },
    ]);
    expect(
      variableReferences(source, effective).map((ref) => at(source, ref)),
    ).toEqual(['$expression']);
  });

  it('gives one reference per argument (#260)', () => {
    const n = 2000;
    const src = '{goto "Hall"} {include $room} [[Hall]] '.repeat(n);
    const found = refs(src);
    expect(found).toHaveLength(3 * n);
    expect(new Set(found.map((r) => r.start)).size).toBe(3 * n);
  });

  it('reads half-typed markup', () => {
    const src = '[[Go->Hall]] {goto "Cellar"} {goto "Att';
    expect(refs(src).map((r) => at(src, r))).toEqual(['Hall', '"Cellar"']);
  });
});

describe('widgetDefinitions (#462)', () => {
  const widgets = (content: string, name = 'Widgets') =>
    widgetDefinitions([{ name, tags: ['widget'], content }]);

  it('reads the name, parameters and offsets of a definition', () => {
    const content = '{widget "Box" @a @b}<b>{@children}</b>{/widget}';
    const [def] = widgets(content);
    expect(def).toMatchObject({
      name: 'Box',
      params: ['@a', '@b'],
      block: true,
      passage: 'Widgets',
      start: 0,
      end: content.indexOf('<b>'),
      closeStart: content.indexOf('{/widget}'),
    });
    expect(content.slice(def!.nameStart, def!.nameEnd)).toBe('Box');
  });

  it.each([
    ['double quotes', '{widget "Two words" @p}x{/widget}', 'Two words'],
    ['single quotes', "{widget 'single' @p}x{/widget}", 'single'],
    ['a bare name', '{widget bare @p}x{/widget}', 'bare'],
  ])('reads %s', (_, content, name) => {
    const [def] = widgets(content);
    expect(def!.name).toBe(name);
    expect(content.slice(def!.nameStart, def!.nameEnd)).toBe(name);
  });

  it('ignores parameters that do not start with @', () => {
    expect(widgets('{widget "W" $x @y z}a{/widget}')[0]!.params).toEqual([
      '@y',
    ]);
  });

  it('takes only StoryInit and passages tagged widget', () => {
    const content = '{widget "A"}a{/widget}';
    expect(widgetDefinitions([{ name: 'Other', content }])).toEqual([]);
    expect(widgetDefinitions([{ name: 'StoryInit', content }])).toHaveLength(1);
  });

  it('does not count {@children} in comments or {do} bodies', () => {
    expect(
      widgets('{widget "A"}<!-- {@children} -->a{/widget}')[0]!.block,
    ).toBe(false);
    expect(
      widgets('{widget "A"}{do}"{@children}"{/do}a{/widget}')[0]!.block,
    ).toBe(false);
  });

  it('gives {@children} to the innermost nested definition', () => {
    const defs = widgets(
      '{widget "Outer"}{widget "Inner"}{@children}{/widget}{/widget}',
    );
    expect(defs.map((d) => [d.name, d.block])).toEqual([
      ['Outer', false],
      ['Inner', true],
    ]);
    expect(defs[1]!.start).toBeGreaterThan(defs[0]!.start);
  });

  it('reports a half-typed definition without a closer', () => {
    const [def] = widgets('{widget "Open"}{@children}');
    expect(def).toMatchObject({ name: 'Open', block: true });
    expect(def!.closeStart).toBeUndefined();
  });

  it('counts offsets in UTF-16 units across CRLF and multibyte text', () => {
    const content = '\r\n😀 {widget "Wé😀" @p}x{/widget}';
    const [def] = widgets(content);
    expect(content.slice(def!.start, def!.end)).toBe('{widget "Wé😀" @p}');
    expect(content.slice(def!.nameStart, def!.nameEnd)).toBe('Wé😀');
    expect(content.slice(def!.closeStart)).toBe('{/widget}');
  });

  it('reads a {@children} in an attribute through the given macros', () => {
    const content = '{widget "A"}{button "{@children}"}x{/button}{/widget}';
    const macros = getMacroRegistry();
    const [def] = widgetDefinitions(
      [{ name: 'Widgets', tags: ['widget'], content }],
      macros,
    );
    expect(def!.block).toBe(true);
  });

  it('parseWidgetDef reads the arguments alone', () => {
    expect(parseWidgetDef('"Box" @a')).toEqual({ name: 'Box', params: ['@a'] });
  });

  it.each([
    ['spaces', '"Box" @a @b'],
    ['commas', '"Box" @a, @b'],
    ['commas and no spaces', '"Box" @a,@b,'],
  ])('reads parameters separated by %s (#470)', (_, rawArgs) => {
    expect(parseWidgetDef(rawArgs)).toEqual({
      name: 'Box',
      params: ['@a', '@b'],
    });
    // The {widget} macro registers what parseWidgetDef reads
    const [def] = widgets(`{widget ${rawArgs}}{@a}{/widget}`);
    expect(def!.params).toEqual(['@a', '@b']);
  });

  it('reads what a parameter holds after a colon (#480)', () => {
    expect(parseWidgetDef('"choice" @label @target:passage, @cost')).toEqual({
      name: 'choice',
      params: ['@label', '@target', '@cost'],
      holds: { '@target': 'passage' },
    });
    // A word that holds nothing is reported, the name still read
    expect(parseWidgetDef('"choice" @target:pasage')).toEqual({
      name: 'choice',
      params: ['@target'],
      badHolds: [{ param: '@target', written: 'pasage' }],
    });
    const [def] = widgets(
      '{widget "choice" @label @target:passage}{@label}{/widget}',
    );
    expect(def).toMatchObject({ holds: { '@target': 'passage' } });
  });

  describe('the calls of a widget that declares what its arguments hold (#480)', () => {
    const passages = [
      {
        name: 'Widgets',
        tags: ['widget'],
        content:
          '{widget "choice" @label @target:passage @cost}{@label}{/widget}',
      },
      {
        name: 'Start',
        content:
          '{choice "Leave" "NoSuchPassage"}\n{choice "Stay" "Hall", 3}\n{choice "Dyn" $where}\n{CHOICE "Up" "Nowhere"}',
      },
      { name: 'Hall', content: 'Hall.' },
    ];

    it('validateStoryMarkup finds a passage name no passage has', () => {
      const found = validateStoryMarkup(passages, getMacroRegistry()).map(
        (d) => [d.passage, d.line, d.column, d.code],
      );
      expect(found).toEqual([
        ['Start', 1, 17, 'unknown-passage'],
        ['Start', 4, 14, 'unknown-passage'],
      ]);
    });

    it('passagePieces reads them from a macro that names the widget', () => {
      const widget = {
        name: 'choice',
        block: false,
        subMacros: [],
        widget: {
          params: ['@label', '@target', '@cost'],
          holds: { '@target': 'passage' as const },
        },
      };
      const source = '{choice "Leave" "Hall"} {choice "Dyn" $x}';
      expect(
        passagePieces(source, [widget]).map((p) => [p.kind, p.offset]),
      ).toEqual([['passage', 16]]);
      expect(passagePieces(source, [])).toEqual([]);
    });

    it('other holds are read as a macro parameter reads them', () => {
      const macros = [
        {
          name: 'cond',
          block: false,
          subMacros: [],
          widget: {
            params: ['@when', '@text'],
            holds: {
              '@when': 'expression' as const,
              '@text': 'markup' as const,
            },
          },
        },
      ];
      const pieces = passagePieces('{cond "$a >" "{nomacro}"}', macros);
      expect(pieces.map((p) => p.kind)).toEqual(['code', 'text']);
    });
  });

  it('counts a {@children} in an attribute value, as the docs say (#467)', () => {
    const macros = getMacroRegistry();
    const block = (content: string) =>
      widgetDefinitions(
        [{ name: 'Widgets', tags: ['widget'], content }],
        macros,
      )[0]!.block;
    expect(block('{widget "A"}<p title="{@children}">x</p>{/widget}')).toBe(
      true,
    );
    expect(block('{widget "A"}<p title=\'{@children}\'>x</p>{/widget}')).toBe(
      true,
    );
    expect(block('{widget "A"}<p title={@children}>x</p>{/widget}')).toBe(true);
    expect(block('{widget "B"}{button "{@children}"}x{/button}{/widget}')).toBe(
      true,
    );
    expect(block('{widget "C"}<p title="plain">x</p>{/widget}')).toBe(false);
    // The runtime reads the same markup the same way
    expect(
      astContainsChildren(parseMarkup('<p title="{@children}">x</p>')),
    ).toBe(true);
  });
});

describe('variable references (#464)', () => {
  const macros = getMacroRegistry();
  const refs = (source: string) =>
    variableReferences(source, macros).map((r) => ({
      text: source.slice(r.start, r.end),
      sigil: r.sigil,
      name: r.name,
      path: r.path,
    }));
  const declare = (variables: string, transients = '') => {
    const read = (content: string, sigil?: '$' | '%') =>
      new Map(
        parseDeclarations(content, sigil).declarations.map((d) => [
          d.name,
          d.schema,
        ]),
      );
    return {
      variables: read(variables),
      ...(transients ? { transients: read(transients, '%') } : {}),
    };
  };
  const check = (content: string, declared = declare('$a = 1')) =>
    validateVariableReferences([{ name: 'P', content }], declared, macros);

  it('finds references with their sigil, path and span', () => {
    expect(refs('x {$a.b.c} {print $d + %e.f} {set $g = 1}')).toEqual([
      { text: '$a.b.c', sigil: '$', name: 'a', path: ['b', 'c'] },
      { text: '$d', sigil: '$', name: 'd', path: [] },
      { text: '%e.f', sigil: '%', name: 'e', path: ['f'] },
      { text: '$g', sigil: '$', name: 'g', path: [] },
    ]);
  });

  it('finds references in labels, attributes, selectors and bound names', () => {
    expect(
      refs(
        '{button "Go {$a}"}x{/button} <p title="{$b}" onclick="{$c}">x</p> ' +
          '{.{$d} span}x{/span} {textbox "$e"} [[Link {$f}->Hall]]',
      ).map((r) => r.text),
    ).toEqual(['$a', '$b', '$c', '$d', '$e', '$f']);
  });

  it('finds references in {do} bodies and conditions, not in strings', () => {
    expect(
      refs('{do}$a = "$b" + $c; // $d\n{/do}{if $e > 1}x{/if}').map(
        (r) => r.text,
      ),
    ).toEqual(['$a', '$c', '$e']);
  });

  it('never takes _ and @ locals for variables', () => {
    expect(refs('{set _t = 1}{$x} {_t} {@l} {for @i of $list}{/for}')).toEqual([
      { text: '$x', sigil: '$', name: 'x', path: [] },
      { text: '$list', sigil: '$', name: 'list', path: [] },
    ]);
    expect(check('{_t}{@l}{set _u = 1}')).toEqual([]);
  });

  it('reports undeclared variables and transients with their spans', () => {
    const content = 'Hi {$a} {$missing.x} {%t}';
    const declared = declare('$a = 1', '%u = 1');
    const found = check(content, declared);
    expect(
      found.map((d) => [d.code, d.name, content.slice(d.start, d.end)]),
    ).toEqual([
      ['undeclared-variable', 'missing', '$missing.x'],
      ['undeclared-transient', 't', '%t'],
    ]);
    expect(found[0]).toMatchObject({
      passage: 'P',
      path: ['x'],
      message: 'Undeclared variable: $missing.x',
    });
    // Transients are not checked unless given
    expect(check(content).map((d) => d.name)).toEqual(['missing']);
  });

  it('checks {set} targets, as the story start does, but not {unset} ones', () => {
    expect(check('{set $no = 1}{unset $no2}').map((d) => d.name)).toEqual([
      'no',
    ]);
  });

  it('checks fields against the declared schema', () => {
    const declared = declare(
      '$n = 1\n$s = "x"\n$arr = []\n$o = { a: { b: 1 }, "q-k": 2 }\n$nil = null\n$calc = Math.PI',
    );
    const ok = [
      '{$n.toFixed}',
      '{$s.length}',
      '{$arr.length}',
      '{$arr.anything.deeper}',
      '{$o.a.b}',
      '{$o.unknown}',
      '{$nil.any}',
      '{$calc.whatever}',
      '{$o?.a}',
      '{$o["q-k"]}',
    ];
    for (const content of ok)
      expect(check(content, declared), content).toEqual([]);
    const bad = check('{$n.nope} {$o.a.b.c}', declared);
    expect(bad.map((d) => [d.code, d.message])).toEqual([
      ['primitive-field', 'Cannot access field "nope" on $n (type: number)'],
      ['primitive-field', 'Cannot access field "c" on $o.a.b (type: number)'],
    ]);
  });

  it('reads destructuring and shorthand', () => {
    expect(
      refs('{do}const { x } = $o; const p = { $a };{/do}').map((r) => r.text),
    ).toEqual(['$o', '$a']);
  });

  it('reports a reserved name', () => {
    expect(check('{$__proto__}')[0]).toMatchObject({ code: 'reserved-name' });
  });

  it('skips script and stylesheet passages and declarations', () => {
    expect(
      validateVariableReferences(
        [
          { name: 'S', tags: ['script'], content: '$nope' },
          { name: 'StoryVariables', content: '$nope = 1' },
        ],
        declare('$a = 1'),
        macros,
      ),
    ).toEqual([]);
  });

  it('reads half-typed markup, skipping malformed tags', () => {
    const content = '{$a} {if $b >} {$c} {broken';
    expect(check(content).map((d) => d.name)).toEqual(['b', 'c']);
  });

  it('gives offsets in UTF-16 units across CRLF and multibyte text', () => {
    const content = '\r\n😀 é {$ünd}\r\n{$ok}\r\n{button "😀 {$no}"}x{/button}';
    const found = check(content, declare('$ok = 1'));
    expect(found.map((d) => content.slice(d.start, d.end))).toEqual(['$no']);
    expect(variableReferences('😀 {$a}', macros)[0]).toMatchObject({
      start: 4,
      end: 6,
    });
  });

  it('places a reference in a string with escapes', () => {
    const content = '{button "say \\"hi\\" {$gone}"}x{/button}';
    const found = check(content);
    expect(found.map((d) => content.slice(d.start, d.end))).toEqual(['$gone']);
  });

  it('is what the story start reports, with the same messages', () => {
    const content = '{$a.nope} {$undeclared} {textbox "$undeclared2"}';
    const messages = check(content, declare('$a = 1')).map((d) => d.message);
    const passages = new Map([
      ['P', { pid: 1, name: 'P', tags: [], metadata: {}, content }],
    ]);
    expect(
      validatePassages(passages, parseStoryVariables('$a = 1')).map((e) =>
        e.replace('Passage "P": ', ''),
      ),
    ).toEqual(messages);
  });
});

describe('all variable references (#468)', () => {
  const macros = getMacroRegistry();
  const texts = (source: string, all?: boolean) =>
    variableReferences(source, macros, { all }).map((r) =>
      source.slice(r.start, r.end),
    );

  it('has the receivers of {unset} and {computed} with all', () => {
    const source =
      '{unset $a}{unset $b.c}{unset _t}{unset %tr}{computed $d = $e + 1}{computed _u = $f}';
    expect(texts(source)).toEqual(['$e', '$f']);
    expect(texts(source, true)).toEqual([
      '$a',
      '$b.c',
      '%tr',
      '$d',
      '$e',
      '$f',
    ]);
  });

  it('has the references in the selectors of links, displays and expressions', () => {
    const source =
      '[[.c{$a} Go->T]] {.k{$b} $v} {.q{$d} $e + 1} {.{$cls} button "x"}y{/button}';
    expect(texts(source)).toEqual(['$v', '$e', '$cls']);
    expect(texts(source, true)).toEqual(['$a', '$b', '$v', '$d', '$e', '$cls']);
  });

  it('is the story start list, in order, as a part of the whole', () => {
    const source =
      '{unset $x}{$a} [[.c{$s} Go->T]] {set $b = 1} {computed $z = $a}';
    const checked = variableReferences(source, macros);
    const all = variableReferences(source, macros, { all: true });
    expect(all.length).toBeGreaterThan(checked.length);
    let from = 0;
    for (const ref of checked) {
      from = all.findIndex(
        (other, i) => i >= from && other.start === ref.start,
      );
      expect(from).toBeGreaterThanOrEqual(0);
    }
    expect(all.map((r) => r.start)).toEqual(
      [...all.map((r) => r.start)].sort((a, b) => a - b),
    );
  });

  it('is not what validateVariableReferences checks', () => {
    const declared = { variables: new Map([['a', undefined]]) };
    expect(
      validateVariableReferences(
        [{ name: 'P', content: '{unset $gone} [[.c{$gone2} Go->T]]' }],
        declared,
        macros,
      ),
    ).toEqual([]);
  });

  it('reads no receiver from arguments that do not parse', () => {
    expect(texts('{unset}{unset "$a"}', true)).toEqual([]);
  });
});

describe('discoverMacros (#468)', () => {
  const source = `
// Story.defineMacro({ name: "commented" })
const s = 'Story.defineMacro({ name: "in-a-string" })';
Story.defineMacro({
  name: "alert",
  block: true,
  interpolate: true,
  description: \`A box\`,
  subMacros: ["a", 'b', x, "c"],
  parameters: [
    { name: "label", type: "string", holds: "markup", required: true },
    { name: 'opts', type: 'options', parameters: [{ name: 'size', type: 'number' }] },
    { name: "code", type: "expression" }
  ],
  render(props, ctx) { return ctx.h("div", { class: "x" }, "}"); },
});
const counter = { name: 'counter', storeVar: true, parameters: [{ name: 'v', type: 'variable' }], render: (p) => null };
defineMacro(counter);
Story.defineMacro({ name: dynamic, block: true });
Story.defineMacro({ name: "bad", parameters: [{ name: "x", type: "nope" }] });
Story.defineMacro({ name: "dyn", parameters: [{ name: n, type: "text" }], block: false, subMacros: ["z"] });
function f() { Story.defineMacro({ name: "nested", subMacros: ["inner"] }) }
Story.defineMacro({ name: "half", block: tr
`;

  it('reads the literal parts of each call, in order', () => {
    const macros = discoverMacros(source);
    expect(macros.map((m) => m.name)).toEqual([
      'alert',
      'counter',
      'bad',
      'dyn',
      'nested',
    ]);
    expect(macros[0]).toMatchObject({
      name: 'alert',
      block: true,
      interpolate: true,
      description: 'A box',
      subMacros: ['a', 'b', 'c'],
      parameters: [
        { name: 'label', type: 'string', holds: 'markup', required: true },
        {
          name: 'opts',
          type: 'options',
          parameters: [{ name: 'size', type: 'number' }],
        },
        { name: 'code', type: 'expression' },
      ],
    });
    expect(macros[1]).toMatchObject({
      name: 'counter',
      block: false,
      storeVar: true,
      parameters: [{ name: 'v', type: 'variable' }],
    });
  });

  it('says where the name is written', () => {
    for (const macro of discoverMacros(source)) {
      expect(source.slice(macro.nameStart, macro.nameEnd)).toBe(macro.name);
    }
  });

  it('skips what is not static', () => {
    const [, , bad, dyn, nested] = discoverMacros(source);
    // A parameter defineMacro refuses, or that is not written out: none
    expect(bad!.parameters).toBeUndefined();
    expect(dyn!.parameters).toBeUndefined();
    expect(dyn).toMatchObject({ block: false, subMacros: ['z'] });
    // Sub-macros make a macro a block unless it says it is not
    expect(nested!.block).toBe(true);
  });

  it('gives macros that validateStoryMarkup takes', () => {
    const macros = discoverMacros(
      'Story.defineMacro({ name: "alert", block: true, render() {} })',
    );
    const passages = [{ name: 'P', content: '{alert}x{/alert}' }];
    expect(validateStoryMarkup(passages, macros)).toEqual([]);
    // Without it, the closer closes nothing
    expect(validateStoryMarkup(passages, []).map((d) => d.code)).toEqual([
      'stray-closer',
    ]);
  });

  it('reads nothing from text without a call, and never throws', () => {
    for (const text of [
      '',
      'defineMacro',
      'defineMacro(',
      'defineMacro({',
      'defineMacro({ name: ',
      'defineMacro({ name: "x", parameters: [ {',
      'Story.defineMacro(config)',
      'defineMacro({ ...base, name: "x" })',
      '`${defineMacro({ name: "t" })}`',
    ]) {
      expect(() => discoverMacros(text)).not.toThrow();
    }
    expect(discoverMacros('defineMacro({ name: "t" })')).toHaveLength(1);
    expect(discoverMacros('{ ...base, name: "x" }')).toEqual([]);
  });
});

describe('discoverMacros skips JavaScript the way it is written (#493)', () => {
  const only = (source: string) => {
    const macros = discoverMacros(source);
    expect(macros.map((m) => m.name)).toEqual(['foo']);
    return macros[0]!;
  };

  it.each([
    ['a brace in a regex', 'render() { return /}/.test("}"); }'],
    ['a parenthesis in a class', 'render() { return /[)]/.test(")"); }'],
    ['a bracket in a regex', 'render() { return /[\\]}]/.test("]"); }'],
    ['a regex after a return', 'render() { return /{/; }'],
    ['a regex in an arrow function', 'render: (x) => /[,}]/.test(x)'],
    ['a regex in a list', 'extra: [/]/, /}/g]'],
    ['a regex in a template expression', 'extra: `${/}/.source}`'],
    ['a regex with flags', 'render() { return /}/giu; }'],
  ])('is not confused by %s', (_, member) => {
    const macro = only(
      `Story.defineMacro({\n  name: "foo",\n  ${member},\n  block: true\n})`,
    );
    expect(macro.block).toBe(true);
  });

  it('still reads a division as one', () => {
    const macro = only(
      'Story.defineMacro({ name: "foo", render() { return (a / 2) + b / 3 + "}"; }, block: true })',
    );
    expect(macro.block).toBe(true);
  });

  it.each(['\n', '\r', '\r\n', ' ', ' '])(
    'ends a line comment at the line terminator %j',
    (end) => {
      const macro = only(
        `Story.defineMacro({name:"foo", // comment${end}block:true})`,
      );
      expect(macro.block).toBe(true);
    },
  );

  it('keeps going through a comment at the end of the text', () => {
    expect(
      discoverMacros('Story.defineMacro({name:"foo"}) // done'),
    ).toHaveLength(1);
  });
});

describe('discoverMacros resolves a config variable in its scope (#494)', () => {
  /** The (name, block) of each macro found. */
  const found = (source: string) =>
    discoverMacros(source).map((m) => [m.name, m.block]);

  it('reads the declaration the call names, with its own name range', () => {
    const source = `const config = {name: "outer"};
function registerInner() {
  const config = {name: "inner", block: true};
  Story.defineMacro(config);
}
registerInner();`;
    const macros = discoverMacros(source);
    expect(macros.map((m) => [m.name, m.block])).toEqual([['inner', true]]);
    expect(source.slice(macros[0]!.nameStart, macros[0]!.nameEnd)).toBe(
      'inner',
    );
    expect(source.indexOf('inner')).toBe(macros[0]!.nameStart);
  });

  it('reads each helper its own config', () => {
    expect(
      found(`
function a() { const config = {name: "a"}; Story.defineMacro(config); }
function b() { const config = {name: "b", block: true}; Story.defineMacro(config); }
const config = {name: "top"};
Story.defineMacro(config);`),
    ).toEqual([
      ['a', false],
      ['b', true],
      ['top', false],
    ]);
  });

  it('reads the declaration of an outer scope, also one that follows a function', () => {
    expect(
      found(`
const config = {name: "outer"};
function register() { Story.defineMacro(config); }
const later = {name: "later", block: true};
function late() { Story.defineMacro(later); }
function closure() {
  const own = {name: "own"};
  return () => Story.defineMacro(own);
}`),
    ).toEqual([
      ['outer', false],
      ['later', true],
      ['own', false],
    ]);
  });

  it('reads a var from the function it is declared in', () => {
    expect(
      found(`function f() {
  if (x) { var config = {name: "v"}; }
  Story.defineMacro(config);
}`),
    ).toEqual([['v', false]]);
  });

  it.each([
    [
      'declared after the call in the same scope',
      'Story.defineMacro(config);\nconst config = {name: "late"};',
    ],
    [
      'declared in a block it is not in',
      '{ const config = {name: "blk"}; }\nStory.defineMacro(config);',
    ],
    [
      'declared in another function',
      'function f() { const config = {name: "f"}; }\nStory.defineMacro(config);',
    ],
    [
      'a parameter of the same name',
      'const config = {name: "outer"};\nfunction f(config) { Story.defineMacro(config); }',
    ],
    [
      'an arrow parameter of the same name',
      'const config = {name: "outer"};\nconst f = (a, config) => Story.defineMacro(config);\nconst g = config => Story.defineMacro(config);',
    ],
    [
      'a destructured parameter of the same name',
      'const config = {name: "outer"};\nfunction f({ config }) { Story.defineMacro(config); }\nfunction g([a, { b: config }]) { Story.defineMacro(config); }',
    ],
    [
      'a local that is not an object literal',
      'const config = {name: "outer"};\nfunction f() { const config = make(); Story.defineMacro(config); }',
    ],
    [
      'a destructured local',
      'const config = {name: "outer"};\nfunction f() { const { config } = make(); Story.defineMacro(config); }',
    ],
    [
      'a catch parameter',
      'const config = {name: "outer"};\ntry { f() } catch (config) { Story.defineMacro(config); }',
    ],
    [
      'a declaration in a list',
      'const config = {name: "outer"};\nfunction f() { let a = 1, config = make(); Story.defineMacro(config); }',
    ],
    [
      'a function of the same name',
      'const config = {name: "outer"};\nfunction f() { function config() {} Story.defineMacro(config); }',
    ],
    [
      'a variable that is assigned again',
      'let config = {name: "a"};\nconfig = make();\nStory.defineMacro(config);',
    ],
    [
      'two declarations in one scope',
      'var config = {name: "a"};\nvar config = {name: "b"};\nStory.defineMacro(config);',
    ],
  ])('reads no config for %s', (_, source) => {
    expect(found(source)).toEqual([]);
  });

  it('is not confused by the name as a property or a key', () => {
    expect(
      found(`
const config = {name: "real", block: true};
const other = { config: 1, x: a.config, y: b?.config, ...rest };
if (config) { run(config); }
Story.defineMacro(config);`),
    ).toEqual([['real', true]]);
  });
});

describe('discoverMacros keeps its scope model honest (#531 #532 #533 #534 #537 #538)', () => {
  /** The (name, block) of each macro found. */
  const found = (source: string) =>
    discoverMacros(source).map((m) => [m.name, m.block]);

  describe('declarations in a list (#531)', () => {
    it('reads a config declared after the first item', () => {
      const macros = discoverMacros(`const a = 1, config = {
  name: 'Card', block: true,
  parameters: [{name: 'target', type: 'passage'}],
  render: () => null,
};
Story.defineMacro(config);`);
      expect(macros).toMatchObject([
        {
          name: 'Card',
          block: true,
          parameters: [{ name: 'target', type: 'passage' }],
        },
      ]);
    });

    it.each(['let', 'var'])('reads a config in a %s list', (keyword) => {
      expect(
        found(`${keyword} a, b = 2, config = {name: 'C'}, d;
Story.defineMacro(config);`),
      ).toEqual([['C', false]]);
    });

    it('goes past initializers with commas of their own', () => {
      expect(
        found(`const a = f(1, 2), b = [3, 4], c = {x: 1, y: 2}, d = (e, g) => { h(), i() },
  config = {name: 'Deep', block: true};
Story.defineMacro(config);`),
      ).toEqual([['Deep', true]]);
    });

    it('reads the first item of a list that has others after it', () => {
      expect(
        found(`const config = {name: 'First'}, a = 1;
Story.defineMacro(config);`),
      ).toEqual([['First', false]]);
    });

    it('keeps the scope of the list', () => {
      expect(
        found(`const config = {name: 'outer'};
function f() {
  let a = 1, config = {name: 'inner', block: true};
  Story.defineMacro(config);
}
if (x) { const a = 1, config = {name: 'blk'}; }
Story.defineMacro(config);`),
      ).toEqual([
        ['inner', true],
        ['outer', false],
      ]);
    });

    it.each([
      [
        'a list item that is not an object literal',
        "const config = {name: 'outer'};\nfunction f() { const a = 1, config = make(); Story.defineMacro(config); }",
      ],
      [
        'a list item without a value',
        "const config = {name: 'outer'};\nfunction f() { let a, config; Story.defineMacro(config); }",
      ],
      [
        'a list item that is a pattern',
        "const config = {name: 'outer'};\nfunction f() { const a = 1, { config } = make(); Story.defineMacro(config); }",
      ],
    ])('reads no config for %s', (_, source) => {
      expect(found(source)).toEqual([]);
    });

    it('does not take a comma in a call or an update for a list', () => {
      expect(
        found(`const config = {name: 'real'};
const a = 1;
run(a, config = make());
Story.defineMacro(config);`),
      ).toEqual([]);
      expect(
        found(`const a = 1;
const config = {name: 'real'};
for (let i = 0; i < 2; i++, x = 1) {}
Story.defineMacro(config);`),
      ).toEqual([['real', false]]);
    });
  });

  describe('for-loop headers (#532)', () => {
    it.each([
      ['let', 'for (let config of []) {}'],
      ['const', 'for (const config of []) {}'],
      ['const in', 'for (const config in {}) {}'],
      ['let with a pattern', 'for (const [config] of []) {}'],
      ['an object pattern', 'for (const { config } of []) {}'],
      [
        'let in a classic loop',
        'for (let config = 0; config < 2; config++) {}',
      ],
      ['let in a list', 'for (let i = 0, config = 1; i < 2; i++) {}'],
      [
        'an await loop',
        'async function f() { for await (const config of []) {} }',
      ],
      ['an unbraced body', 'for (const config of []) run(config);'],
      ['an unbraced body on a line', 'for (const config of [])\n  run(config)'],
      [
        'a nested unbraced body',
        'for (const config of []) for (;;) if (a) run(); else run2();',
      ],
    ])('ends the binding of %s with the loop', (_, loop) => {
      expect(
        found(`const config = {name: 'Card', block: true};
${loop}
Story.defineMacro(config);`),
      ).toEqual([['Card', true]]);
    });

    it('still shadows the config in the loop', () => {
      expect(
        found(`const config = {name: 'outer'};
for (const config of []) { Story.defineMacro(config); }
for (const config of []) Story.defineMacro(config);`),
      ).toEqual([]);
    });

    it('reads a var of a loop header in the function, as a var is', () => {
      expect(
        found(`function f() {
  for (var config = {name: 'V'}; ;) { break; }
  Story.defineMacro(config);
}`),
      ).toEqual([['V', false]]);
      expect(
        found(`const config = {name: 'outer'};
for (var config of []) {}
Story.defineMacro(config);`),
      ).toEqual([]);
    });

    it('is not confused by a for loop body that is a function or a block', () => {
      expect(
        found(`const config = {name: 'Card'};
for (const x of []) { const config = 1; }
for (const x of []) Story.defineMacro(config);
for (const y of []) { Story.defineMacro(config); }
Story.defineMacro(config);`),
      ).toEqual([
        ['Card', false],
        ['Card', false],
        ['Card', false],
      ]);
    });
  });

  describe('assignments (#533)', () => {
    it.each([
      [
        'a destructuring assignment',
        "let config = {name: 'old'};\n({config} = {config: {name: 'new'}});\nStory.defineMacro(config);",
      ],
      [
        'a renamed destructuring assignment',
        "let config = {name: 'old'};\n({ a: { b: config } } = other);\nStory.defineMacro(config);",
      ],
      [
        'an array destructuring assignment',
        "let config = {name: 'old'};\n[config] = [{name: 'new'}];\nStory.defineMacro(config);",
      ],
      [
        'a destructuring assignment with a default',
        "let config = {name: 'old'};\n({config = 1} = other);\nStory.defineMacro(config);",
      ],
      [
        'a rest in a destructuring assignment',
        "let config = {name: 'old'};\n[a, ...config] = other;\nStory.defineMacro(config);",
      ],
      [
        'a logical assignment',
        "let config = {name: 'old'};\nconfig &&= {name: 'new'};\nStory.defineMacro(config);",
      ],
      [
        'a nullish assignment',
        "let config = {name: 'old'};\nconfig ??= {name: 'new'};\nStory.defineMacro(config);",
      ],
      [
        'an or assignment',
        "let config = {name: 'old'};\nconfig ||= {name: 'new'};\nStory.defineMacro(config);",
      ],
      [
        'a compound assignment',
        "let config = {name: 'old'};\nconfig += 1;\nStory.defineMacro(config);",
      ],
      [
        'an increment',
        "let config = {name: 'old'};\nconfig++;\nStory.defineMacro(config);",
      ],
      [
        'a prefix decrement',
        "let config = {name: 'old'};\n--config;\nStory.defineMacro(config);",
      ],
      [
        'a for-of target',
        "let config = {name: 'old'};\nfor (config of list) {}\nStory.defineMacro(config);",
      ],
      [
        'a destructuring for-of target',
        "let config = {name: 'old'};\nfor ({ config } of list) {}\nStory.defineMacro(config);",
      ],
      [
        'an assignment in a block',
        "let config = {name: 'old'};\nif (x) { config = other; }\nStory.defineMacro(config);",
      ],
      [
        'an assignment in a function',
        "let config = {name: 'old'};\nfunction reset() { config = other; }\nreset();\nStory.defineMacro(config);",
      ],
      [
        'an assignment in an expression',
        "let config = {name: 'old'};\nconst x = (config = other);\nStory.defineMacro(config);",
      ],
    ])('reads no config for %s', (_, source) => {
      expect(found(source)).toEqual([]);
    });

    it('reads the config before it is assigned', () => {
      expect(
        found(`let config = {name: 'old'};
Story.defineMacro(config);
({config} = {config: {name: 'new'}});`),
      ).toEqual([['old', false]]);
    });

    it('reads a config of another scope than the assignment', () => {
      expect(
        found(`const config = {name: 'outer'};
function f() { let config = 1; ({config} = x); config &&= 2; }
Story.defineMacro(config);`),
      ).toEqual([['outer', false]]);
    });

    it('keeps reading a config that only appears as an element or an index', () => {
      expect(
        found(`const config = {name: 'real'};
const a = [config] == b, c = { config }, d = config >= 1, e = config <= 2, f = config != 3, g = config === 4;
const h = x[config], i = [config, 2], k = config ? 1 : 2;
Story.defineMacro(config);`),
      ).toEqual([['real', false]]);
    });

    it('takes a class field of the name for no assignment', () => {
      expect(
        found(`const config = {name: 'real'};
class A { config = 1; static config = 2; }
Story.defineMacro(config);`),
      ).toEqual([['real', false]]);
    });
  });

  describe('members that overwrite each other (#534)', () => {
    const read = (members: string) =>
      discoverMacros(`Story.defineMacro({ ${members} });`).map((m) => [
        m.name,
        m.block,
      ]);

    it('reads the override of a spread of an object literal', () => {
      expect(read("name: 'Old', ...{name: 'New'}, render: () => null")).toEqual(
        [['New', false]],
      );
      expect(read("...{name: 'Spread'}, name: 'Own'")).toEqual([
        ['Own', false],
      ]);
      expect(read("block: true, ...{block: false}, name: 'x'")).toEqual([
        ['x', false],
      ]);
    });

    it('drops what an unknown spread can overwrite', () => {
      expect(read("name: 'Old', ...base")).toEqual([]);
      expect(read("name: 'Old', ...f({name: 'New'})")).toEqual([]);
      expect(read("...base, name: 'Own', block: true")).toEqual([
        ['Own', true],
      ]);
      // A spread does not undo what comes after it
      expect(read("block: true, ...base, name: 'x'")).toEqual([['x', false]]);
    });

    it('drops a property that a later accessor overwrites', () => {
      expect(read("name: 'Old', get name() { return 'New'; }")).toEqual([]);
      expect(read("name: 'Old', set name(v) {}")).toEqual([]);
      expect(
        read("name: 'x', block: false, get block() { return true; }"),
      ).toEqual([['x', false]]);
      expect(
        read("name: 'x', block: true, get block() { return false; }"),
      ).toEqual([['x', false]]);
    });

    it('drops a property that a later method or shorthand replaces', () => {
      expect(read("name: 'Old', name() {}")).toEqual([]);
      expect(read("name: 'Old', async name() {}")).toEqual([]);
      expect(read("name: 'Old', *name() {}")).toEqual([]);
      expect(read("name: 'Old', async *name() {}")).toEqual([]);
      expect(read("name: 'Old', name")).toEqual([]);
      expect(read("name: 'Old', 'name': other")).toEqual([]);
      expect(read("name: 'x', block: true, block")).toEqual([['x', false]]);
    });

    it('drops what a computed key can overwrite', () => {
      expect(read("name: 'Old', [key]: 'New'")).toEqual([]);
      expect(read("name: 'Old', ['name']: 'New'")).toEqual([]);
      expect(read("name: 'Old', get [key]() { return 1; }")).toEqual([]);
      expect(read("[key]: 1, name: 'Own'")).toEqual([['Own', false]]);
    });

    it('reads a later literal that sets a property again', () => {
      expect(read("name: 'Old', name: 'New'")).toEqual([['New', false]]);
      expect(read("name: 'x', get other() { return 1; }, block: true")).toEqual(
        [['x', true]],
      );
      expect(read("name: 'x', get(a) {}, set: 1, async: 2")).toEqual([
        ['x', false],
      ]);
    });

    it('drops a parameter option that is overwritten', () => {
      const [macro] = discoverMacros(`Story.defineMacro({
  name: 'x',
  parameters: [{ name: 'a', type: 'string', ...override }, { name: 'b', type: 'number' }],
});`);
      expect(macro!.name).toBe('x');
      expect(macro!.parameters).toBeUndefined();
      const [kept] = discoverMacros(`Story.defineMacro({
  name: 'x',
  parameters: [{ name: 'a', type: 'string', ...{type: 'number'} }],
});`);
      expect(kept!.parameters).toMatchObject([{ name: 'a', type: 'number' }]);
    });
  });

  describe('class static blocks (#537)', () => {
    it('gives a var of a static block its own scope', () => {
      expect(
        found(`const config = {name: 'Card', render: () => null};
class C {
  static {
    var config = {name: 'Unused', render: () => null};
  }
}
Story.defineMacro(config);`),
      ).toEqual([['Card', false]]);
    });

    it('reads a call in the static block with the var of it', () => {
      expect(
        found(`const config = {name: 'outer'};
class C {
  static {
    var config = {name: 'inner', block: true};
    Story.defineMacro(config);
  }
}
Story.defineMacro(config);`),
      ).toEqual([
        ['inner', true],
        ['outer', false],
      ]);
    });

    it('reads the var of a static block in a class expression and with other members', () => {
      expect(
        found(`const config = {name: 'outer'};
const K = class extends B {
  static x = 1;
  static() {}
  static { if (a) { var config = {name: 'in'}; } }
};
Story.defineMacro(config);`),
      ).toEqual([['outer', false]]);
    });

    it('still reads a var of an ordinary block in the function', () => {
      expect(
        found(`const config = {name: 'outer'};
if (x) { var config = {name: 'in'}; }
Story.defineMacro(config);`),
      ).toEqual([]);
    });
  });

  describe('writes to the properties of a config (#538)', () => {
    it('reads no config whose name or block is set', () => {
      const macros =
        discoverMacros(`const config = {name: 'Old', block: false, render: () => null};
config.name = 'New';
config.block = true;
Story.defineMacro(config);`);
      expect(macros).toEqual([]);
    });

    it.each([
      ['a property', 'config.name = "x";'],
      ['a block', 'config.block = true;'],
      ['a computed property', 'config[key] = true;'],
      ['a string key', 'config["block"] = true;'],
      ['a compound assignment', 'config.name += "x";'],
      ['a logical assignment', 'config.block ||= true;'],
      ['an increment', 'config.block++;'],
      ['a deletion', 'delete config.block;'],
      ['a nested write', 'config.parameters[0].type = "number";'],
      [
        'a nested push',
        'config.parameters.push({ name: "a", type: "string" });',
      ],
      ['a splice', 'config.subMacros.splice(0, 1);'],
      ['an assign', 'Object.assign(config, { name: "x" });'],
      [
        'a defineProperty',
        'Object.defineProperty(config, "block", { value: true });',
      ],
      ['a reflect set', 'Reflect.set(config, "name", "x");'],
      ['an optional chain push', 'config?.parameters.push(p);'],
      [
        'a write in a function',
        'function tweak() { config.block = true; }\ntweak();',
      ],
      ['a write in a block', 'if (x) { config.name = "x"; }'],
    ])('reads no config for %s', (_, write) => {
      expect(
        found(`const config = {name: 'Old', block: false, parameters: [], subMacros: []};
${write}
Story.defineMacro(config);`),
      ).toEqual([]);
    });

    it('reads a config whose other properties are set, or that is only read', () => {
      expect(
        found(`const config = {name: 'Old', block: true};
config.render = () => null;
config.extra = 1;
config.render.displayName = 'x';
console.log(config.name, config.block, config.name.length);
const copy = { ...config };
const n = config.name + 'x', o = config.name === 'Old', p = config.block == true;
if (config.name) run(config.block);
const s = Object.assign({}, config);
Object.keys(config).push(1);
config.name.toUpperCase();
config.parameters.map((p) => p);
Story.defineMacro(config);`),
      ).toEqual([['Old', true]]);
    });

    it('reads the config before it is written', () => {
      expect(
        found(`const config = {name: 'Old'};
Story.defineMacro(config);
config.name = 'New';
Story.defineMacro(config);`),
      ).toEqual([['Old', false]]);
    });

    it('does not take the write to another object for the config', () => {
      expect(
        found(`const config = {name: 'real'};
function f(config) { config.name = 'x'; }
const other = { config };
other.config.name = 'x';
x.config = 1;
Story.defineMacro(config);`),
      ).toEqual([['real', false]]);
    });
  });
});

describe('validateStoryMarkup tolerant (#469)', () => {
  const macros = getMacroRegistry();
  const content = [
    '{if $a}', // 1: unclosed block
    'hi',
    '{nosuch}', // 3: unknown macro
    '[[Gone]]', // 4: unknown passage
    '{print $x + }', // 5: bad expression
  ].join('\n');
  const codes = (
    passages: { name: string; content: string }[],
    tolerant?: boolean,
  ) =>
    validateStoryMarkup(passages, macros, { tolerant }).map(
      (d) => `${d.line}:${d.code}`,
    );

  it('reports every problem of a passage', () => {
    expect(codes([{ name: 'P', content }], true)).toEqual(
      expect.arrayContaining([
        '1:unclosed-block',
        '3:unknown-macro',
        '4:unknown-passage',
        '5:code-syntax',
      ]),
    );
    expect(codes([{ name: 'P', content }], true)).toHaveLength(4);
  });

  it('changes nothing without the option', () => {
    expect(codes([{ name: 'P', content }])).toEqual(['1:unclosed-block']);
    expect(codes([{ name: 'P', content }], false)).toEqual([
      '1:unclosed-block',
    ]);
  });

  it('goes past a malformed tag, with the same codes and spans', () => {
    const text = 'a {$x\n{nosuch}\n<div>';
    const strict = validateStoryMarkup([{ name: 'P', content: text }], macros);
    expect(strict.map((d) => d.code)).toEqual(['unclosed-expression']);
    const all = validateStoryMarkup([{ name: 'P', content: text }], macros, {
      tolerant: true,
    });
    expect(all[0]).toEqual(strict[0]);
    expect(all.map((d) => d.code).sort()).toEqual([
      'unclosed-block',
      'unclosed-expression',
      'unknown-macro',
    ]);
  });

  it('gives the same diagnostics for well-formed markup', () => {
    const passages = [
      { name: 'P', content: '{nosuch} [[Q]] {print 1 +}' },
      { name: 'Q', content: '{if $a}x{/if}' },
    ];
    expect(validateStoryMarkup(passages, macros, { tolerant: true })).toEqual(
      validateStoryMarkup(passages, macros),
    );
  });

  it('reads the widgets of a passage with a malformed tag', () => {
    const passages = [
      {
        name: 'W',
        tags: ['widget'],
        content: '{widget "Box"}x{/widget} {oops',
      },
      { name: 'P', content: '{Box}' },
    ];
    expect(codes(passages, true)).toEqual(['1:unclosed-macro']);
  });
});

describe('discoverMacros after an optional ?.of member (#521)', () => {
  it('keeps reading code after a division by ?.of', () => {
    const source = `const p = 2;
const num = ({of: 10})?.of/p;
Story.defineMacro({name: 'Card', render: () => null});
`;
    expect(discoverMacros(source).map((m) => m.name)).toEqual(['Card']);
  });
});
