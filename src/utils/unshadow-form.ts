// The headless entry and packaged play worker are separate bundles.
export const formTarget = Symbol.for('spindle.formTarget');

export function unshadowForm<T extends object>(node: T): T {
  return (node as T & { [formTarget]?: T })[formTarget] ?? node;
}
