// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { App } from '../../src/components/App';
import { parseMarkup } from '../../src/markup/parse';
import { clearWidgets } from '../../src/widgets/widget-registry';
import { registerWidgetDefinitions } from '../../src/widgets/register-widget-def';
import { useStoryStore } from '../../src/store';
import { installStoryAPI } from '../../src/story-api';
import type { Passage, StoryData } from '../../src/parser';

const WIDGETS = `
{widget "say" @who}<span class="say">{@children}</span>{/widget}
{widget "aside"}{@children}{/widget}
{widget "framed"}Start. {@children} End.{/widget}
{widget "pair"}
One.

Two.
{/widget}
{widget "word"}
{print "word"}
{/widget}
{widget "loop"}{if false}{loop}{loop}{/if}x{/widget}
`;

const PASSAGES = {
  Single: 'Included.',
  Double: 'One.\n\nTwo.',
  Bare: 'One.\n\nTwo.',
  Nested: 'A.\n\n{if $on}\nOne.\n\nTwo.\n{/if}',
  Heading: '## Heading {$name}',
  Checklist: '- First\n- Second',
  BareChecklist: '- First\n- Second',
  Table: '| Key |\n| --- |\n| Value |',
};

let container: HTMLElement;
let setNobr = false;
let acted = 0;
let located = false;

function mount(content: string, tags: string[] = []): HTMLElement {
  const passages: Passage[] = Object.entries({
    Start: content,
    ...PASSAGES,
  }).map(([name, text], i) => ({
    pid: i + 1,
    name,
    tags: name === 'Start' ? tags : name.startsWith('Bare') ? ['nobr'] : [],
    metadata: {},
    content: text,
  }));
  const data: StoryData = {
    name: 'Paragraphs',
    startNode: 1,
    ifid: 'paragraphs',
    format: 'spindle',
    formatVersion: '0.1.0',
    passages: new Map(passages.map((p) => [p.name, p])),
    passagesById: new Map(passages.map((p) => [p.pid, p])),
    userCSS: '',
    userScript: '',
  };
  const store = useStoryStore.getState();
  store.init(data);
  store.setVariable('on', true);
  store.setVariable('off', false);
  store.setVariable('name', 'Ann');
  window.Story.setNobr(setNobr);
  act(() => render(<App />, container));
  return container.querySelector('.passage')!;
}

/** The passage's HTML, with the whitespace around tags and in text folded. */
function html(content: string, tags?: string[]): string {
  return fold(mount(content, tags).innerHTML);
}

const fold = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/(<p>) | (<\/p>)/g, '$1$2')
    .replace(/(<\/p>) (?=<)/g, '$1')
    .replace(/ (?=<p>)/g, '')
    .trim();

beforeEach(() => {
  setNobr = false;
  installStoryAPI();
  clearWidgets();
  registerWidgetDefinitions(parseMarkup(WIDGETS), 'Widgets');
  registerWidgetDefinitions(parseMarkup(WIDGETS), 'Widgets');
  registerWidgetDefinitions(
    parseMarkup('{widget "relay"}{aside}{@children}{/aside}{/widget}'),
    'Relay',
  );
  window.Story.defineMacro({
    name: 'quote',
    block: true,
    render: ({ children = [] }, ctx) =>
      ctx.h('q', null, ctx.renderNodes(children)),
  });
  window.Story.defineMacro({
    name: 'plain',
    block: true,
    render: ({ children = [] }, ctx) => ctx.renderNodes(children),
  });
  window.Story.defineMacro({
    name: 'inlined',
    block: true,
    render: ({ children = [] }, ctx) =>
      ctx.h('i', null, ctx.renderNodes(children, { inline: true })),
  });
  window.Story.defineMacro({
    name: 'act',
    render: (_props, ctx) => {
      ctx.hooks.useState(() => {
        acted++;
      });
      return null;
    },
  });
  window.Story.defineMacro({
    name: 'show',
    merged: true,
    render: ({ rawArgs }, ctx) => (ctx.evaluate!(rawArgs) ? 'Shown.' : null),
  });
  window.Story.defineMacro({
    name: 'located',
    render: (_props, ctx) => {
      const ref = ctx.hooks.useRef<HTMLElement>(null);
      ctx.hooks.useLayoutEffect(() => {
        located = ref.current!.closest('.passage') !== null;
      }, []);
      return ctx.h('i', { ref }, 'here');
    },
  });
  acted = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
  clearWidgets();
  window.Story.setNobr(false);
});

