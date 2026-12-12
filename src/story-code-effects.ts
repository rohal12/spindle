/** Widget scope attribution for whole-story tooling, without executing story code. */
import {
  analyzeCodeEffects,
  analyzeCodeEffectsBatch,
  CodeSyntaxError,
  parseReferencePath,
  type CodeEffects,
  type CodeEffectsScope,
  type CodeEffectsSource,
  type CodeShapeBindings,
} from './js-lexer';
import { staticLiteral } from './static-literal';
import { splitArgSpans } from './components/macros/arg-utils';
import { widgetInvocation } from './widgets/widget-invocation';
import {
  effectiveWidgetDefinitions,
  checkWidgetHolds,
  type WidgetDefinition,
} from './widgets/widget-def';
import { NameMap } from './utils/macro-names';
import { checkVariableName } from './utils/namespace';
import {
  htmlExecutableSources,
  macroCalls,
  passagePieces,
  pairMarkup,
  widgetDefinitions,
  tokenizeMarkupTolerant,
  type MarkupPassage,
  type ToolingMacro,
} from './tooling';
import type { HtmlExecutableUnknown } from './html-executable-sources';
import { pieceOffset, type PieceBase, type TextPiece } from './code-check';
import { parseDeclarations, type FieldSchema } from './story-variables';
import { SCOPE_SIGILS, type Token } from './markup/tokens';

export interface StoryCodeEffectsSource extends CodeEffectsSource, PieceBase {
  /** Absent for additional sources supplied by the caller. */
  passage?: string;
}

export interface StoryCodeEffectsUnknown {
  passage: string;
  start: number;
  end: number;
  reason:
    | HtmlExecutableUnknown['reason']
    | 'widget-definition'
    | 'macro-definition'
    | 'markup'
    | 'syntax';
}

export interface StoryCodeEffectsOptions {
  macros?: Iterable<ToolingMacro>;
  /** All other executable JavaScript, including external files. */
  sources?: readonly CodeEffectsSource[];
}

export interface StoryCodeEffects {
  sources: StoryCodeEffectsSource[];
  /** One result per source, with offsets into that source's code. */
  effects: CodeEffects[];
  /** Any entry invalidates whole-story shape conclusions. */
  unknown: StoryCodeEffectsUnknown[];
}

/**
 * Extract passage/HTML/widget code and retain known primitive widget parameters.
 * All call sites and other executable sources must be supplied. Unknown local
 * values, aliases, writes and calls retain the batch analyzer's conservative rules.
 */
