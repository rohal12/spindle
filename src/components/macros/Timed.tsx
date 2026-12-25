import { defineMacro } from '../../define-macro';
import { DELAY_PARAMETER, parseMacroArgs } from './macro-args';
import { renderBranch } from './branches';
import { OutgoingContext } from '../../hooks/use-story-fields';

/** The parameters of {timed} and of each {next}: the delay before it shows. */
const TIMED_PARAMETERS = [DELAY_PARAMETER] as const;

defineMacro({
  name: 'timed',
  subMacros: ['next'],
  interpolate: true,
  parameters: TIMED_PARAMETERS,
  render({ branches = [] }, ctx) {
    const { useState, useEffect, useMemo, useContext } = ctx.hooks;
    const hasLeft = useContext(OutgoingContext);

    const sections = useMemo(() => {
      return branches.map((branch) => ({
        delay: parseMacroArgs(branch.rawArgs, TIMED_PARAMETERS).delay ?? 0,
        branch,
      }));
    }, [branches]);

    const [visibleIndex, setVisibleIndex] = useState(-1);

    useEffect(() => {
      if (visibleIndex >= sections.length - 1) return;

      const nextIndex = visibleIndex + 1;
      const delay = sections[nextIndex]!.delay;

      const timer = setTimeout(() => {
        // The passage was left: its body must not run (#410)
        if (hasLeft?.()) return;
        setVisibleIndex(nextIndex);
      }, delay);

      return () => clearTimeout(timer);
    }, [visibleIndex, sections]);

    if (visibleIndex < 0) return null;

    const { branch } = sections[visibleIndex]!;
    return renderBranch(branch, ctx);
  },
});
