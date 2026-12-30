type StylesheetRoot = Document | ShadowRoot;
const headlessCollectors = new WeakMap<
  Document,
  (root: StylesheetRoot) => CSSStyleSheet[]
>();

export function setHeadlessStylesheetCollector(
  doc: Document,
  collect: (root: StylesheetRoot) => CSSStyleSheet[],
): void {
  headlessCollectors.set(doc, collect);
}

export function hasHeadlessStylesheetCollector(doc: Document): boolean {
  return headlessCollectors.has(doc);
}

/** Sheets to copy when reproducing the current cascade in an isolated tree. */
export function cascadeStylesheets(root: StylesheetRoot): CSSStyleSheet[] {
  const collect = headlessCollectors.get(
    root.ownerDocument ?? (root as Document),
  );
  return [
    ...(collect ? collect(root) : (root.styleSheets ?? [])),
    ...(root.adoptedStyleSheets ?? []).filter((sheet) => !sheet.disabled),
  ];
}
