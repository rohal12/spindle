import { afterEach, expect, it } from 'vitest';
import { getMacroRegistry } from '../../src/registry';
import {
  clearWidgets,
  registerWidget,
} from '../../src/widgets/widget-registry';
import {
  pairMarkup,
  passagePieces,
  tokenizeMarkupTolerant,
  widgetDefinitions,
  type ToolingMacro,
} from '../../src/tooling';

const builtins = getMacroRegistry();
const [widget] = widgetDefinitions(
  [
    {
      name: 'Widgets',
      tags: ['widget'],
      content: '{widget "do"}{@children}{/widget}',
    },
  ],
  builtins,
);
const macros: ToolingMacro[] = [
  { name: 'do', block: true, subMacros: [], widget: widget! },
  ...builtins,
];
afterEach(clearWidgets);

it('pairs live markup inside a do widget with original closer spans (#838)', () => {
  const source = '😀{do}<span>{print "Hello"}</span>{/do}';
  const { tokens } = tokenizeMarkupTolerant(source, { macros });
  const paired = pairMarkup(tokens, { macros, source });
  expect(paired.errors).toEqual([]);
  expect(paired.nodes[1]).toMatchObject({
    start: 2,
    end: source.length,
    body: {
      close: { name: 'do', start: source.indexOf('{/do}') },
      children: [
        {
          token: { type: 'html', tag: 'span' },
          body: { children: [{ token: { name: 'print' } }] },
        },
      ],
    },
  });
});

it('pairs nested labels and attributes without changing their source offsets (#838)', () => {
  const source = `<span title='{do}{print "attribute"}{/do}'>Text</span>{button '{do}{print "label"}{/do}'}Body{/button}`;
  const pieces = passagePieces(source, macros).filter(
    (piece) => piece.kind === 'text',
  );
  for (const text of ['attribute', 'label']) {
    const piece = pieces.find((piece) => piece.text.includes(`"${text}"`));
    expect(piece).toBeDefined();
    const paired = pairMarkup(piece!.tokens, { macros, source });
    expect(paired.errors).toEqual([]);
    expect(paired.nodes[0]?.body?.close?.start).toBe(
      source.indexOf('{/do}', source.indexOf(`"${text}"`)),
    );
  }
});

it('preserves builtin raw bodies and plain text in successive metadata projects (#838)', () => {
  const source = '{do}{print "Hello"}{/do}';
  for (const definitions of [macros, builtins, macros, []]) {
    const { tokens } = tokenizeMarkupTolerant(source, { macros: definitions });
    const paired = pairMarkup(tokens, { macros: definitions });
    expect(paired.errors).toEqual([]);
    expect(paired.nodes[0]?.body?.children[0]?.token.type).toBe(
      definitions === macros ? 'macro' : 'text',
    );
  }
  expect(
    pairMarkup(tokenizeMarkupTolerant('plain text').tokens, { macros }).errors,
  ).toEqual([]);
});

it('uses custom branch parents and contextual standalone widgets (#838)', () => {
  const definitions: ToolingMacro[] = [
    ...builtins,
    { name: 'choose', block: true, subMacros: ['otherwise'] },
    { name: 'otherwise', block: false, subMacros: [], widget: { params: [] } },
  ];
  const source =
    '{otherwise}{choose}First{otherwise}Second{/choose}{otherwise}';
  function* metadata() {
    yield* definitions;
  }
  const paired = pairMarkup(
    tokenizeMarkupTolerant(source, { macros: definitions }).tokens,
    { macros: metadata() },
  );
  expect(paired.errors).toEqual([]);
  expect(paired.nodes).toHaveLength(3);
  expect(paired.nodes[1]?.body?.branches).toMatchObject([
    { tag: { name: 'otherwise' }, children: [{ token: { value: 'Second' } }] },
  ]);
});

it('keeps explicit block overrides and isolates metadata from runtime registrations (#838)', () => {
  registerWidget('do', [], [], false);
  registerWidget('unfinished', [], [], true);
  const source = '{do}{print "Hello"}{/do}{unfinished}Body{/unfinished}';
  const tokens = tokenizeMarkupTolerant(source, { macros }).tokens;
  expect(
    pairMarkup(tokens, {
      macros,
      isBlock: (name) => name === 'do' || name === 'unfinished',
    }).errors,
  ).toEqual([]);
  expect(pairMarkup(tokens, { macros }).errors).toMatchObject([
    { code: 'stray-closer', data: { name: 'unfinished' } },
  ]);
  const raw = '{do}const n = 1;{/do}';
  expect(
    pairMarkup(tokenizeMarkupTolerant(raw, { macros: builtins }).tokens, {
      macros: builtins,
    }).errors,
  ).toEqual([]);
});
