// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { render } from 'preact';
import { parseMarkup } from '../../src/markup/parse';
import { renderNodes } from '../../src/markup/render';

function renderMarkup(markup: string): HTMLElement {
  const container = document.createElement('div');
  render(<>{renderNodes(parseMarkup(markup))}</>, container);
  return container;
}

describe('structural HTML containers (#423)', () => {
  it.each(['Caption', '**Caption**'])(
    'keeps authored links with block content outside paragraphs after %j (#825)',
    (caption) => {
      const el = renderMarkup(
        `<div id="layout">${caption} <a href="https://example.test/"><div id="card">**Card**</div></a></div>`,
      );
      const layout = el.querySelector('#layout')!;
      expect(el.querySelector('a')!.parentElement).toBe(layout);
      expect(el.querySelector('p #card')).toBeNull();
      expect(el.querySelector('a #card strong')?.textContent).toBe('Card');
      expect(el.querySelector('a')!.getAttribute('href')).toBe(
        'https://example.test/',
      );
    },
  );

  it('keeps a Markdown link around its block content (#825)', () => {
    const el = renderMarkup(
      '[Before <div id="card">Card</div> After](https://example.test/)',
    );
    expect(el.querySelector('a #card')?.textContent).toBe('Card');
    expect(el.querySelectorAll('a')).toHaveLength(1);
    expect(el.querySelector('a')?.getAttribute('href')).toBe(
      'https://example.test/',
    );
    expect(el.querySelector('p #card')).toBeNull();
  });

  it('keeps nested transparent wrappers around block content (#825)', () => {
    const el = renderMarkup(
      'Before <a href="https://example.test/"><ins><div id="card">Card</div></ins></a> After',
    );
    expect(el.querySelector('a')!.parentElement).toBe(el);
    expect(el.querySelector('a > ins > #card')?.textContent).toBe('Card');
    expect(el.querySelector('p #card')).toBeNull();
  });

  it.each(['&nbsp;', '\u00a0'])(
    'preserves authored %j between blocks (#825)',
    (space) => {
      const el = renderMarkup(
        `<div id="layout">Caption <div>One</div>${space}<div>Two</div></div>`,
      );
      expect(el.querySelector('#layout')!.textContent).toBe(
        'Caption One\u00a0Two',
      );
      expect(el.querySelectorAll('#layout > div')).toHaveLength(2);
    },
  );

  it.each(['Caption ', '**Caption** '])(
    'keeps block children direct after %j (#825)',
    (caption) => {
      const el = renderMarkup(
        `<div id="layout">${caption}<div id="first">**First** card</div><div id="second">Second card</div>After <span>inline</span></div>`,
      );
      const layout = el.querySelector('#layout')!;
      expect(el.querySelector('#first')!.parentElement).toBe(layout);
      expect(el.querySelector('#second')!.parentElement).toBe(layout);
      expect(el.querySelector('#first > p > strong')?.textContent).toBe(
        'First',
      );
      expect(layout.firstElementChild?.localName).toBe('p');
      expect(layout.lastElementChild?.outerHTML).toBe(
        '<p>After <span>inline</span></p>',
      );
    },
  );

  it('separates authored paragraphs, headings and lists from surrounding prose (#825)', () => {
    const el = renderMarkup(
      'Before <p>paragraph</p><h2>heading</h2><ul><li>item</li></ul> After',
    );
    expect(Array.from(el.children).map((c) => c.localName)).toEqual([
      'p',
      'p',
      'h2',
      'ul',
      'p',
    ]);
    expect(el.querySelector('p p, p h2, p ul')).toBeNull();
  });

  it.each(['code ', ''])(
    'keeps emphasis and %j code placeholders around blocks (#825)',
    (prefix) => {
      const el = renderMarkup(
        `*Before <div id="block">card</div> After*\n\n\`${prefix}<div id="code">card</div>\``,
      );
      expect(Array.from(el.children).map((c) => c.localName)).toEqual([
        'em',
        'p',
      ]);
      expect(el.querySelector('em #block')).not.toBeNull();
      expect(el.querySelector('p #block')).toBeNull();
      expect(el.querySelector('em')?.textContent).toBe('Before card After');
      expect(el.querySelector('p code #code')).not.toBeNull();
    },
  );

  it('keeps table rows separated by blank lines direct children of the section', () => {
    const el = renderMarkup(
      '<table id="t"><tbody><tr><td>Long description here</td><td>A</td></tr>\n\n<tr><td>X</td><td>B</td></tr></tbody></table>',
    );
    const tbody = el.querySelector('tbody')!;
    expect(tbody.querySelector('p > tr')).toBeNull();
    expect(Array.from(tbody.children).map((c) => c.localName)).toEqual([
      'tr',
      'tr',
    ]);
  });

  it('keeps list items separated by blank lines direct children of the list', () => {
    const el = renderMarkup('<ul><li>a</li>\n\n<li>b</li></ul>');
    expect(
      Array.from(el.querySelector('ul')!.children).map((c) => c.localName),
    ).toEqual(['li', 'li']);
  });

  it('still renders markdown inside cells', () => {
    const el = renderMarkup('<table><tr><td>**bold**</td></tr></table>');
    expect(el.querySelector('td strong')?.textContent).toBe('bold');
  });
});

describe('structural HTML containers through macro bodies (#436)', () => {
  it('keeps rows of a {for} loop with blank lines direct children of the table', () => {
    const el = renderMarkup(
      '<table id="t"><tbody>{for @item of ["A", "A long cell"]}\n\n<tr><td>{@item}</td><td>Z</td></tr>\n\n{/for}</tbody></table>',
    );
    const tbody = el.querySelector('tbody')!;
    expect(tbody.querySelector('p > tr')).toBeNull();
    expect(Array.from(tbody.children).map((c) => c.localName)).toEqual([
      'tr',
      'tr',
    ]);
    expect(el.querySelectorAll('tbody > tr > td').length).toBe(4);
  });

  it('keeps list items of an {if} branch direct children of the list', () => {
    const el = renderMarkup('<ul>{if true}\n\n<li>a</li>\n\n{/if}</ul>');
    expect(
      Array.from(el.querySelector('ul')!.children).map((c) => c.localName),
    ).toEqual(['li']);
  });

  it('still renders markdown inside cells of generated rows', () => {
    const el = renderMarkup(
      '<table><tbody>{for @i of [1]}\n\n<tr><td>**bold**</td></tr>\n\n{/for}</tbody></table>',
    );
    expect(el.querySelector('td strong')?.textContent).toBe('bold');
  });
});
