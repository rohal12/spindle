// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { Passage } from '../../src/components/Passage';
import { PassageDialog } from '../../src/components/PassageDialog';
import { useStoryStore } from '../../src/store';
import {
  clearActions,
  resetIdCounters,
  registerAction,
  type StoryAction,
} from '../../src/action-registry';
import {
  observableErrors,
  observableText,
} from '../../src/observe/observable-text';

function fixture(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

function text(html: string): string {
  return observableText(fixture(html));
}

function register(action: Partial<StoryAction> & Pick<StoryAction, 'id'>) {
  registerAction({
    type: 'textbox',
    label: '',
    perform: () => {},
    ...action,
  });
}

describe('observableText', () => {
  beforeEach(() => clearActions());
  afterEach(() => clearActions());

  describe('layout', () => {
    it('keeps SVG graphics contiguous despite their computed block display (#836)', () => {
      expect(
        text(
          '<svg><text style="display:block">North</text><text style="display:block">South</text></svg>',
        ),
      ).toBe('NorthSouth');
    });

    it.each(['block', 'flow-root', 'flex', 'grid', 'list-item', 'block flow'])(
      'separates CSS %s elements (#836)',
      (display) => {
        expect(
          text(
            `<span style="display:${display}">North</span><span style="display:${display}">South</span>`,
          ),
        ).toBe('North\nSouth');
      },
    );

    it('uses stylesheet display for spans and custom elements (#836)', () => {
      const el = fixture(
        '<style>.row { display: block }</style>' +
          '<span class="row">North</span><story-row class="row">South</story-row>',
      );
      document.body.append(el);
      try {
        expect(observableText(el)).toBe('North\nSouth');
      } finally {
        el.remove();
      }
    });

    it.each([
      'inline',
      'inline-block',
      'inline-flex',
      'inline-grid',
      'contents',
    ])('keeps native blocks with display %s contiguous (#836)', (display) => {
      expect(
        text(
          `<div style="display:${display}">North</div><div style="display:${display}">South</div>`,
        ),
      ).toBe('NorthSouth');
    });

    it('separates block controls while keeping inline neighbors contiguous (#836)', () => {
      expect(
        text(
          'Name<input style="display:block" value="Alice"><span>End</span><b>!</b>',
        ),
      ).toBe('Name\n[input: "Alice"]\nEnd!');
      register({ id: 'block-cycle', type: 'cycle', value: 'mail' });
      expect(
        text(
          'Armor<button style="display:block" data-action="block-cycle">mail</button>Done',
        ),
      ).toBe('Armor\n[cycle: "mail"]\nDone');
    });

    it.each(['pre', 'pre-wrap', 'break-spaces'])(
      'preserves CSS %s whitespace (#835)',
      (mode) => {
        expect(text(`<span style="white-space:${mode}">A  B\n  C</span>`)).toBe(
          'A  B\n  C',
        );
      },
    );

    it.each(['normal', 'nowrap'])(
      'preserves noncollapsible spaces in CSS %s text (#867)',
      (mode) => {
        expect(
          text(
            `<span style="white-space:${mode}">A&nbsp;<b>&nbsp;B</b> C&#8194;&#8195;&#8239;&#12288;D</span>`,
          ),
        ).toBe('A\u00a0\u00a0B C\u2002\u2003\u202f\u3000D');
      },
    );

    it('preserves nonbreaking indentation at line starts and inline boundaries (#867)', () => {
      expect(
        text(
          '<div>&nbsp;&nbsp;A</div><div> &#9;<b>&nbsp;&#8239;B</b> &#10; C</div>',
        ),
      ).toBe('\u00a0\u00a0A\n\u00a0\u202fB C');
      expect(text('A <b>&nbsp;B</b>')).toBe('A \u00a0B');
      // Observation edges retain their documented trailing-whitespace trim.
      expect(text('A&nbsp;&nbsp;')).toBe('A');
    });

    it('preserves pre-line breaks while collapsing spaces (#835)', () => {
      expect(
        text('<span style="white-space:pre-line">A  B \n  C\n\n\nD</span>'),
      ).toBe('A B\nC\n\n\nD');
    });

    it.each(['pre', 'pre-wrap', 'break-spaces', 'pre-line'])(
      'keeps explicit line breaks in CSS %s content (#835)',
      (mode) => {
        expect(
          text(`<span style="white-space:${mode}">A<br><br><br>B</span>`),
        ).toBe('A\n\n\nB');
      },
    );

    it('collapses pre-line spaces across inline nodes without collapsing nonbreaking spaces (#835)', () => {
      expect(
        text('<span style="white-space:pre-line">A <b> B</b></span>'),
      ).toBe('A B');
      expect(
        text('<span style="white-space:pre-line">A <b>\n</b>B</span>'),
      ).toBe('A\nB');
      expect(
        text('<span style="white-space:pre-line">A&nbsp;&nbsp;B</span>'),
      ).toBe('A\u00a0\u00a0B');
    });

    it('keeps interior preformatted blank lines and trailing spaces (#835)', () => {
      expect(
        text('<span style="white-space:pre-wrap">A  \n\n\n  B</span>'),
      ).toBe('A  \n\n\n  B');
    });

    it('collapses whitespace only within its own CSS mode (#835)', () => {
      expect(
        text(
          '<span style="white-space:pre-line">A <b style="white-space:pre"> </b> B</span>',
        ),
      ).toBe('A   B');
      expect(
        text(
          '<span style="white-space:pre-wrap">A  </span><span>  </span><div>B</div>',
        ),
      ).toBe('A  \nB');
      expect(
        text(
          '<span style="white-space:pre-wrap">A<i style="white-space:normal">B  </i>\nC</span>',
        ),
      ).toBe('AB \nC');
    });

    it('collapses spaces across normal and pre-line overrides (#835)', () => {
      expect(
        text(
          '<span style="white-space:pre-line">A <b style="white-space:normal"> B</b></span>',
        ),
      ).toBe('A B');
      expect(
        text('<span style="white-space:pre-line">A </span><span> B</span>'),
      ).toBe('A B');
    });

    it('inherits stylesheet whitespace and respects a normal override (#835)', () => {
      const el = fixture(
        '<style>.poem { white-space: pre-wrap }</style>' +
          '<span class="poem">A  <b>B\n  C</b><i style="white-space:normal"> D  E\nF</i></span>',
      );
      document.body.append(el);
      try {
        expect(observableText(el)).toBe('A  B\n  C D E F');
      } finally {
        el.remove();
      }
    });

    it('inherits whitespace from outside the observation root and SVG (#835)', () => {
      const el = fixture(
        '<div style="white-space:pre"><span>A  B\n  C</span></div>' +
          '<svg><text style="white-space:pre">D  E</text></svg>',
      );
      expect(observableText(el.querySelector('span')!)).toBe('A  B\n  C');
      expect(observableText(el.querySelector('svg')!)).toBe('D  E');
    });

    it('bounds trimming and preserves trailing preformatted whitespace (#792, #1029)', () => {
      const line = '  a' + ' '.repeat(120_000) + 'z';
      const root = fixture('<pre>' + line + '\t \n\n</pre>');
      const start = performance.now();
      expect(observableText(root)).toBe(line + '\t \n\n');
      expect(performance.now() - start).toBeLessThan(1000);
    });

    it.each(['pre', 'pre-wrap', 'pre-line', 'break-spaces'])(
      'keeps leading line breaks in %s text (#1056)',
      (whiteSpace) => {
        expect(
          text(
            `<br><div style="white-space:${whiteSpace}">&#10;&#10;MAP</div>`,
          ),
        ).toBe('\n\nMAP');
      },
    );

    it('puts blocks on separate lines', () => {
      expect(text('<p>A</p><p>B</p>')).toBe('A\nB');
    });

    it('breaks a line at <br>', () => {
      expect(text('<div>A<br>B</div>')).toBe('A\nB');
    });

    it('leaves no more than one blank line around empty blocks', () => {
      expect(
        text(
          '<div><div>A</div><div></div><div><p></p></div><div>B</div></div>',
        ),
      ).toBe('A\nB');
      expect(text('<p>A</p><br><br><br><br><p>B</p>')).toBe('A\n\nB');
    });

    it('keeps the indentation of preformatted lines', () => {
      expect(text('<p>A</p><pre>  if (x) {\n    y();\n  }</pre>')).toBe(
        'A\n  if (x) {\n    y();\n  }',
      );
    });

    it('reads inline elements as part of the line', () => {
      expect(text('<p>Go <a>north</a> now</p>')).toBe('Go north now');
    });

    it('collapses the whitespace of the source', () => {
      expect(text('<ul>\n  <li>One</li>\n  <li>Two   words</li>\n</ul>')).toBe(
        'One\nTwo words',
      );
    });
  });

  describe('hidden content', () => {
    it('resolves same-document SVG URLs against the element base URL (#764)', () => {
      const doc = document.implementation.createHTMLDocument('SVG');
      // A base may point away from this document: even a bare fragment then
      // references an external document and must not expose local definitions.
      const base = doc.createElement('base');
      base.href = 'https://example.test/elsewhere.svg';
      doc.head.append(base);
      doc.body.innerHTML =
        '<svg><defs><text id="label">Local</text><text id="external">External</text></defs>' +
        '<use href="#external"/><use href="' +
        doc.URL +
        '#label"/></svg>';
      expect(observableText(doc.body)).toBe('Local');
    });

    it('inherits SVG use visibility without running cloned custom elements', () => {
      let constructions = 0;
      customElements.define(
        'observation-svg-label',
        class extends HTMLElement {
          constructor() {
            super();
            constructions++;
          }
        },
      );
      const el = fixture(
        '<svg><defs style="visibility:hidden">' +
          '<g id="labels"><text>Inherited</text>' +
          '<foreignObject><observation-svg-label style="visibility:visible">Explicit</observation-svg-label></foreignObject></g>' +
          '</defs><use href="#labels" style="visibility:visible"/>' +
          '<use href="#labels" style="visibility:hidden"/></svg>',
      );
      const before = constructions;
      expect(observableText(el)).toBe('InheritedExplicitExplicit');
      expect(observableText(el)).toBe('InheritedExplicitExplicit');
      expect(constructions).toBe(before);
    });

    it('expands local SVG use instances at their rendered positions (#764)', () => {
      const el = fixture(
        '<svg><defs style="display:none">' +
          '<text id="label">Label</text><text id="unused">Unused</text>' +
          '<symbol id="icon"><text>Icon</text></symbol>' +
          '<g id="cycle"><use href="#cycle"/></g></defs>' +
          '<text>Before </text><use href="#label"/><text> Between </text>' +
          '<use href="#label"/><use href="#icon"/><use href="#cycle"/>' +
          '<use href="#label" style="display:none"/>' +
          '<use href="#label" style="visibility:hidden"/>' +
          '<use href="elsewhere.svg#label"/><use href="#missing"/>' +
          '<text> After</text></svg>',
      );
      expect(observableText(el)).toBe('Before Label Between LabelIcon After');
    });

    it('omits SVG metadata and definitions but keeps drawn text and foreign HTML (#742)', () => {
      const el = fixture(
        '<svg><title>Map title</title><desc>Map description</desc>' +
          '<metadata>Export details</metadata><defs><text>Unused</text></defs>' +
          '<symbol><text>Symbol</text></symbol><clipPath><text>Clip</text></clipPath>' +
          '<mask><text>Mask</text></mask><pattern><text>Pattern</text></pattern>' +
          '<marker><text>Marker</text></marker><text>Visible</text>' +
          '<foreignObject></foreignObject></svg>',
      );
      // Construct the HTML integration point explicitly: happy-dom's innerHTML
      // currently gives foreignObject descendants the SVG namespace.
      const html = document.createElement('div');
      html.innerHTML = 'HTML <span title="Tooltip">text</span>';
      el.querySelector('foreignObject')!.append(html);
      expect(observableText(el)).toBe('Visible\nHTML text');
    });

    it.each([
      ['hidden', '<p hidden>x</p>'],
      ['display:none', '<p style="display:none">x</p>'],
      ['display: none !important', '<p style="display: none !important">x</p>'],
      [
        'display: none after another declaration',
        '<p style="color:red; display: none">x</p>',
      ],
      ['aria-hidden', '<p aria-hidden="true">x</p>'],
    ])('skips an element with %s', (_name, html) => {
      expect(text(`<p>A</p>${html}<p>B</p>`)).toBe('A\nB');
    });

    it('skips what is inside a hidden element', () => {
      expect(text('<div hidden><p>x <b>y</b></p></div>')).toBe('');
    });

    it('keeps aria-hidden="false"', () => {
      expect(text('<p aria-hidden="false">x</p>')).toBe('x');
    });
  });

  describe('controls', () => {
    it('reads edited native fields without registering actions (#743)', () => {
      const el = fixture(
        '<textarea>Original</textarea> <input value="Before">',
      );
      el.querySelector('textarea')!.value = 'Edited note';
      el.querySelector('input')!.value = 'After';
      expect(observableText(el)).toBe(
        '[textarea: "Edited note"] [input: "After"]',
      );
    });

    it('describes placeholders only while native text fields are empty (#1011)', () => {
      const el = fixture(
        '<input placeholder="Access code"> <textarea placeholder="Notes"></textarea> <input type="date" placeholder="Today">',
      );
      expect(observableText(el)).toBe(
        '[input: "", placeholder: "Access code"] [textarea: "", placeholder: "Notes"] [date: ""]',
      );
      el.querySelector('input')!.value = '1234';
      el.querySelector('textarea')!.value = 'Saved';
      expect(observableText(el)).toBe(
        '[input: "1234"] [textarea: "Saved"] [date: ""]',
      );
    });

    it('describes native selected labels rather than unselected options (#743)', () => {
      const el = fixture(
        '<select><option value="r">Red</option><option value="b">Blue</option></select> <select multiple><option value="a" selected>Alpha</option><option>Beta</option><option value="g" selected>Gamma</option></select>',
      );
      el.querySelector('select')!.value = 'b';
      expect(observableText(el)).toBe(
        '[select: "Blue"] [select: ["Alpha","Gamma"]]',
      );
      el.querySelector('select')!.selectedIndex = -1;
      expect(observableText(el)).toBe(
        '[select: ""] [select: ["Alpha","Gamma"]]',
      );
    });

    it('describes native checkedness and omits hidden controls (#743)', () => {
      const el = fixture(
        '<input type="checkbox"> <input type="radio" name="choice" value="a" checked> <input type="radio" name="choice" value="b"> <input type="hidden" value="Secret"><input hidden value="Hidden"><input style="display:none" value="None">',
      );
      el.querySelector('input')!.checked = true;
      el.querySelectorAll('input')[2]!.checked = true;
      expect(observableText(el)).toBe(
        '[checkbox: checked] [radio = "a": unselected] [radio = "b": selected]',
      );
    });

    it('preserves noncollapsible spacing in native option labels (#867)', () => {
      expect(
        text(
          '<select><option> &#9;&nbsp;A&nbsp;&nbsp;B&#8239; &#10;</option></select>',
        ),
      ).toBe('[select: "\u00a0A\u00a0\u00a0B\u202f"]');
    });

    it('uses option text when the label attribute is empty (#743)', () => {
      expect(
        text(
          '<select><option label="">Blue</option></select> <select><option label="Shown">Other text</option></select>',
        ),
      ).toBe('[select: "Blue"] [select: "Shown"]');
    });

    it('normalizes native input types before describing checkedness (#743)', () => {
      const el = fixture(
        '<input type="CHECKBOX" checked> <input type="RADIO" checked value="yes">',
      );
      expect(observableText(el)).toBe(
        '[checkbox: checked] [radio = "yes": selected]',
      );
      for (const input of el.querySelectorAll('input')) input.checked = false;
      expect(observableText(el)).toBe(
        '[checkbox: unchecked] [radio = "yes": unselected]',
      );
    });

    it('shows a textbox with its quoted value', () => {
      register({
        id: 'textbox:$name',
        type: 'textbox',
        variable: '$name',
        value: 'Alice',
      });
      expect(
        text('<p>Name: <input data-action="textbox:$name" value="x"></p>'),
      ).toBe('Name: [textbox $name: "x"]');
    });

    it('adds the $ to a variable the action names without it', () => {
      register({ id: 't', type: 'textbox', variable: 'name', value: 'Al' });
      expect(text('<input data-action="t" value="Al">')).toBe(
        '[textbox $name: "Al"]',
      );
    });

    it('shows a number unquoted', () => {
      register({
        id: 'n',
        type: 'numberbox',
        variable: '$age',
        value: 7,
      });
      expect(text('<input type="number" data-action="n" value="7">')).toBe(
        '[numberbox $age: 7]',
      );
    });

    it('shows a checkbox as checked or unchecked', () => {
      register({ id: 'a', type: 'checkbox', variable: '$brave', value: true });
      register({ id: 'b', type: 'checkbox', variable: '$rich', value: false });
      expect(
        text(
          '<label><input type="checkbox" data-action="a" checked> Brave</label><br><label><input type="checkbox" data-action="b"> Rich</label>',
        ),
      ).toBe(
        '[checkbox $brave: checked] Brave\n[checkbox $rich: unchecked] Rich',
      );
    });

    it('shows the selected listbox label and the cycle action value', () => {
      register({
        id: 'l',
        type: 'listbox',
        variable: '$weapon',
        value: 'sword',
        options: ['sword', 'axe'],
      });
      register({
        id: 'c',
        type: 'cycle',
        variable: '$armor',
        value: 'mail',
        options: ['mail', 'plate'],
      });
      expect(
        text(
          '<select data-action="l"><option value="sword">Sword</option><option>axe</option></select>' +
            '<button data-action="c">mail</button>',
        ),
      ).toBe('[listbox $weapon: "Sword"][cycle $armor: "mail"]');
    });

    it('skips what is inside a control', () => {
      register({ id: 'c', type: 'cycle', variable: '$a', value: 'x' });
      expect(text('<button data-action="c"><b>shown?</b></button>')).toBe(
        '[cycle $a: "x"]',
      );
    });

    it('falls back to the value of the element without a registered action', () => {
      expect(text('<input data-action="gone" value="typed">')).toBe(
        '[input: "typed"]',
      );
      expect(text('<input type="checkbox" data-action="gone" checked>')).toBe(
        '[checkbox: checked]',
      );
    });

    it('reads the live selection even when the action has an unmatched value (#939)', () => {
      register({ id: 's', type: 'listbox', variable: '$w', value: 'removed' });
      const el = fixture(
        '<select data-action="s"><option value="axe" selected>Axe</option></select>',
      );
      expect(observableText(el)).toBe('[listbox $w: "Axe"]');
      el.querySelector('select')!.selectedIndex = -1;
      expect(observableText(el)).toBe('[listbox $w: ""]');
    });
  });
});

describe('observableErrors', () => {
  it('omits errors in non-rendered SVG subtrees (#742)', () => {
    const el = fixture(
      '<svg><title class="error">Title</title><defs><text class="error">Unused</text></defs><text class="error">Visible</text><foreignObject><div class="error">HTML</div></foreignObject></svg>',
    );
    expect(observableErrors(el)).toEqual(['Visible', 'HTML']);
  });

  it('returns the trimmed text of each error', () => {
    expect(
      observableErrors(fixture('<div><div class="error">Boom</div></div>')),
    ).toEqual(['Boom']);
    expect(
      observableErrors(
        fixture(
          '<span class="error"> One </span><p><span class="error">Two</span></p>',
        ),
      ),
    ).toEqual(['One', 'Two']);
  });

  it('leaves out the errors the reader cannot see, as observableText does', () => {
    const el = fixture(
      [
        '<div hidden><span class="error">Hidden</span></div>',
        '<div style="display: none"><p><span class="error">None</span></p></div>',
        '<span class="error" aria-hidden="true">Aria</span>',
        '<template><span class="error">Template</span></template>',
        '<span class="error">Shown</span>',
      ].join(''),
    );
    expect(observableErrors(el)).toEqual(['Shown']);
    expect(observableText(el)).toBe('Shown');
  });

  it('returns nothing when there are no errors', () => {
    expect(observableErrors(fixture('<p>fine</p>'))).toEqual([]);
  });

  it('leaves out the errors inside what `skip` matches', () => {
    const el = fixture(
      '<div class="inner"><span class="error">Inner</span><div class="inner"><span class="error">Deeper</span></div></div><span class="error">Outer</span>',
    );
    expect(observableErrors(el, '.inner')).toEqual(['Outer']);
    // The element itself matching `skip` doesn't leave out its own errors
    const inner = el.querySelector('.inner')!;
    expect(observableErrors(inner, '.inner')).toEqual(['Inner']);
  });
});

describe('observableText with skip', () => {
  it('leaves out what `skip` matches, but not the element itself', () => {
    const el = fixture(
      '<p class="box">Kept <span class="box">left out</span></p>',
    );
    expect(observableText(el, '.box span')).toBe('Kept');
    expect(observableText(el.querySelector('p')!, '.box')).toBe('Kept');
  });
});

describe('rendered controls', () => {
  beforeEach(() => {
    clearActions();
    resetIdCounters();
  });
  afterEach(() => clearActions());

  function passageText(content: string): string {
    const container = document.createElement('div');
    render(
      h(Passage, {
        passage: { pid: 1, name: 'T', tags: [], metadata: {}, content },
      }),
      container,
    );
    return observableText(container);
  }

  it.each([
    ['{textbox $name "Your name"}', '[textbox $name: "Alice"]'],
    ['{textarea $name}', '[textarea $name: "Alice"]'],
    ['{checkbox $brave "Brave"}', '[checkbox $brave: checked] Brave'],
    [
      '{radiobutton $name "Alice" "Pick"}',
      '[radiobutton $name = "Alice": selected] Pick',
    ],
    [
      '{listbox $name}{option "Alice"}{option "Bob"}{/listbox}',
      '[listbox $name: "Alice"]',
    ],
    [
      '{cycle $name}{option "Alice"}{option "Bob"}{/cycle}',
      '[cycle $name: "Alice"]',
    ],
    ['{numberbox $age}', '[numberbox $age: 7]'],
  ])('marks %s', (markup, expected) => {
    useStoryStore.getState().setVariable('name', 'Alice');
    useStoryStore.getState().setVariable('brave', true);
    useStoryStore.getState().setVariable('age', 7);
    expect(passageText(markup)).toBe(expected);
  });

  it('tells the radios of one variable apart', () => {
    useStoryStore.getState().setVariable('c', 'red');
    expect(
      passageText('{radiobutton $c "red" "Red"}{radiobutton $c "blue" "Blue"}'),
    ).toBe(
      '[radiobutton $c = "red": selected] Red[radiobutton $c = "blue": unselected] Blue',
    );
  });

  it('shows an empty numberbox when the bound value is not a number (#962)', () => {
    useStoryStore.getState().setVariable('age', 'abc');
    expect(passageText('{numberbox $age "Enter age"}')).toBe(
      '[numberbox $age: ""]',
    );
  });

  it('names the passage of a dialog panel', () => {
    const container = document.createElement('div');
    render(
      h(PassageDialog, { passageName: 'Inventory', onClose: () => {} }),
      container,
    );
    const panel = container.querySelector('[role=dialog]')!;
    expect(panel.getAttribute('data-dialog-passage')).toBe('Inventory');
    // Not taken for the passage element by [data-passage] selectors
    expect(panel.hasAttribute('data-passage')).toBe(false);
  });
});

describe('observation visibility and value boundaries (#554, #556, #558)', () => {
  it('reads only the first summary of closed details, including nested details', () => {
    const el = fixture(
      '<details><summary>Hint <span class="error">Summary error</span></summary>Secret <span class="error">Hidden error</span><summary>Second</summary><details open><summary>Nested</summary>Nested secret</details></details>',
    );
    expect(observableText(el)).toBe('Hint Summary error');
    expect(observableErrors(el)).toEqual(['Summary error']);
    el.querySelector('details')!.open = true;
    expect(observableText(el)).toContain('Secret');
    expect(observableErrors(el)).toEqual(['Summary error', 'Hidden error']);
    el.querySelector<HTMLDetailsElement>('details details')!.open = false;
    expect(observableText(el)).toContain('Nested');
    expect(observableText(el)).not.toContain('Nested secret');
  });

  it('hides all content of a closed details without a summary', () => {
    const el = fixture(
      '<details>Secret <span class="error">Hidden</span></details>',
    );
    expect(observableText(el)).toBe('');
    expect(observableErrors(el)).toEqual([]);
  });

  it('separates numeric table cells and rows', () => {
    expect(
      text(
        '<table><tr><th>0</th><th>1</th></tr><tr><td>2</td><td>3</td></tr></table>',
      ),
    ).toBe('0\t1\n2\t3');
  });

  it.each([
    ['<tr><td></td></tr><tr><td></td></tr>', '\n'],
    [
      '<tr><td></td></tr><tr><td>North</td></tr><tr><td></td></tr>',
      '\nNorth\n',
    ],
    ['<tr><td>A&nbsp; </td><td>&nbsp;B&nbsp;</td></tr>', 'A\u00a0\t\u00a0B'],
    [
      '<tr><td><span style="white-space:pre-wrap">A  </span><i> </i></td><td>B</td></tr>',
      'A  \tB',
    ],
    ['<tr><td>A</td><td><pre>B  \n\n</pre></td></tr>', 'A\tB  \n\n'],
  ])(
    'preserves structural breaks and internal spaces in %s (#953, #954)',
    (rows, expected) => {
      expect(text(`<table>${rows}</table>`)).toBe(expected);
    },
  );

  it('preserves row separators within the same table (#953)', () => {
    expect(
      text(
        '<table><tr><td>A</td></tr></table><table><tr><td></td></tr></table>',
      ),
    ).toBe('A');
  });

  it('formats BigInt, cyclic and unprintable action values without throwing', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    for (const [value, shown] of [
      [1n, '1'],
      [cyclic, '[object Object]'],
      [Object.create(null), '{}'],
      [
        {
          toString: null,
          toJSON: () => {
            throw new Error('bad');
          },
        },
        '[unprintable value]',
      ],
    ] as const) {
      register({ id: 'odd', type: 'cycle', variable: 'n', value });
      expect(text('<button data-action="odd"></button>')).toBe(
        `[cycle $n: ${shown}]`,
      );
    }
    clearActions();
  });
});

