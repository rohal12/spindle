import { defineMacro } from '../../define-macro';
import { NobrContext } from '../../markup/render';

defineMacro({
  name: 'nobr',
  block: true,
  interpolate: true,
  render({ children = [] }, ctx) {
    return ctx.h(
      NobrContext.Provider,
      { value: true },
      ctx.renderNodes(children, {
        nobr: true,
        wrap: !!(ctx.className || ctx.id),
      }),
    );
  },
  text: ({ children = [] }, ctx) => ctx.renderText(children),
});