export function analyzeStoryCodeEffects(
  passages: Iterable<MarkupPassage>,
  bindings: CodeShapeBindings,
  options: StoryCodeEffectsOptions = {},
): StoryCodeEffects {
  const list = [...passages];
  const macros = [...(options.macros ?? [])];
  const unknown: StoryCodeEffectsUnknown[] = [];
  // Preserve source identity even when a workspace has duplicate passage names.
  const definitions = list.map((passage) =>
    widgetDefinitions([passage], macros),
  );
  const valid = definitions.flat().filter((definition) => {
    try {
      checkWidgetHolds(definition);
      for (const param of widgetInvocation(definition).params)
        checkVariableName(param.slice(1), param);
      return true;
    } catch {
      unknown.push({
        passage: definition.passage,
        start: definition.start,
        end: definition.end,
        reason: 'widget-definition',
      });
      return false;
    }
  });
  const effective = effectiveWidgetDefinitions(valid);
  const selected = new Set(effective);
  const metadata: ToolingMacro[] = [
    ...macros,
    ...effective.map((widget) => ({
      name: widget.name,
      block: widget.block,
      subMacros: [],
      widget,
    })),
  ];
  const widgets = new NameMap(
    effective.map((definition) => [definition.name, definition]),
  );
  const knownMacros = new NameMap(metadata.map((macro) => [macro.name, macro]));
  const scopes = new Map<WidgetDefinition, CodeEffectsScope>();
  effective.forEach((definition, index) =>
    scopes.set(definition, {
      id: `widget:${index}`,
      locals: new Map(),
    }),
  );
  const sources: StoryCodeEffectsSource[] = (options.sources ?? []).map(
    (source) => ({ ...source, offset: 0 }),
  );
  const calls: {
    widget: WidgetDefinition;
    args: string[];
    scope?: CodeEffectsScope;
  }[] = [];
  const blocked = new Set<CodeEffectsScope>();
  const add = (source: StoryCodeEffectsSource, scope?: CodeEffectsScope) => {
    sources.push({ ...source, ...(scope && { scope }) });
  };
  for (const [index, passage] of list.entries()) {
    if (passage.tags?.includes('stylesheet')) continue;
    if (['StoryVariables', 'StoryTransients'].includes(passage.name)) {
      const parsed = parseDeclarations(
        passage.content,
        passage.name === 'StoryTransients' ? '%' : '$',
      );
      for (const declaration of parsed.declarations)
        add({
          code: passage.content.slice(
            declaration.valueStart,
            declaration.valueEnd,
          ),
          goal: 'expression',
          offset: declaration.valueStart,
          passage: passage.name,
        });
      for (const error of parsed.errors)
        unknown.push({
          passage: passage.name,
          start: error.offset,
          end: error.end,
          reason: 'syntax',
        });
      continue;
    }
    if (passage.name === 'SaveTitle' || passage.tags?.includes('script')) {
      add({
        code: passage.content,
        goal: 'statements',
        offset: 0,
        passage: passage.name,
      });
      continue;
    }
    const defs = definitions[index]!;
    const ownerAt = (offset: number) =>
      defs
        .filter(
          (definition) =>
            definition.end <= offset &&
            offset < (definition.closeStart ?? passage.content.length),
        )
        .sort((a, b) => b.start - a.start)[0];
    const active = (offset: number) => {
      const owner = ownerAt(offset);
      return !owner || selected.has(owner);
    };
    const scopeAt = (offset: number) => {
      const owner = ownerAt(offset);
      return owner && scopes.get(owner);
    };
    const pieces = passagePieces(passage.content, metadata);
    const regions = pieces.filter(
      (piece): piece is TextPiece => piece.kind === 'text',
    );
    const mapArgument = (code: string, offset: number) => {
      for (const region of [...regions].reverse()) {
        const index =
          region.sourceOffsets?.indexOf(offset) ?? offset - region.offset;
        if (index < 0 || region.text.slice(index, index + code.length) !== code)
          continue;
        return {
          offset,
          sourceOffsets: Array.from({ length: code.length + 1 }, (_, i) =>
            pieceOffset(region, index + i),
          ),
        };
      }
      return { offset };
    };
    const markup = tokenizeMarkupTolerant(passage.content, {
      macros: metadata,
    });
    // The flat definition scanner also finds declarations that are only
    // registered conditionally or while another widget renders. Their final
    // replacement cannot establish a complete effect conclusion.
    const paired = pairMarkup(markup.tokens, { macros: metadata });
    for (const error of paired.errors)
      unknown.push({
        passage: passage.name,
        start: error.start,
        end: error.end,
        reason: 'markup',
      });
    const topLevel = new Set(paired.nodes.map((node) => node.token.start));
    for (const definition of defs)
      if (!topLevel.has(definition.start))
        unknown.push({
          passage: passage.name,
          start: definition.start,
          end: definition.end,
          reason: 'widget-definition',
        });
    const displays = (tokens: readonly Token[]) => {
      for (const token of tokens) {
        if (token.type !== 'variable' || !active(token.start)) continue;
        const sigil = SCOPE_SIGILS[token.scope];
        const code = sigil + token.name;
        let position: PieceBase = { offset: token.nameStart - 1 };
        for (const region of [...regions].reverse()) {
          const index =
            region.sourceOffsets?.indexOf(token.nameStart) ??
            token.nameStart - region.offset;
          if (
            index < 1 ||
            region.text.slice(index - 1, index + token.name.length) !== code
          )
            continue;
          const sourceOffsets = Array.from(
            { length: code.length + 1 },
            (_, i) => pieceOffset(region, index - 1 + i),
          );
          position = { offset: sourceOffsets[0]!, sourceOffsets };
          break;
        }
        // Display paths use literal dot-separated keys, including numeric
        // indices, rather than JavaScript's member-expression grammar.
        let normalized = '';
        const offsets: number[] = [];
        let at = 0;
        for (const match of code.matchAll(/\.([0-9][\w]*|)(?=\.|$)/g)) {
          for (; at < match.index; at++) {
            offsets.push(pieceOffset(position, at));
            normalized += code[at];
          }
          const replacement = `[${JSON.stringify(match[1])}]`;
          for (let i = 0; i < replacement.length; i++)
            offsets.push(
              pieceOffset(
                position,
                match.index +
                  (i === 0 ? 0 : Math.min(Math.max(i - 1, 1), match[0].length)),
              ),
            );
          normalized += replacement;
          at = match.index + match[0].length;
        }
        for (; at < code.length; at++) {
          offsets.push(pieceOffset(position, at));
          normalized += code[at];
        }
        offsets.push(pieceOffset(position, code.length));
        add(
          {
            code: normalized,
            goal: 'expression',
            ...position,
            ...(normalized !== code && { sourceOffsets: offsets }),
            passage: passage.name,
          },
          scopeAt(token.start),
        );
      }
    };
    displays(markup.tokens);
    for (const error of markup.errors)
      unknown.push({
        passage: passage.name,
        start: error.offset,
        end: error.end,
        reason: 'markup',
      });
    for (const piece of pieces) {
      if (!active(piece.offset)) continue;
      if (piece.kind === 'code')
        add({ ...piece, passage: passage.name }, scopeAt(piece.offset));
      if (piece.kind === 'text') displays(piece.tokens);
      if (
        piece.kind === 'argument-error' ||
        (piece.kind === 'text' && piece.errors?.length)
      )
        unknown.push({
          passage: passage.name,
          start: piece.offset,
          end: piece.offset,
          reason: 'markup',
        });
    }
    const html = htmlExecutableSources(passage.content, { macros: metadata });
    for (const source of html.sources) {
      if (active(source.offset))
        add({ ...source, passage: passage.name }, scopeAt(source.offset));
    }
    for (const entry of html.unknown) {
      if (active(entry.start))
        unknown.push({ ...entry, passage: passage.name });
    }
    for (const { token, kind } of macroCalls(passage.content, metadata)) {
      if (kind !== 'invocation' || !active(token.start)) continue;
      const scope = scopeAt(token.start);
      const widget = widgets.get(token.name);
      const macro = knownMacros.get(token.name);
      if (!widget) {
        // Body/input bindings may shadow a parameter without a JavaScript write.
        // Their lifetime and values are deliberately left unknown here.
        if (
          scope &&
          (macro?.storeVar ||
            macro?.parameters?.some((parameter) =>
              ['names', 'variable'].includes(parameter.type),
            ))
        )
          blocked.add(scope);
        const definitionHead = defs.some(
          (definition) => definition.start === token.start,
        );
        if (!macro && !definitionHead)
          unknown.push({
            passage: passage.name,
            start: token.start,
            end: token.end,
            reason: 'macro-definition',
          });
        if (
          macro?.widget ||
          (token.name.toLowerCase() === 'widget' && !definitionHead)
        )
          unknown.push({
            passage: passage.name,
            start: token.start,
            end: token.end,
            reason: 'widget-definition',
          });
        continue;
      }
      const spans = splitArgSpans(token.rawArgs).slice(
        0,
        widgetInvocation(widget).params.length,
      );
      calls.push({
        widget,
        args: spans.map(([start, end]) => token.rawArgs.slice(start, end)),
        scope,
      });
      // Ordinary widget arguments are evaluated even without a holds contract.
      for (const [start, end] of spans) {
        const position = mapArgument(token.rawArgs, token.argsStart);
        const sourceOffsets = position.sourceOffsets?.slice(start, end + 1);
        add(
          {
            code: token.rawArgs.slice(start, end),
            goal: 'expression',
            offset: sourceOffsets?.[0] ?? token.argsStart + start,
            ...(sourceOffsets && { sourceOffsets }),
            passage: passage.name,
          },
          scope,
        );
      }
    }
  }
  const changed = new Map<CodeEffectsScope | undefined, Set<string>>();
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index]!;
    let effects: CodeEffects;
    try {
      effects = analyzeCodeEffects(source.code, source.goal);
    } catch (error) {
      if (!(error instanceof CodeSyntaxError) || source.passage === undefined)
        throw error;
      unknown.push({
        passage: source.passage,
        start: source.offset,
        end:
          source.sourceOffsets?.[source.code.length] ??
          source.offset + source.code.length,
        reason: 'syntax',
      });
      sources.splice(index--, 1);
      continue;
    }
    for (const { target } of effects.mutations) {
      if (!target) continue;
      const scope = target.sigil === '@' ? source.scope : undefined;
      const names = changed.get(scope) ?? new Set();
      names.add(target.sigil + target.name);
      changed.set(scope, names);
    }
  }
  const primitiveTypes = new Set(['string', 'number', 'boolean', 'null']);
  const argumentShape = (
    code: string,
    scope?: CodeEffectsScope,
  ): FieldSchema | undefined => {
    const literal = staticLiteral(code);
    if (literal && 'shape' in literal && primitiveTypes.has(literal.shape.type))
      return literal.shape;
    let ref;
    try {
      ref = parseReferencePath(code);
    } catch (error) {
      if (error instanceof CodeSyntaxError) return;
      throw error;
    }
    if (!ref || ref.nested || changed.get(undefined)?.has(ref.sigil + ref.name))
      return;
    if (ref.sigil === '@') {
      if (
        !scope ||
        blocked.has(scope) ||
        changed.get(scope)?.has('@' + ref.name)
      )
        return;
      return scope.locals.get(ref.name);
    }
    const schema = bindings[ref.sigil]?.get(ref.name);
    return schema && primitiveTypes.has(schema.type) ? schema : undefined;
  };
  const incoming = new Map<WidgetDefinition, typeof calls>();
  const dependents = new Map<CodeEffectsScope, Set<WidgetDefinition>>();
  for (const call of calls) {
    const entries = incoming.get(call.widget) ?? [];
    entries.push(call);
    incoming.set(call.widget, entries);
    if (call.scope) {
      const targets = dependents.get(call.scope) ?? new Set();
      targets.add(call.widget);
      dependents.set(call.scope, targets);
    }
  }
  // Unknown initially. Revisit only callers' dependents when a primitive fact
  // is established; recursive/unknown inputs remain unknown. Index incoming
  // calls once so a reverse-ordered chain does not rescan the whole graph.
  const pending = [...effective];
  const queued = new Set(pending);
  for (let index = 0; index < pending.length; index++) {
    const widget = pending[index]!;
    queued.delete(widget);
    const scope = scopes.get(widget)!;
    if (blocked.has(scope)) continue;
    const entries = incoming.get(widget) ?? [];
    const locals = new Map<string, FieldSchema | undefined>();
    let updated = false;
    widgetInvocation(widget).params.forEach((param, index) => {
      const shapes = entries.map((call) =>
        call.args[index] === undefined
          ? undefined
          : argumentShape(call.args[index]!, call.scope),
      );
      const first = shapes[0];
      const shape =
        first && shapes.every((shape) => shape?.type === first.type)
          ? first
          : undefined;
      locals.set(param.slice(1), shape);
      if (scope.locals.get(param.slice(1))?.type !== shape?.type)
        updated = true;
    });
    scope.locals = locals;
    if (updated)
      for (const target of dependents.get(scope) ?? []) {
        if (queued.has(target)) continue;
        queued.add(target);
        pending.push(target);
      }
  }
  return {
    sources,
    effects: analyzeCodeEffectsBatch(sources, bindings),
    unknown,
  };
}
