import type * as HappyDom from 'happy-dom';

export function textareaLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wideCharacter =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}]/u;

export function textareaEntry(
  control: HappyDom.HTMLTextAreaElement,
  value: string,
): string {
  if (control.getAttribute('wrap')?.toLowerCase() !== 'hard') return value;
  const authored = /^[\t\n\f\r ]*\+?(\d+)/.exec(
    control.getAttribute('cols') ?? '',
  );
  const cols = Number(authored?.[1]);
  // Approximate the default monospace layout, including Chromium's spare
  // column for the caret. Packaged play has no font metrics or layout boxes.
  const width = (cols > 0 && cols <= 0x7fffffff ? cols : 20) + 1;
  return value
    .split('\n')
    .map((line) => wrapLine(line, width))
    .join('\n');
}

function wrapLine(line: string, width: number): string {
  if (line.length < width / 2 && !line.includes('\t')) return line;
  const segments = Array.from(graphemes.segment(line));
  const rows: string[] = [];
  let start = 0;
  let column = 0;
  let breakAt = 0;
  let index = 0;
  while (index < segments.length) {
    const { segment } = segments[index]!;
    const spacing = segment === ' ' || segment === '\t';
    const wide = wideCharacter.test(segment);
    const advance = segment === '\t' ? 8 - (column % 8) : wide ? 2 : 1;
    // Preserved horizontal whitespace can hang past the edge of a row.
    if (!spacing && index > start && column + advance > width) {
      const next = breakAt > start ? breakAt : index;
      rows.push(line.slice(segments[start]!.index, segments[next]!.index));
      start = index = next;
      column = 0;
      continue;
    }
    column += advance;
    index++;
    if (spacing || wide || segment === '-') breakAt = index;
  }
  rows.push(line.slice(segments[start]?.index ?? line.length));
  return rows.join('\n');
}