it('reads shadow text and errors while excluding unassigned light DOM (#659)', () => {
  const root = fixture(
    '<div id="host"><span class="error">Unslotted error</span></div>',
  );
  root.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML =
    'Direct shadow text<p>Shadow paragraph</p><span class="error">Shadow error</span>';
  expect(observableText(root)).toBe(
    'Direct shadow text\nShadow paragraph\nShadow error',
  );
  expect(observableErrors(root)).toEqual(['Shadow error']);
});

it('bounds sibling copying in wide closed-details observations (#831)', () => {
  const root = fixture(
    '<details><span>hidden</span><summary>Summary</summary>' +
      '<span>hidden</span><summary>Other</summary>'.repeat(1000) +
      '</details>',
  );
  const details = root.querySelector('details')!;
  const children = details.children;
  const original = Array.from;
  let copied = 0;
  const spy = vi
    .spyOn(Array, 'from')
    .mockImplementation((value: any, ...args: any[]) => {
      if (value === children) copied += children.length;
      return (original as any)(value, ...args);
    });
  try {
    expect(observableText(root)).toBe('Summary');
    expect(copied).toBeLessThan(children.length * 5);
    details.open = true;
    expect(observableText(root)).toContain('Other');
    details.open = false;
    children[1]!.remove();
    expect(observableText(root)).toBe('Other');
  } finally {
    spy.mockRestore();
  }
});

