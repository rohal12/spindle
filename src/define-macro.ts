import { duringMacroRender, duringEntryRender } from './triggers';
import { EntryRenderContext } from './passage-render-state';
import { h } from 'preact';
import type { VNode, ComponentChildren } from 'preact';
import {
  useContext,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
} from 'preact/hooks';
import { useInterpolate } from './hooks/use-interpolate';
import { ItemEditContext, runAsItemEdit } from './utils/control-edits';
import { useMergedLocals } from './hooks/use-merged-locals';
import { useRenderOptions } from './hooks/use-render-options';
import {
  FlowContext,
  InlineContext,
  LocalsUpdateContext,
  renderNodes as _renderNodes,
  renderInlineNodes,
  type RenderOptions,
} from './markup/render';
import {
  ParagraphContent,
  ParagraphLayoutContext,
} from './markup/dynamic-paragraph';
import { hasMarkdownBlocks, showsBlocks } from './markup/paragraphs';
import type { ASTNode } from './markup/ast';
import { executeMutation, readState } from './execute-mutation';
import { evaluateDisplay } from './expression';
import { useStoryFields } from './hooks/use-story-fields';
import { getByPath } from './utils/object-path';
import { useAction } from './hooks/use-action';
import type { UseActionOptions } from './hooks/use-action';
import { collectText } from './utils/extract-text';
import { currentSourceLocation } from './utils/source-location';
import { parseVarArgs, extractOptions } from './components/macros/option-utils';
import { wrapContent } from './components/macros/display';
import {
  MacroArgumentError,
  parseMacroArgs,
  parseBoundVariable,
} from './components/macros/macro-args';
import { MacroError } from './components/macros/MacroError';
import {
  ACTING_MACROS,
  DisplayOnlyContext,
  displayOnlyError,
} from './display-only';
import { NameSet } from './utils/macro-names';
import { setControlValue } from './utils/control-bindings';
import {
  checkParameterTypes,
  registerMacro,
  registerMacroText,
  registerMacroMetadata,
} from './registry';
import type {
  MacroArgs,
  MacroProps,
  MacroTextContext,
  ParameterDef,
} from './registry';
import { setDefinedBlockMacro } from './markup/ast';

export type { MacroArgs, MacroTextContext, ParameterDef };

export function macroClass(type: string, className?: string): string {
  const base = `macro-${type}`;
  return className ? `${base} ${className}` : base;
}

export interface MacroContext<A = MacroArgs> {
  /** The arguments, read into the declared parameters (see ParameterDef). */
  args: A;
  className?: string;
  id?: string;
  resolve?: (s: string | undefined) => string | undefined;
  cls: string;
  mutate: (code: string) => void;
  update: (key: string, value: unknown) => void;
  getValues: () => Record<string, unknown>;
  merged?: readonly [
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
  ];
  varName?: string;
  value?: unknown;
  setValue?: (value: unknown) => void;
  getValue?: () => unknown;
  evaluate?: (expr: string) => unknown;
  collectText: typeof collectText;
  sourceLocation: typeof currentSourceLocation;
  parseVarArgs: typeof parseVarArgs;
  extractOptions: typeof extractOptions;
  wrap: (
    content: ComponentChildren,
    body?: ASTNode[],
    wrapperClass?: string,
  ) => VNode<any>;
  useAction: (opts: UseActionOptions) => string;
  h: typeof h;
  renderNodes: (
    nodes: ASTNode[],
    options?: RenderOptions & {
      wrap?: boolean | { className?: string; id?: string };
    },
  ) => ComponentChildren;
  renderInlineNodes: typeof renderInlineNodes;
  hooks: {
    useState: typeof useState;
    useRef: typeof useRef;
    useEffect: typeof useEffect;
    useLayoutEffect: typeof useLayoutEffect;
    useCallback: typeof useCallback;
    useMemo: typeof useMemo;
    useContext: typeof useContext;
  };
}

export interface MacroDefinition<
  P extends readonly ParameterDef[] = ParameterDef[],
> {
  name: string;
  subMacros?: string[];
  block?: boolean;
  interpolate?: boolean;
  merged?: boolean;
  storeVar?: boolean;
  description?: string;
  parameters?: P;
  render: (
    props: MacroProps,
    ctx: MacroContext<MacroArgs<P>>,
  ) => ComponentChildren;
  /**
   * The macro's text form, used where markup becomes a string: HTML
   * attribute values, image alt text and link titles, macro labels. Without
   * one, the macro can't be used there and is reported as an error.
   */
  text?: (
    props: MacroProps,
    ctx: MacroTextContext & { args: MacroArgs<P> },
  ) => string;
}

const actingMacros = new NameSet(ACTING_MACROS);

const sharedHooks = {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useContext,
};

