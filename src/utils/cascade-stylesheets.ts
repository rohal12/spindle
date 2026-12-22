const headlessCollectors = new WeakMap<Document, () => CSSStyleSheet[]>();

export function setHeadlessStylesheetCollector(
  doc: Document,
  collect: () => CSSStyleSheet[],
): void {
  headlessCollectors.set(doc, collect);
}

/** Sheets to copy when reproducing the current cascade in an isolated tree. */
export function cascadeStylesheets(
  root: Document | ShadowRoot,
): CSSStyleSheet[] {
  const collect = headlessCollectors.get(root as Document);
  return [
    ...(collect ? collect() : (root.styleSheets ?? [])),
    ...(root.adoptedStyleSheets ?? []),
  ];
}
