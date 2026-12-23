import { h, Fragment, type ComponentChildren, type VNode } from 'preact';

/** The text a value is shown as: nothing for null and undefined. */
export function display(value: unknown): string {
  return value == null ? '' : String(value);
}

/**
 * `content` in an element carrying `className` and `id`, or in a fragment if
 * it has neither.
 */
export function wrapContent(
  className: string | undefined,
  id: string | undefined,
  content: ComponentChildren,
  block = false,
): VNode<any> {
  if (className || id)
    return h(block ? 'div' : 'span', { id, class: className }, content);
  return h(Fragment, null, content);
}
