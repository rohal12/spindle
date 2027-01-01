import {
  composedChildNodes,
  composedElements,
  composedParent,
  isHidden,
  isTransparent,
  isRendered,
  hidesContents,
  styleValue,
  type DetailsSummaries,
} from '../utils/element-visibility';
import { hasHeadlessStylesheetCollector } from '../utils/cascade-stylesheets';
import {
  isFullyRevealed,
  revealedText,
  type TypeTextCache,
} from '../utils/type-reveal';
import { getAction } from '../action-registry';
import { whiteSpaceCollapse } from '../utils/white-space';
import { unshadowForm } from '../utils/unshadow-form';
import { SvgInstances } from './svg-instances';

/** Elements that start and end a line. */
const BLOCKS = new Set([
  'P',
  'DIV',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
  'TR',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
]);

/** Outer block boxes, including the multi-keyword `block flow` spelling. */
const BLOCK_DISPLAYS = new Set([
  'block',
  'flow-root',
  'flex',
  'grid',
  'list-item',
  'table',
  'table-row',
  'table-row-group',
  'table-header-group',
  'table-footer-group',
  'table-caption',
]);

const PRESERVE_LINES = new Set(['pre', 'pre-wrap', 'break-spaces', 'pre-line']);
const PLACEHOLDER_INPUT_TYPES = new Set([
  'text',
  'search',
  'tel',
  'url',
  'email',
  'password',
  'number',
]);

/** DOM hosts without computed inheritance still need native PRE defaults. */
function effectiveWhiteSpace(el: Element, inherited?: string): string {
  let value = styleValue(el, 'white-space-collapse');
  // The headless cascade supplies the winning local declaration. Its
  // inherited shorthand may disagree with the collapse mode of the parent.
  if (
    !value &&
    !(el.isConnected && hasHeadlessStylesheetCollector(el.ownerDocument))
  )
    value = styleValue(el, 'white-space');
  if (value) {
    const collapse = whiteSpaceCollapse(value);
    if (collapse === 'preserve') return 'pre';
    if (collapse === 'preserve-breaks') return 'pre-line';
    if (collapse === 'break-spaces') return collapse;
    if (collapse !== 'unset') return 'normal';
  }
  if (el.tagName === 'PRE' && !value) return 'pre';
  if (inherited !== undefined) return inherited;
  const parent = composedParent(el);
  return parent ? effectiveWhiteSpace(parent) : 'normal';
}

function formatValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return '[unprintable value]';
    }
  }
}

function selectedLabels(el: HTMLSelectElement): string | string[] {
  const labels = Array.from(el.options)
    .filter((option) => option.selected)
    .map(
      (option) =>
        // An empty label attribute falls back to the option's text.
        option.getAttribute('label') ||
        (option.textContent ?? '')
          .replace(/[ \t\n\r\f]+/g, ' ')
          .replace(/^ | $/g, ''),
    );
  return el.multiple ? labels : (labels[0] ?? '');
}

/** What a control shows: its type, optional action variable and live value. */
function controlMarker(el: Element): string {
  const own = el as Partial<HTMLInputElement>;
  const action = getAction(el.getAttribute('data-action') ?? '');
  const type =
    action?.type ?? el.getAttribute('type')?.toLowerCase() ?? el.localName;
  const variable = action?.variable;
  const name =
    variable && !variable.startsWith('$') ? `$${variable}` : variable;
  const label = `${type}${name ? ` ${name}` : ''}`;
  const value = own.value ?? '';
  if (el.localName === 'input' && own.type === 'password' && value !== '')
    return `[${label}: ${formatValue('••••••')}]`;
  if ((type === 'radiobutton' || type === 'radio') && own.value !== undefined) {
    return `[${label} = ${formatValue(value)}: ${own.checked ? 'selected' : 'unselected'}]`;
  }
  if (type === 'checkbox')
    return `[${label}: ${own.checked ? 'checked' : 'unchecked'}]`;
  if (el.localName === 'select')
    return `[${label}: ${formatValue(selectedLabels(el as HTMLSelectElement))}]`;
  if (el.localName === 'input' || el.localName === 'textarea') {
    const number = own.valueAsNumber;
    const shown =
      type === 'numberbox' &&
      Number.isFinite(number) &&
      String(number) === value
        ? value
        : formatValue(value);
    const placeholder =
      !action &&
      value === '' &&
      !own.validity?.badInput &&
      (el.localName === 'textarea' ||
        PLACEHOLDER_INPUT_TYPES.has(own.type ?? ''))
        ? own.placeholder
        : '';
    const hint = placeholder
      ? `, placeholder: ${formatValue(placeholder)}`
      : '';
    return `[${label}: ${shown}${hint}]`;
  }
  const actionValue = action?.value;
  return `[${label}: ${formatValue(actionValue === undefined ? value : actionValue)}]`;
}

