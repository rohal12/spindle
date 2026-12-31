/** Decode CSS escapes in identifiers and string values. */
export function cssUnescape(value: string): string {
  return value.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\s\S]))/gi,
    (_, hex: string | undefined, literal = '') => {
      if (!hex) return /^[\r\n\f]/.test(literal) ? '' : literal;
      const code = Number.parseInt(hex, 16);
      return code && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '\ufffd';
    },
  );
}
