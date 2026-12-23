/**
 * Parse a delay string into milliseconds.
 * Supports: "2s" → 2000, "500ms" → 500, bare number → ms
 */
export function parseDelay(str: string): number {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(ms|s)?$/.exec(
    str.trim(),
  );
  if (!match) return NaN;
  return Number(match[1]) * (match[2] === 's' ? 1000 : 1);
}