/** Indexes shared by readers of the same synchronous observation. */
export function observationIndexes(): {
  summaries: DetailsSummaries;
  prefixes: TypeTextCache;
} {
  return { summaries: new WeakMap(), prefixes: new WeakMap() };
}

interface TextRange {
  start: number;
  end: number;
  kind?: 'pre-line';
  /** A normalized table cell keeps padding internally, but trims it at the observation edge. */
  trailingEnd?: number;
}

function normalizeText(
  out: string,
  preserved: TextRange[],
  lastTableSeparator: number,
  inCell = false,
): string {
  // Inside a table, only trim collapsible spacing before the separator.
  const trimmed = inCell
    ? out.replace(/(?<![ \t\n\f\r])[ \t\n\f\r]+$/, '')
    : out.trimEnd();
  const lastRange = preserved[preserved.length - 1];
  const preservedEnd =
    (inCell ? lastRange?.end : (lastRange?.trailingEnd ?? lastRange?.end)) ?? 0;
  out = out.slice(
    0,
    Math.max(trimmed.length, preservedEnd, lastTableSeparator),
  );
  let range = 0;
  return (
    out
      // Match whole whitespace runs, including those inside long lines, to
      // avoid repeatedly scanning a run that isn't followed by a newline (#792).
      .replace(/^\n+|[ \t\f\r]+|\n{3,}/g, (space, at: number) => {
        const end = at + space.length;
        const leadingLines = at === 0 && space.startsWith('\n');
        let shown = '';
        // A run can cross style boundaries. Normalize only its unprotected
        // pieces, rather than preserving the whole run on any overlap.
        while (at < end) {
          while (range < preserved.length && preserved[range]!.end <= at)
            range++;
          const kept = preserved[range];
          const protectedPart = kept && kept.start <= at;
          const next = Math.min(
            end,
            kept ? (protectedPart ? kept.end : kept.start) : end,
          );
          const part = out.slice(at, next);
          if (protectedPart) shown += part;
          else if (!leadingLines) {
            if (space.startsWith('\n'))
              shown += part.length > 2 ? '\n\n' : part;
            else if (
              next !== end ||
              out[end] !== '\n' ||
              (kept && kept.start === end && kept.kind !== 'pre-line')
            )
              shown += part;
          }
          at = next;
        }
        return shown;
      })
  );
}

/**
 * The text a reader sees in the element, as lines: blocks and `<br>` break
 * lines, hidden elements are left out, and a native or action-associated control
 * becomes a marker such as `[textbox $name: "Alice"]`. Elements inside `el`
 * that match `skip` are left out with their content. `visibilityRoot` bounds
 * ancestor checks when reading StoryContext inside its hidden host.
 */