it('indexes the summary once even for many visible descendants after a wide hidden prefix (#831)', () => {
  const root = fixture(
    '<details>' +
      '<span>hidden</span>'.repeat(600) +
      '<summary>' +
      '<b>shown</b>'.repeat(600) +
      '</summary></details>',
  );
  const prototype = Element.prototype;
  let reads = 0;
  const spies = (['previousElementSibling', 'nextElementSibling'] as const).map(
    (name) => {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
      return vi.spyOn(prototype, name, 'get').mockImplementation(function (
        this: Element,
      ) {
        reads++;
        return descriptor.get!.call(this);
      });
    },
  );
  try {
    expect(observableText(root)).toBe('shown'.repeat(600));
    expect(reads).toBeLessThan(600 * 20);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

it('indexes typewriter prefixes once per text traversal and refreshes after DOM changes (#883)', () => {
  const root = fixture(
    '<span data-type-revealed="601"><span hidden>XX</span><!--ignored-->' +
      '<span>ab</span>'.repeat(600) +
      '<span hidden>After the visible text</span></span>',
  );
  const trailing = root.firstElementChild!.lastElementChild!;
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'textContent',
  )!.get!;
  let reads = 0;
  const spy = vi
    .spyOn(Element.prototype, 'textContent', 'get')
    .mockImplementation(function (this: Element) {
      reads++;
      return original.call(this);
    });
  try {
    expect(observableText(root)).toBe('ab'.repeat(299) + 'a');
    expect(reads).toBeLessThan(600 * 10);
    expect(spy.mock.contexts.includes(trailing)).toBe(false);
    root.querySelector('[hidden]')!.textContent = 'XXXX';
    expect(observableText(root)).toBe('ab'.repeat(298) + 'a');
    root.firstElementChild!.setAttribute('data-type-revealed', '6');
    expect(observableText(root)).toBe('ab');
  } finally {
    spy.mockRestore();
  }
});