describe('paragraphs around block macros (#982)', () => {
  it.each([
    ['{if}', 'Say {if $on}more{/if} now.', '<p>Say more now.</p>'],
    [
      '{elseif} and {else}',
      'A {if $off}x{elseif $on}b{/if} {if $off}x{else}c{/if} d.',
      '<p>A b c d.</p>',
    ],
    [
      '{switch}',
      'Say {switch 1}{case 1}one{default}two{/switch} now.',
      '<p>Say one now.</p>',
    ],
    ['{for}', 'Say{for @x of [1,2]} n{@x}{/for} now.', '<p>Say n1 n2 now.</p>'],
    [
      'nested macros',
      'Say {if $on}{for @x of [1]}{if $on}more{/if}{/for}{/if} now.',
      '<p>Say more now.</p>',
    ],
    [
      'a widget',
      'Say {framed}it{/framed} now.',
      '<p>Say Start. it End. now.</p>',
    ],
    [
      'speech',
      '{say "a"}"Hi, {if $on}you{/if},"{/say} Ann says.',
      '<p><span class="say">"Hi, you,"</span> Ann says.</p>',
    ],
    ['{include}', 'Say {include "Single"} now.', '<p>Say Included. now.</p>'],
    [
      'a custom macro',
      'Say {quote}more{/quote} now.',
      '<p>Say <q>more</q> now.</p>',
    ],
    [
      'a macro with a class',
      'Say {.hot if $on}more{/if} now.',
      '<p>Say <span class="hot">more</span> now.</p>',
    ],
    [
      'a macro after a variable alone',
      '{$name} {if $on}waves{/if}',
      '<p>Ann waves</p>',
    ],
    [
      'emphasis',
      'Say **{if $on}more{/if}** now.',
      '<p>Say <strong>more</strong> now.</p>',
    ],
    [
      'two macros on one line',
      'Before.\n\n{if $on}One.{/if} {if $on}Two.{/if}',
      '<p>Before.</p><p>One. Two.</p>',
    ],
  ])('keeps %s in its sentence', (_name, markup, expected) => {
    expect(html(markup)).toBe(expected);
  });

  it('keeps headings, list items and table cells free of paragraphs', () => {
    const el = mount(
      '# A {if $on}b{/if}\n\n- c {if $on}d{/if}\n\n| h |\n| - |\n| {if $on}e{/if} |',
    );
    expect(el.querySelector('p')).toBeNull();
    expect(el.querySelector('h1')!.innerHTML).toBe('A b');
    expect(el.querySelector('td')!.innerHTML).toBe('e');
  });

  const P = '<p>One.</p><p>Two.</p>';
  it.each([
    ['{if}', '{if $on}\nOne.\n\nTwo.\n{/if}', P],
    ['{else}', '{if $off}\nNo.\n{else}\nOne.\n\nTwo.\n{/if}', P],
    [
      '{switch}',
      '{switch 1}\n{case 1}\nOne.\n\nTwo.\n{default}\nNo.\n{/switch}',
      P,
    ],
    ['{for}', '{for @x of ["One", "Two"]}\n{@x}.\n{/for}', P],
    ['nested macros', '{if $on}\n{if $on}\nOne.\n\nTwo.\n{/if}\n{/if}', P],
    ['a one-line {if}', '{if $on}One.{/if}', '<p>One.</p>'],
    ['a lone variable in a body', '{if $on}{$name}{/if}', '<p>Ann</p>'],
    ['a false {if}', '{if $off}One.{/if}', ''],
    ['a widget', '{pair}', P],
    ['widget children', '{aside}\nOne.\n\nTwo.\n{/aside}', P],
    ['speech', '{say "a"}"Hi."{/say}', '<p><span class="say">"Hi."</span></p>'],
    ['{include}', '{include "Double"}', P],
    ['{include} of a nobr passage', '{include "Bare"}', '<p>One. Two.</p>'],
    ['a custom macro', '{plain}\nOne.\n\nTwo.\n{/plain}', P],
    ['a custom macro of one paragraph', '{plain}One.{/plain}', '<p>One.</p>'],
    [
      'macros on lines of their own',
      '{if $on}\nOne.\n{/if}\n{if $on}\nTwo.\n{/if}',
      P,
    ],
    ['{set}', '{set $a = 1}', ''],
    ['{do}', '{do}$a = 1;{/do}', ''],
    ['{computed}', '{computed $a = 1}\n{set $b = 1}', ''],
  ])(
    'puts the paragraphs of %s beside the others',
    (_name, markup, expected) => {
      expect(html(`Before.\n\n${markup}\n\nAfter.`)).toBe(
        `<p>Before.</p>${expected}<p>After.</p>`,
      );
    },
  );

  it('renders the passages of the issue', () => {
    expect(html('{set $on = true}\n\n{if $on}\nOne.\n\nTwo.\n{/if}')).toBe(P);
    expect(
      html(
        '{if $on}\nOne.\n\n{for @x of [1,2]}\nLine {@x}.\n\nMore {@x}.\n{/for}\n{/if}',
      ),
    ).toBe(
      '<p>One.</p><p>Line 1.</p><p>More 1.</p><p>Line 2.</p><p>More 2.</p>',
    );
  });

  it('splits a paragraph at a macro on lines of its own', () => {
    expect(
      html(
        '{set _a = 1}\nFirst.{if $on} Extra.{/if}\n{if $on}\nSecond.\n{/if}\n{set _b = 1}\nThird.\n{if $on}\n{say "a"}"Hi,"{/say} Ann says.\n{/if}',
      ),
    ).toBe(
      '<p>First. Extra.</p><p>Second.</p><p>Third.</p><p><span class="say">"Hi,"</span> Ann says.</p>',
    );
  });

  it('makes top-level paragraphs of a page of nested branches', () => {
    const el = mount(
      `{if $off}
  {do}$x = 1;{/do}
{else}
  {set _all = ["ann", "bob"]}
  {do}
    $y = 1;

    $z = 2;
  {/do}

  {if _all.length > 0}
    The gate is shut.{if $on} {print "Nobody"} {if $on}leaves{else}stays{/if}.{/if}
{if $on}
  You shut it.
{/if}
{for @id of _all}
  {switch @id}
  {case "ann"}
    {if $on}
      {say "ann"}"Open it,"{/say} Ann says. {say "ann"}"Now."{/say}
    {/if}
  {case "bob"}
    {say "bob"}"No."{/say}
  {/switch}
{/for}
  {/if}
{/if}`,
    );
    expect(
      Array.from(el.children, (child) => [
        child.localName,
        fold(child.textContent!),
      ]),
    ).toEqual([
      ['p', 'The gate is shut. Nobody leaves.'],
      ['p', 'You shut it.'],
      ['p', '"Open it," Ann says. "Now."'],
      ['p', '"No."'],
    ]);
    expect(el.querySelector('p p')).toBeNull();
  });

  it('splits a sentence at a macro with several paragraphs', () => {
    expect(html('Say {if $on}One.\n\nTwo.{/if} now.')).toBe(
      `<p>Say</p>${P}<p>now.</p>`,
    );
  });

  it.each([
    ['{if $on}\n- First\n- Second\n{/if}', ['ul']],
    ['{if $off}Hidden{else}\n## Heading\n{/if}', ['h2']],
    ['{for @n of [1, 2]}\n## Heading {@n}\n{/for}', ['h2', 'h2']],
  ])('splits prose around Markdown blocks in %s (#992)', (macro, tags) => {
    const el = mount(`Before. ${macro} After.`);
    expect(Array.from(el.children, (child) => child.localName)).toEqual([
      'p',
      ...tags,
      'p',
    ]);
    expect(el.firstElementChild?.textContent?.trim()).toBe('Before.');
    expect(el.lastElementChild?.textContent?.trim()).toBe('After.');
  });

  it('makes a paragraph of speech that is all a branch holds', () => {
    expect(html('{if $on}\n  {say "a"}"Hi."{/say}\n{/if}')).toBe(
      '<p><span class="say">"Hi."</span></p>',
    );
  });

  it('keeps content without text as it is', () => {
    expect(html('{$name}')).toBe('Ann');
    expect(html('<div>{$name}{word}</div>')).toBe('<div>Ann word </div>');
  });

  it('passes inline rendering on to nested macros', () => {
    expect(html('{inlined}a {if $on}b{/if}{/inlined}')).toBe('<i>a b</i>');
    const type = mount('{type 10ms}a {if $on}b{/if}{/type}');
    expect(type.querySelector('.macro-type p')).toBeNull();
  });

  it('keeps the paragraphs of a dialog opened in a sentence', () => {
    const el = mount('Open {if $on}{dialog "it"}Nested{/dialog}{/if} now.');
    act(() => el.querySelector('button')!.click());
    expect(fold(container.querySelector('.dialog-body')!.innerHTML)).toBe(
      `<p>A.</p>${P}`,
    );
  });

  it('lets a wrapped line leave a macro alone on the next', () => {
    expect(html('Say\n{include "Single"}\nnow.')).toBe(
      '<p>Say Included. now.</p>',
    );
    expect(html('Say\n{if $on}more{/if}\nnow.')).toBe('<p>Say more now.</p>');
    expect(html('Say.\n{include "Double"}\nEnd.')).toBe(
      `<p>Say.</p>${P}<p>End.</p>`,
    );
    expect(html('{set _to = "Double"}Say.\n{include _to}\nEnd.')).toBe(
      `<p>Say.</p>${P}<p>End.</p>`,
    );
  });

  it.each([
    ['Heading', 'h2', 'Heading Ann'],
    ['Checklist', 'ul', 'First Second'],
    ['BareChecklist', 'ul', 'First Second'],
    ['Table', 'table', 'Key Value'],
  ])(
    'preserves a named include of %s between prose lines (#987)',
    (name, tag, text) => {
      const el = mount(`Before.\n{include "${name}"}\nAfter.`);
      expect(Array.from(el.children, (child) => child.localName)).toEqual([
        'p',
        tag,
        'p',
      ]);
      expect(fold(el.children[1]!.textContent!)).toBe(text);
    },
  );

  it('keeps an explicit inline include inside a sentence (#987)', () => {
    expect(html('Before.\n{include "Checklist" inline}\nAfter.')).toBe(
      '<p>Before. - First - Second After.</p>',
    );
  });

  it('reflows a computed include when its target changes (#997)', async () => {
    const el = mount(
      '{set $target = "Heading"}\nBefore {include $target} after{act}.',
    );
    const content = () => fold(el.innerHTML);
    expect(content()).toBe('<p>Before</p><h2>Heading Ann</h2><p>after.</p>');
    expect(acted).toBe(1);
    await act(async () =>
      useStoryStore.getState().setVariable('target', 'Single'),
    );
    expect(content()).toBe('<p>Before Included. after.</p>');
    await act(async () =>
      useStoryStore.getState().setVariable('target', 'Checklist'),
    );
    expect(content()).toBe(
      '<p>Before</p><ul> <li>First</li> <li>Second</li> </ul><p>after.</p>',
    );
    expect(acted).toBe(1);
  });

  it('reflows a computed include inside nested Markdown emphasis (#1035)', async () => {
    const el = mount(
      '{set $target = "Single"}\n**Look *{include $target}* here.**',
    );
    const emphasized = el.querySelector('strong > em')!;
    expect(el.querySelector('p > strong > em')).toBe(emphasized);
    expect(emphasized.textContent).toBe('Included.');
    await act(async () =>
      useStoryStore.getState().setVariable('target', 'Checklist'),
    );
    expect(el.querySelector(':scope > strong > em')).toBe(emphasized);
    expect(
      Array.from(emphasized.querySelectorAll('li'), (li) => li.textContent),
    ).toEqual(['First', 'Second']);
    await act(async () =>
      useStoryStore.getState().setVariable('target', 'Single'),
    );
    expect(el.querySelector('p > strong > em')).toBe(emphasized);
    expect(el.querySelector('p')!.textContent!.trim()).toBe(
      'Look Included. here.',
    );
  });

  it('mounts large inline output without walking the preceding siblings (#1043)', async () => {
    const size = 300;
    window.Story.defineMacro({
      name: 'batch',
      merged: true,
      render: (_props, ctx) => {
        const keys = Array.from({ length: size }, (_, i) => i);
        if (ctx.evaluate!('$name') === 'Reorder') keys.unshift(size);
        return keys.map((key) => ctx.h('span', { key }, String(key)));
      },
    });
    const descriptor = Object.getOwnPropertyDescriptor(
      Node.prototype,
      'nextSibling',
    )!;
    let spanReads = 0;
    Object.defineProperty(Node.prototype, 'nextSibling', {
      ...descriptor,
      get(this: Node) {
        if (this instanceof HTMLSpanElement) spanReads++;
        return descriptor.get!.call(this);
      },
    });
    try {
      const passage = mount(
        'Items: {if $off}{include $target}{else}{batch}{/if}.',
      );
      const items = passage.querySelectorAll('p > span');
      expect(items).toHaveLength(size);
      expect(spanReads).toBeLessThan(size * 10);
      await act(async () =>
        useStoryStore.getState().setVariable('name', 'Reorder'),
      );
      const updated = passage.querySelectorAll('p > span');
      expect(updated).toHaveLength(size + 1);
      expect(updated[0]!.textContent).toBe(String(size));
      expect(updated[1]).toBe(items[0]);
    } finally {
      Object.defineProperty(Node.prototype, 'nextSibling', descriptor);
    }
  });

  it('keeps paragraph layout work linear when many inline fragments appear (#1049)', async () => {
    const size = 200;
    const passage = mount(
      'Rows:' + ' x {if $off}{include $target}{/if} '.repeat(size),
    );
    const paragraph = passage.querySelector('p')!;
    const descriptor = Object.getOwnPropertyDescriptor(
      Node.prototype,
      'parentNode',
    )!;
    let parentReads = 0;
    Object.defineProperty(Node.prototype, 'parentNode', {
      ...descriptor,
      get(this: Node) {
        if (this.nodeType === Node.TEXT_NODE && !this.nodeValue) parentReads++;
        return descriptor.get!.call(this);
      },
    });
    try {
      await act(async () => {
        useStoryStore.getState().setVariable('target', 'Single');
        useStoryStore.getState().setVariable('off', true);
      });
      expect(passage.querySelector('p')).toBe(paragraph);
      expect(paragraph.textContent?.match(/Included\./g)).toHaveLength(size);
      expect(parentReads).toBeLessThan(size * 60);
    } finally {
      Object.defineProperty(Node.prototype, 'parentNode', descriptor);
    }
  });

  it.each(['aside', 'relay', 'plain'])(
    'renders blocks passed through %s beside prose (#998, #999)',
    (macro) => {
      expect(html(`Before {${macro}}\n# Heading\n{/${macro}} after.`)).toBe(
        '<p>Before</p><h1>Heading</h1><p>after.</p>',
      );
      expect(html(`Before {${macro}}words{/${macro}} after.`)).toBe(
        '<p>Before words after.</p>',
      );
    },
  );

  it('honors inline rendering requested by a custom block macro (#999)', () => {
    expect(html('Before {inlined}\n# Heading\n{/inlined} after.')).toBe(
      '<p>Before <i> # Heading </i> after.</p>',
    );
  });

  it('reflows only when a custom macro renders its block body (#999)', async () => {
    window.Story.defineMacro({
      name: 'optionalbody',
      block: true,
      merged: true,
      render: ({ children = [] }, ctx) => {
        const body = ctx.renderNodes(children);
        return ctx.evaluate!('$on') ? body : null;
      },
    });
    const el = mount(
      'Before {optionalbody}\n# Heading\n{/optionalbody} after.',
    );
    expect(fold(el.innerHTML)).toBe(
      '<p>Before</p><h1>Heading</h1><p>after.</p>',
    );
    await act(async () => useStoryStore.getState().setVariable('on', false));
    expect(fold(el.innerHTML)).toBe('<p>Before after.</p>');
    await act(async () => useStoryStore.getState().setVariable('on', true));
    expect(fold(el.innerHTML)).toBe(
      '<p>Before</p><h1>Heading</h1><p>after.</p>',
    );
  });

  it.each([
    ['meter 1 2', 'macro-meter'],
    ['settings-controls', 'settings-controls'],
    ['save-manager', 'save-manager'],
  ])('puts {%s} outside generated paragraphs (#988)', (macro, className) => {
    const el = mount(`Before.\n{${macro}}\nAfter.`);
    expect(Array.from(el.children, (child) => child.localName)).toEqual([
      'p',
      'div',
      'p',
    ]);
    expect(el.children[1]!.classList.contains(className)).toBe(true);
  });

  it('ends for a widget that calls itself', () => {
    expect(html('Say {loop} now.')).toBe('<p>Say x now.</p>');
  });

  it('keeps macros mounted when a condition changes', () => {
    mount(
      '{set $count = ($count || 0) + 1}\n\n{if $on}\n{set $inner = ($inner || 0) + 1}\nOne.\n{/if}\n\nSay {if $off}more{/if} now.{set $end = ($end || 0) + 1}',
    );
    act(() => useStoryStore.getState().setVariable('off', true));
    expect(container.textContent).toContain('Say more now.');
    expect(useStoryStore.getState().variables).toMatchObject({
      count: 1,
      inner: 1,
      end: 1,
    });
  });

  describe('of macros that show nothing', () => {
    it.each([
      ['a custom macro', '{act}'],
      ['custom macros side by side', '{act} {act}\n{set $a = 1}'],
      ['a custom macro with an empty body', '{plain}{set $a = 1}{/plain}'],
      ['two false {if}s on one line', '{if $off}a{/if} {if $off}b{/if}'],
      ['a false {if} beside a custom macro', '{if $off}a{/if}{act}'],
      ['a custom macro in {if}', '{if $on}\n{act}\n{/if}'],
      ['an unset variable', '{$missing}'],
      ['an empty {print}', '{print ""} {$missing}'],
      ['a loop over nothing', '{for @x of []}{@x}{/for}'],
      ['a loop of macros', '{for @x of [1,2]}{act}{/for}'],
      ['a widget', '{aside}{act}{/aside}'],
      ['{nobr}', '{nobr}{if $off}a{/if}{/nobr}'],
    ])('leaves no paragraph for %s', (_name, markup) => {
      expect(html(`Before.\n\n${markup}\n\nAfter.`)).toBe(
        '<p>Before.</p><p>After.</p>',
      );
    });

    it('adds and removes the paragraph in its place, running macros once', async () => {
      const el = mount(
        'Before.\n\n{if $a}One.{/if}{set $runs = ($runs || 0) + 1} {if $b}Two.{/if}\n\n{show $c}{act}\n\nAfter.',
      );
      const update = async (values: Record<string, boolean>) => {
        await act(async () => {
          for (const [name, value] of Object.entries(values))
            useStoryStore.getState().setVariable(name, value);
        });
        return fold(el.innerHTML);
      };
      const before = '<p>Before.</p>';
      const after = '<p>After.</p>';
      expect(fold(el.innerHTML)).toBe(before + after);
      expect(await update({ c: true })).toBe(`${before}<p>Shown.</p>${after}`);
      expect(await update({ b: true })).toBe(
        `${before}<p>Two.</p><p>Shown.</p>${after}`,
      );
      expect(await update({ a: true, c: false })).toBe(
        `${before}<p>One. Two.</p>${after}`,
      );
      expect(await update({ a: false, b: false })).toBe(before + after);
      expect(acted).toBe(1);
      expect(useStoryStore.getState().variables.runs).toBe(1);
    });

    it('is in the document when effects of the content run', () => {
      expect(html('{located}\n\nAfter.')).toBe(
        '<p><i>here</i></p><p>After.</p>',
      );
      expect(located).toBe(true);
    });

    it('goes with the branch it is in', async () => {
      const el = mount('{if $on}\n{show true} {act}\n\nMore.\n{/if}\n\nEnd.');
      expect(fold(el.innerHTML)).toBe('<p>Shown.</p><p>More.</p><p>End.</p>');
      await act(async () => useStoryStore.getState().setVariable('on', false));
      expect(fold(el.innerHTML)).toBe('<p>End.</p>');
      await act(async () => useStoryStore.getState().setVariable('on', true));
      expect(fold(el.innerHTML)).toBe('<p>Shown.</p><p>More.</p><p>End.</p>');
    });

    it('keeps its order in a loop that changes', async () => {
      const el = mount(
        '{set $l = ["a","b"]}\n\n{for @x of $l}\n{show @x} {@x}\n{/for}\n\nEnd.',
      );
      const text = () => Array.from(el.children, (p) => fold(p.textContent!));
      expect(text()).toEqual(['Shown. a', 'Shown. b', 'End.']);
      await act(async () =>
        useStoryStore.getState().setVariable('l', ['c', 'b', '', 'd']),
      );
      expect(text()).toEqual(['Shown. c', 'Shown. b', 'Shown. d', 'End.']);
    });
  });

  describe('nobr', () => {
    const markup = 'A {if $on}b{/if}.\n\n{if $on}\nOne.\n\nTwo.\n{/if}';

    it('has no paragraphs in a tagged passage', () => {
      expect(html(markup, ['nobr'])).not.toContain('<p>');
    });

    it('has no paragraphs in {nobr}', () => {
      expect(html(`{nobr}${markup}{/nobr}`)).not.toContain('<p>');
    });

    it("keeps only the passage's own under setNobr(true)", () => {
      setNobr = true;
      expect(html(markup)).toBe('<p>A b.</p><p>One. Two.</p>');
      expect(html('{set $a = 1}\n\nText.')).toBe('<p></p><p>Text.</p>');
    });
  });
});
