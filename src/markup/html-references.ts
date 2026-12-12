import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/decode';

/** HTML attribute decoding shared by rendering and DOM-free effect tooling. */
export function decodedAttributeText(
  raw: string,
  at = 0,
): {
  text: string;
  sourceOffsets: number[];
} {
  let text = '';
  const sourceOffsets: number[] = [];
  let start = 0;
  const append = (value: string, offset: number) => {
    text += value;
    for (let i = 0; i < value.length; i++) sourceOffsets.push(at + offset);
  };
  const preprocess = raw.includes('&');
  const decoder = new EntityDecoder(htmlDecodeTree, (point) => {
    append(String.fromCodePoint(point), start);
  });
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '&') {
      start = i;
      decoder.startEntity(DecodingMode.Attribute);
      let length = decoder.write(raw, i + 1);
      if (length < 0) length = decoder.end();
      if (length > 0) {
        i += length;
        continue;
      }
    }
    if (preprocess && raw[i] === '\r') {
      append('\n', i);
      i += raw[i + 1] === '\n' ? 2 : 1;
    } else {
      append(preprocess && raw[i] === '\0' ? '\uFFFD' : raw[i]!, i++);
    }
  }
  sourceOffsets.push(at + raw.length);
  return { text, sourceOffsets };
}

export function decodeAttributeText(raw: string): string {
  return raw.includes('&') ? decodedAttributeText(raw).text : raw;
}
