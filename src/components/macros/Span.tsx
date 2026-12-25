import { defineMacro } from '../../define-macro';

defineMacro({
  name: 'span',
  block: true,
  interpolate: true,
  render({ children = [] }, ctx) {
    return ctx.renderNodes(children, { wrap: !!(ctx.className || ctx.id) });
  },
  text: ({ children = [] }, ctx) => ctx.renderText(children),
});
