import { useContext } from 'preact/hooks';
import {
  FlowContext,
  InlineContext,
  LocalsValuesContext,
  NobrContext,
  RawTextContext,
  StructuralContext,
  WidgetChildrenContext,
  type Flow,
  type RenderOptions,
} from '../markup/render';
import type { WidgetChildren } from '../interpolation';

/**
 * The renderNodes() options of the enclosing content: nobr, inline and raw
 * rendering and the locals in scope. A macro or widget body rendered with
 * them renders as the content around it does.
 */
export function useRenderOptions(): {
  nobr: boolean;
  inline: boolean;
  raw: boolean;
  structural: boolean;
  preserveEdges: boolean;
  flow: Flow;
  widgetChildren: WidgetChildren | null;
  locals: Record<string, unknown>;
} {
  return {
    nobr: useContext(NobrContext),
    inline: useContext(InlineContext),
    raw: useContext(RawTextContext),
    structural: useContext(StructuralContext),
    // These are content fragments (macro/widget bodies and forwarded
    // children), whose edge whitespace separates surrounding prose.
    preserveEdges: true,
    flow: useContext(FlowContext),
    widgetChildren: useContext(WidgetChildrenContext),
    locals: useContext(LocalsValuesContext),
  };
}

/**
 * The renderNodes() options for the content of a passage or dialog, whose own
 * text keeps its paragraphs under `Story.setNobr(true)` unless the passage is
 * tagged `[nobr]`.
 */
export function usePassageRenderOptions(nobr: boolean): RenderOptions {
  return { nobr, flow: 'prose', nobrBodies: useContext(NobrContext) };
}