export function defineMacro<const P extends readonly ParameterDef[] = []>(
  config: MacroDefinition<P>,
  source: 'builtin' | 'user' = 'builtin',
): void {
  const parameters: readonly ParameterDef[] = config.parameters ?? [];
  checkParameterTypes(config.name, parameters);
  const acts = actingMacros.has(config.name);

  function Wrapper(props: MacroProps) {
    const entryRender = useContext(EntryRenderContext);
    // In a display-only passage nothing may change the story (a mount's
    // context never changes, so the hooks below run alike on every render)
    const displayOnly = useContext(DisplayOnlyContext);
    if (displayOnly && acts) {
      return h(MacroError, {
        macro: config.name,
        error: displayOnlyError(config.name),
      });
    }
    const refuse = () => {
      throw displayOnlyError(config.name);
    };

    // className/id resolved first (interpolate may transform them)
    let className = props.className;
    let id = props.id;
    let resolve: ((s: string | undefined) => string | undefined) | undefined;
    if (config.interpolate) {
      resolve = useInterpolate();
      className = resolve(className);
      id = resolve(id);
    }

    // Always-on: cssClass + mutation
    const { update, getValues } = useContext(LocalsUpdateContext);
    const inIteration = useContext(ItemEditContext);
    const renderOptions = useRenderOptions();
    const layout = useContext(ParagraphLayoutContext);
    const renderRaw = (nodes: ASTNode[]) =>
      layout
        ? h(
            ParagraphLayoutContext.Provider,
            { value: null },
            renderInlineNodes(nodes),
          )
        : renderInlineNodes(nodes);
    const bodyShowsBlocks = (nodes: ASTNode[], settings: RenderOptions) =>
      hasMarkdownBlocks(nodes) ||
      showsBlocks(nodes, settings.widgetChildren, settings.nobr);
    const renderNodes: MacroContext['renderNodes'] = (nodes, options) => {
      const { wrap, ...settings } = { ...renderOptions, ...options };
      const block =
        !options?.inline &&
        !settings.raw &&
        (layout !== null || (!!wrap && !settings.inline)) &&
        bodyShowsBlocks(nodes, settings);
      if (block) {
        settings.inline = false;
        settings.flow = true;
      }
      const rendered = _renderNodes(nodes, settings);
      const selectors = wrap === true ? { className, id } : wrap;
      const content = selectors
        ? wrapContent(selectors.className, selectors.id, rendered, block)
        : rendered;
      if (layout) {
        return h(ParagraphContent, {
          block,
          layout,
          children: h(
            ParagraphLayoutContext.Provider,
            { value: block || options?.inline || settings.raw ? null : layout },
            h(
              InlineContext.Provider,
              { value: settings.inline },
              h(FlowContext.Provider, { value: settings.flow }, content),
            ),
          ),
        });
      }
      // The macros in inline content render inline too (#982)
      return options?.inline && !renderOptions.inline
        ? h(InlineContext.Provider, { value: true }, content)
        : content;
    };
    let args: MacroArgs<P>;
    try {
      args = parseMacroArgs(props.rawArgs, parameters) as MacroArgs<P>;
    } catch (error) {
      // Shown in place, as other macro errors are
      if (error instanceof MacroArgumentError) {
        return h(MacroError, { macro: config.name, error });
      }
      throw error;
    }
    const ctx: MacroContext<MacroArgs<P>> = {
      args,
      collectText,
      sourceLocation: currentSourceLocation,
      parseVarArgs,
      extractOptions,
      h,
      renderNodes,
      renderInlineNodes: renderRaw,
      hooks: sharedHooks,
      useAction,
      className,
      id,
      resolve,
      cls: macroClass(config.name, className),
      // Code run inside a {for} iteration edits the loop's items (#400)
      mutate: displayOnly
        ? refuse
        : inIteration
          ? (code: string) =>
              runAsItemEdit(() => executeMutation(code, getValues(), update))
          : (code: string) => executeMutation(code, getValues(), update),
      update: displayOnly ? refuse : update,
      getValues,
      wrap: (content, body, wrapperClass = className) =>
        wrapContent(
          wrapperClass,
          id,
          content,
          !!body &&
            !renderOptions.raw &&
            !renderOptions.inline &&
            bodyShowsBlocks(body, renderOptions),
        ),
    };

    if (config.merged) {
      ctx.merged = useMergedLocals();
      const merged = ctx.merged;
      ctx.evaluate = (expr: string) =>
        evaluateDisplay(expr, [...merged], displayOnly);
    }

    if (config.storeVar) {
      let segments: string[];
      try {
        const binding = parseBoundVariable(props.rawArgs);
        segments = binding ? [binding.name, ...binding.path] : [''];
      } catch (error) {
        return h(MacroError, { macro: config.name, error });
      }
      const varExpr = segments.join('.');
      ctx.varName = varExpr;
      ctx.value = getByPath(useStoryFields('variables').variables, segments);
      // In program order, also when mutation code performs the input
      ctx.getValue = () => getByPath(readState().variables, segments);
      ctx.setValue = displayOnly
        ? refuse
        : (value: unknown) => setControlValue(segments, value);
    }

    try {
      return entryRender?.pending
        ? duringEntryRender(() => config.render(props, ctx))
        : duringMacroRender(() => config.render(props, ctx));
    } catch (error) {
      // An argument read while rendering, e.g. a sub-macro's ({option})
      if (error instanceof MacroArgumentError) {
        return h(MacroError, { macro: config.name, error });
      }
      throw error;
    }
  }

  registerMacro(config.name, Wrapper);
  const text = config.text;
  registerMacroText(
    config.name,
    text &&
      ((props, ctx) =>
        text(props, {
          ...ctx,
          args: parseMacroArgs(props.rawArgs, parameters) as MacroArgs<P>,
        })),
  );

  // Store metadata for tooling API
  const isBlock =
    config.block === true ||
    (config.block !== false && (config.subMacros?.length ?? 0) > 0);
  registerMacroMetadata(config.name, {
    name: config.name,
    block: isBlock,
    subMacros: config.subMacros ?? [],
    storeVar: config.storeVar,
    interpolate: config.interpolate,
    merged: config.merged,
    description: config.description,
    parameters: config.parameters && [...config.parameters],
    source,
  });

  setDefinedBlockMacro(config.name, isBlock);
}
