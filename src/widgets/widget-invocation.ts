import type { StringHolds } from '../registry';

/** Positional arguments accepted when invoking a registered widget. */
export interface WidgetInvocation {
  params: string[];
  holds?: Record<string, StringHolds>;
}

/** Keep declaration metadata separate from the implicit body binding. */
export function widgetInvocation(definition: {
  params: readonly string[];
  holds?: Readonly<Record<string, StringHolds>>;
}): WidgetInvocation {
  const params = definition.params.filter((param) => param !== '@children');
  const names = new Set(params);
  return {
    params,
    ...(definition.holds && {
      holds: Object.fromEntries(
        Object.entries(definition.holds).filter(([name]) => names.has(name)),
      ),
    }),
  };
}
