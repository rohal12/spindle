/** Resolve the collapse behavior of a CSS white-space declaration. */
export function whiteSpaceCollapse(value: string): string {
  const keywords = value.toLowerCase().split(/\s+/);
  if (keywords.includes('break-spaces')) return 'break-spaces';
  if (keywords.includes('pre-line') || keywords.includes('preserve-breaks'))
    return 'preserve-breaks';
  if (keywords.some((word) => ['pre', 'pre-wrap', 'preserve'].includes(word)))
    return 'preserve';
  if (value === 'inherit' || value === 'unset') return 'unset';
  return 'collapse';
}