export function observableText(
  el: Element,
  skip?: string,
  visibilityRoot?: Element,
  {
    summaries,
    prefixes,
    imageAlternatives,
  }: ReturnType<typeof observationIndexes> & {
    imageAlternatives?: boolean;
  } = observationIndexes(),
): string {
  for (let at = el; at !== visibilityRoot;) {
    const parent = composedParent(at);
    if (!parent) break;
    if (isTransparent(parent)) return '';
    at = parent;
  }
  let out = '';
  let preserved: TextRange[] = [];
  let lastTableSeparator = 0;
  let lastRowBreak: { end: number; table: Element } | undefined;
  const rowsWithCells = new WeakSet<Element>();
  const endLine = () => {
    if (out !== '' && !out.endsWith('\n')) out += '\n';
  };

  // A use element has no DOM children for its rendered instance tree. Follow
  // local references at that position, never unused definitions or external
  // documents. Bound both depth and total work for cyclic or expanding graphs.
  const references = new Set<Element>();
  const instances = new SvgInstances();
  let instanceNodes = 10_000;
  const localTarget = (use: Element): Element | undefined => {
    use = instances.source(use);
    const href =
      use.getAttribute('href') ??
      use.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (!href) return;
    let id: string;
    try {
      const url = new URL(href, use.baseURI);
      const current = new URL(use.ownerDocument.URL);
      if (url.href.split('#')[0] !== current.href.split('#')[0]) return;
      if (url.hash.length <= 1) return;
      id = decodeURIComponent(url.hash.slice(1));
    } catch {
      return;
    }
    const root = use.getRootNode() as Document | ShadowRoot | Element;
    return 'getElementById' in root
      ? (root.getElementById(id) ?? undefined)
      : [root, ...root.querySelectorAll('[id]')].find((node) => node.id === id);
  };

  const walk = (node: Node, whiteSpace: string, instanceRoot?: Element) => {
    if (instanceRoot && --instanceNodes < 0) return;
    if (node.nodeType === 3) {
      const parent = composedParent(node as Text);
      if (
        parent &&
        (hidesContents(parent) ||
          !isRendered(parent, instanceRoot ?? visibilityRoot, true, summaries))
      )
        return;
      const data = revealedText(node as Text, prefixes).replace(/\r\n?/g, '\n');
      if (parent?.tagName === 'TR' && /^[ \t\n\f]*$/.test(data)) return;
      const previous = preserved[preserved.length - 1];
      const collapseLeading =
        out === '' ||
        out.endsWith('\n') ||
        (out.endsWith(' ') && (!previous || previous.end < out.length));
      if (PRESERVE_LINES.has(whiteSpace)) {
        const start = out.length;
        let shown =
          whiteSpace === 'pre-line'
            ? data.replace(/[ \t\f]+/g, ' ').replace(/ *\n */g, '\n')
            : data;
        if (whiteSpace === 'pre-line') {
          if (collapseLeading) shown = shown.replace(/^ +/, '');
          // Only line breaks are significant here. Spaces remain collapsible
          // across inline nodes and are trimmed before a following newline.
          for (const match of shown.matchAll(/\n+/g)) {
            preserved.push({
              start: start + match.index,
              end: start + match.index + match[0].length,
              kind: 'pre-line',
            });
          }
        } else if (shown.length) {
          preserved.push({ start, end: start + shown.length });
        }
        out += shown;
      } else {
        // Collapse only CSS source whitespace; nonbreaking and typographic
        // spaces remain visible, including at the beginning of a line.
        const collapsed = data.replace(/[ \t\n\r\f]+/g, ' ');
        out += collapseLeading ? collapsed.replace(/^ +/, '') : collapsed;
      }
      return;
    }
    const dom = unshadowForm(node) as Element;
    if (dom.nodeType !== 1) return;
    const child = node as Element;
    if (
      isHidden(child, child === instanceRoot, summaries) ||
      (skip && child !== el && dom.matches(skip))
    )
      return;
    if (!isRendered(child, instanceRoot ?? visibilityRoot, false, summaries))
      return;
    whiteSpace = effectiveWhiteSpace(child, whiteSpace);
    if (
      dom.namespaceURI === 'http://www.w3.org/2000/svg' &&
      dom.localName === 'use'
    ) {
      // Visibility is inherited by the instance and can be overridden inside
      // it; unlike display:none, it does not hide the entire subtree.
      if (hidesContents(child) || !isFullyRevealed(child, prefixes)) return;
      const target = localTarget(child);
      if (
        !target ||
        target.namespaceURI !== child.namespaceURI ||
        references.has(target) ||
        references.size >= 32
      )
        return;
      references.add(target);
      const instance = instances.expand(child, target);
      if (instance) walk(instance, whiteSpace, instance);
      references.delete(target);
      return;
    }
    const display = styleValue(child, 'display');
    // SVG graphics (including text) may compute to display:block without
    // participating in HTML line layout. Only an outer SVG creates a box here.
    const flowBox =
      dom.namespaceURI !== 'http://www.w3.org/2000/svg' ||
      (dom.localName === 'svg' &&
        composedParent(child)?.namespaceURI !== dom.namespaceURI);
    const block =
      flowBox &&
      (display
        ? BLOCK_DISPLAYS.has(display.split(' ')[0]!)
        : BLOCKS.has(dom.tagName));
    if (imageAlternatives && dom.localName === 'img') {
      const alternative =
        child.getAttribute('aria-label')?.trim() ||
        child.getAttribute('alt')?.trim();
      if (
        alternative &&
        isRendered(child, instanceRoot ?? visibilityRoot, true, summaries)
      )
        out += ` ${alternative} `;
      return;
    }
    if (
      dom.matches('input, textarea, select') ||
      (dom.hasAttribute('data-action') &&
        getAction(dom.getAttribute('data-action')!)?.type === 'cycle')
    ) {
      if (dom.matches('input[type="hidden" i]')) return;
      if (
        !isRendered(child, instanceRoot ?? visibilityRoot, true, summaries) ||
        !isFullyRevealed(child, prefixes)
      )
        return;
      if (block) endLine();
      out += controlMarker(dom);
      if (block) endLine();
      return;
    }
    if (dom.tagName === 'BR') {
      if (isRendered(child, instanceRoot ?? visibilityRoot, true, summaries)) {
        if (PRESERVE_LINES.has(whiteSpace))
          preserved.push({
            start: out.length,
            end: out.length + 1,
            kind: whiteSpace === 'pre-line' ? 'pre-line' : undefined,
          });
        out += '\n';
      }
      return;
    }
    if (hidesContents(child)) return;
    const row =
      dom.tagName === 'TD' || dom.tagName === 'TH'
        ? composedParent(child)
        : null;
    const closedDetails =
      dom.tagName === 'DETAILS' && !dom.hasAttribute('open');
    const rendered = composedChildNodes(child);
    const children = closedDetails
      ? rendered.filter(
          (c) => c.nodeType === 1 && !isHidden(c as Element, false, summaries),
        )
      : rendered;
    if (row?.tagName === 'TR') {
      // Normalize each cell independently so its enclosing paragraphs cannot
      // insert breaks between cells. Keep even separators for empty cells.
      const previousOut = out;
      const previousRanges = preserved;
      const previousSeparator = lastTableSeparator;
      const previousRowBreak = lastRowBreak;
      out = '';
      preserved = [];
      lastTableSeparator = 0;
      lastRowBreak = undefined;
      for (const c of children) walk(c, whiteSpace, instanceRoot);
      const cell = normalizeText(out, preserved, lastTableSeparator, true);
      const trailingEnd = /\s$/.test(cell)
        ? normalizeText(out, preserved, lastTableSeparator).length
        : cell.length;
      const endsWithSeparator =
        lastTableSeparator !== 0 &&
        /^[\t\n]*$/.test(out.slice(lastTableSeparator));
      out = previousOut;
      preserved = previousRanges;
      lastTableSeparator = previousSeparator;
      lastRowBreak = previousRowBreak;
      if (rowsWithCells.has(row)) {
        preserved.push({ start: out.length, end: out.length + 1 });
        out += '\t';
        lastTableSeparator = out.length;
      } else if (
        lastRowBreak?.end === out.length &&
        lastRowBreak.table ===
          (row.closest('table') ?? composedParent(row) ?? row)
      ) {
        // The previous row's line break is structural once there is a next row.
        preserved.push({
          start: out.length - 1,
          end: out.length,
        });
        lastTableSeparator = out.length;
      }
      rowsWithCells.add(row);
      if (cell) {
        preserved.push({
          start: out.length,
          end: out.length + cell.length,
          trailingEnd: out.length + trailingEnd,
        });
        out += cell;
        if (endsWithSeparator && /[\t\n]$/.test(cell))
          lastTableSeparator = out.length;
      }
      return;
    }
    if (block) endLine();
    for (const c of children) walk(c, whiteSpace, instanceRoot);
    if (block && rowsWithCells.has(child)) {
      out += '\n';
      lastRowBreak = {
        end: out.length,
        table: child.closest('table') ?? composedParent(child) ?? child,
      };
    } else if (block) endLine();
  };

  try {
    walk(el, effectiveWhiteSpace(el));
  } finally {
    instances.dispose();
  }
  return normalizeText(out, preserved, lastTableSeparator);
}

/**
 * The trimmed text of each error shown in the element, leaving out those
 * the reader can't see (inside a hidden element, as observableText() does)
 * and those inside an element within `el` that matches `skip`.
 */
export function observableErrors(
  el: Element,
  skip?: string,
  visibilityRoot?: Element,
  indexes = observationIndexes(),
): string[] {
  const { summaries } = indexes;
  const left = (e: Element) => {
    for (let at: Element | null = e; at; at = composedParent(at)) {
      if (isHidden(at, false, summaries)) return true;
      if (at === el) return false;
      if (skip && unshadowForm(at).matches(skip)) return true;
    }
    return false;
  };
  return [...composedElements(el)]
    .filter(
      (e) =>
        unshadowForm(e).matches('.error') &&
        !left(e) &&
        isRendered(e, visibilityRoot, true, summaries),
    )
    .map((e) => observableText(e, skip, visibilityRoot, indexes).trim())
    .filter(Boolean);
}
