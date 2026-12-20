import { createContext } from 'preact';
import { useContext, useMemo } from 'preact/hooks';
import { WidgetChildrenContext } from '../../markup/render';
import { useMergedLocals } from '../../hooks/use-merged-locals';
import { evaluateDisplay } from '../../expression';
import { DisplayOnlyContext } from '../../display-only';
import type { ASTNode } from '../../markup/ast';
import { splitArgs } from './arg-utils';
import { createNamespace } from '../../utils/namespace';
import { LocalsScope } from './locals-scope';
import { useInterpolate } from '../../hooks/use-interpolate';
import { wrapContent } from './display';
import { widgetChildrenOf } from '../../interpolation';
import { MacroError } from './MacroError';

export { splitArgs };

const WidgetDepth = createContext(0);
const MAX_WIDGET_DEPTH = 32;

interface WidgetContentProps {
  body: ASTNode[];
  params: string[];
  rawArgs?: string;
  invocationChildren?: ASTNode[];
  className?: string;
  id?: string;
}

export function WidgetInvocation(props: WidgetContentProps & { name: string }) {
  const resolve = useInterpolate();
  const depth = useContext(WidgetDepth);
  // Invocation selectors (`{.badge#hero Stats}`) need an element to land on;
  // dynamic ones (`{.{$theme} Stats}`) follow the state like a built-in
  // macro's.
  return wrapContent(
    resolve(props.className),
    resolve(props.id),
    depth >= MAX_WIDGET_DEPTH ? (
      <MacroError
        macro={props.name}
        error={`Widget depth limit (${MAX_WIDGET_DEPTH})`}
      />
    ) : (
      <WidgetDepth.Provider value={depth + 1}>
        <WidgetContent {...props} />
      </WidgetDepth.Provider>
    ),
  );
}

function WidgetContent({
  body,
  params,
  rawArgs,
  invocationChildren,
}: WidgetContentProps) {
  const displayOnly = useContext(DisplayOnlyContext);
  const [mergedVars, mergedTemps, mergedLocals, mergedTrans] =
    useMergedLocals();

  const outerChildren = useContext(WidgetChildrenContext);
  const childrenValue = useMemo(
    () => widgetChildrenOf(invocationChildren, outerChildren),
    [invocationChildren, outerChildren],
  );

  // Every widget gets its own local scope, even when it declares no
  // parameters or is invoked without arguments: missing parameters shadow
  // outer locals as undefined, and the body's own locals stay in the widget.
  const argExprs = rawArgs ? splitArgs(rawArgs) : [];
  const values: unknown[] = [];

  for (let i = 0; i < params.length; i++) {
    const expr = argExprs[i];
    let value: unknown;
    if (expr !== undefined) {
      try {
        value = evaluateDisplay(
          expr,
          [mergedVars, mergedTemps, mergedLocals, mergedTrans],
          displayOnly,
        );
      } catch {
        value = undefined;
      }
    }
    values.push(value);
  }

  // The names too: the widget may be redefined under a mounted invocation,
  // with other parameters for the same argument values (#511)
  const paramsKey = params.join(' ');
  const ownKeys = useMemo(() => {
    const keys = createNamespace();
    for (let i = 0; i < params.length; i++) {
      keys[params[i]!.startsWith('@') ? params[i]!.slice(1) : params[i]!] =
        values[i];
    }
    return keys;
    // paramsKey stands for params; values tracks evaluated args
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey, ...values]);

  return (
    <WidgetChildrenContext.Provider value={childrenValue}>
      <LocalsScope
        body={body}
        ownKeys={ownKeys}
      />
    </WidgetChildrenContext.Provider>
  );
}
