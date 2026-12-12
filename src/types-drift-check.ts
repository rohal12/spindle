/**
 * Compile-time check: the hand-written published types (types/*.d.ts) must
 * stay in sync with the source they describe. If this file fails to
 * compile, the published types have drifted from the implementation.
 *
 * Run: npx tsc --noEmit
 */
import type {
  NavigationKind as SourceNavigationKind,
  StoryAPI as SourceAPI,
} from './story-api';
import type {
  StoryEvent as SourceStoryEvent,
  StoryEventCallback as SourceStoryEventCallback,
} from './event-emitter';
import type { parseStoryVariables as SourceParse } from './story-variables';
import type {
  MacroContext as SourceMacroContext,
  MacroDefinition as SourceMacroDefinition,
} from './define-macro';
import type { MacroProps as SourceMacroProps } from './registry';
import type { ASTNode as SourceASTNode } from './markup/ast';
import type { bootStory as SourceBootStory } from './headless';
import type {
  StoryAPI as PublishedAPI,
  NavigationKind as PublishedNavigationKind,
  StoryEvent as PublishedStoryEvent,
  StoryEventCallback as PublishedStoryEventCallback,
  MacroContext as PublishedMacroContext,
  MacroDefinition as PublishedMacroDefinition,
  MacroProps as PublishedMacroProps,
  ASTNode as PublishedASTNode,
} from '../types/index';
import type {
  parseStoryVariables as PublishedParse,
  formatDiagnostic as PublishedFormatDiagnostic,
  MarkupDiagnostic as PublishedMarkupDiagnostic,
  MarkupPassage as PublishedMarkupPassage,
  validateMarkup as PublishedValidateMarkup,
} from '../types/tooling';
import type {
  formatDiagnostic as SourceFormatDiagnostic,
  MarkupDiagnostic as SourceMarkupDiagnostic,
  MarkupPassage as SourceMarkupPassage,
  validateStoryMarkup as SourceValidateStoryMarkup,
} from './tooling';
import type { bootStory as PublishedBootStory } from '../types/headless';
import type * as SourceTooling from './tooling';
import type * as PublishedTooling from '../types/tooling';
import type * as SourceHeadless from './headless';
import type * as PublishedHeadless from '../types/headless';
import type * as SourcePlay from './play/index';
import type * as PublishedPlay from '../types/play';

/** What the source declares, by published name. */
interface Source {
  StoryAPI: SourceAPI;
  // Tooling entry point (`@rohal12/spindle/tooling`): the parser that
  // dist/pkg/tooling.js re-exports.
  parseStoryVariables: typeof SourceParse;
  // Its markup validator (pkg/tooling.js binds validateStoryMarkup to the
  // macro metadata, so validateMarkup itself takes only the passages).
  MarkupPassage: SourceMarkupPassage;
  MarkupDiagnostic: SourceMarkupDiagnostic;
  formatDiagnostic: typeof SourceFormatDiagnostic;
  // Custom macro API: the MacroContext/MacroDefinition defineMacro()
  // actually passes and accepts.
  MacroContext: SourceMacroContext;
  MacroDefinition: SourceMacroDefinition;
  MacroProps: SourceMacroProps;
  ASTNode: SourceASTNode;
  // Headless entry point (`@rohal12/spindle/headless`).
  bootStory: typeof SourceBootStory;
}

/** What types/index.d.ts, tooling.d.ts and headless.d.ts publish. */
interface Published {
  StoryAPI: PublishedAPI;
  parseStoryVariables: typeof PublishedParse;
  MarkupPassage: PublishedMarkupPassage;
  MarkupDiagnostic: PublishedMarkupDiagnostic;
  formatDiagnostic: typeof PublishedFormatDiagnostic;
  MacroContext: PublishedMacroContext;
  MacroDefinition: PublishedMacroDefinition;
  MacroProps: PublishedMacroProps;
  ASTNode: PublishedASTNode;
  bootStory: typeof PublishedBootStory;
}

// Both directions — if either fails, the types have drifted.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _sourceToPublished: Published = {} as Source;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _publishedToSource: Source = {} as Published;

/** `true` if `A` and `B` are assignable to each other, else `false`. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** Also catch missing optional fields, which mutual assignability allows. */
type SameShape<A, B> = Same<A, B> extends true ? Same<keyof A, keyof B> : false;

// The rest of the tooling entry point: what it parses and returns (tokens,
// pieces, pairing, declarations) and the stateless checks. Each must be the
// same type in the source and in types/tooling.d.ts, or `false` here is no
// `true`.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type AssertTrue<T extends readonly true[]> = T;
type ToolingChecks = [
  Same<
    typeof SourceTooling.parseBoundVariable,
    typeof PublishedTooling.parseBoundVariable
  >,
  SameShape<SourceTooling.BoundVariable, PublishedTooling.BoundVariable>,
  SameShape<
    SourceTooling.VariableReference,
    PublishedTooling.VariableReference
  >,
  Same<typeof SourceTooling.parseCode, typeof PublishedTooling.parseCode>,
  Same<
    typeof SourceTooling.analyzeCodeEffects,
    typeof PublishedTooling.analyzeCodeEffects
  >,
  SameShape<SourceTooling.CodeEffects, PublishedTooling.CodeEffects>,
  SameShape<SourceTooling.CodeMutation, PublishedTooling.CodeMutation>,
  SameShape<
    SourceTooling.CodeShapeUncertainty,
    PublishedTooling.CodeShapeUncertainty
  >,
  Same<
    typeof SourceTooling.macroArgumentSpans,
    typeof PublishedTooling.macroArgumentSpans
  >,
  Same<
    typeof SourceTooling.effectiveWidgetDefinitions,
    typeof PublishedTooling.effectiveWidgetDefinitions
  >,
  SameShape<SourceTooling.WidgetDefinition, PublishedTooling.WidgetDefinition>,
  Same<SourceTooling.MarkupError, PublishedTooling.MarkupError>,
  Same<SourceTooling.Token, PublishedTooling.Token>,
  Same<SourceTooling.Piece, PublishedTooling.Piece>,
  Same<SourceTooling.PairedNode, PublishedTooling.PairedNode>,
  Same<SourceTooling.PairingError, PublishedTooling.PairingError>,
  Same<SourceTooling.Declaration, PublishedTooling.Declaration>,
  Same<SourceTooling.DeclarationError, PublishedTooling.DeclarationError>,
  SameShape<SourceTooling.ToolingMacro, PublishedTooling.ToolingMacro>,
  Same<typeof SourceTooling.pairMarkup, typeof PublishedTooling.pairMarkup>,
  Same<
    typeof SourceTooling.passagePieces,
    typeof PublishedTooling.passagePieces
  >,
  Same<
    typeof SourceTooling.parseDeclarations,
    typeof PublishedTooling.parseDeclarations
  >,
  Same<
    typeof SourceTooling.validateStoryMarkup,
    typeof PublishedTooling.validateStoryMarkup
  >,
  Same<
    typeof SourceTooling.collectStoryPassageReferences,
    typeof PublishedTooling.collectStoryPassageReferences
  >,
  Same<
    typeof SourceTooling.variableReferences,
    typeof PublishedTooling.variableReferences
  >,
  Same<SourceTooling.DiscoveredMacro, PublishedTooling.DiscoveredMacro>,
  Same<
    typeof SourceTooling.discoverMacros,
    typeof PublishedTooling.discoverMacros
  >,
  Same<
    SourceTooling.ValidateMarkupOptions,
    PublishedTooling.ValidateMarkupOptions
  >,
  Same<SourceTooling.PrettierLike, PublishedTooling.PrettierLike>,
  Same<
    SourceTooling.PassageFormatOptions,
    PublishedTooling.PassageFormatOptions
  >,
  Same<
    typeof SourceTooling.formatPassage,
    typeof PublishedTooling.formatPassage
  >,
];
type _toolingTypes = AssertTrue<ToolingChecks>;

// The story events and what each passes to its callbacks. The `on()` of the
// two StoryAPI types above stay assignable to each other when a callback
// gains or loses an argument, so the arguments are compared here.
type EventChecks = [
  Same<SourceStoryEvent, PublishedStoryEvent>,
  Same<
    { [E in SourceStoryEvent]: Parameters<SourceStoryEventCallback<E>> },
    { [E in PublishedStoryEvent]: Parameters<PublishedStoryEventCallback<E>> }
  >,
  Same<SourceNavigationKind, PublishedNavigationKind>,
];
type _eventTypes = AssertTrue<EventChecks>;

// A typical custom macro written against the published types must type-check,
// and misuse of the hooks must not (no `any` leaking through).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _exampleMacro: PublishedMacroDefinition = {
  name: 'counter',
  block: true,
  render(props, ctx) {
    const [count, setCount] = ctx.hooks.useState(0);
    const countIsNumber: number = count;
    setCount((n) => n + 1);
    // @ts-expect-error -- state setter is typed by the initial value
    setCount('one');
    const ref = ctx.hooks.useRef<HTMLSpanElement>(null);
    ctx.hooks.useEffect(() => {
      ref.current?.focus();
      return () => undefined;
    }, [count]);
    // @ts-expect-error -- deps must be an array
    ctx.hooks.useEffect(() => undefined, 'count');
    const doubled: number = ctx.hooks.useMemo(() => count * 2, [count]);
    const body = ctx.renderNodes(props.children ?? [], { nobr: true });
    const label: string = ctx.collectText(props.children ?? []);
    return ctx.wrap(
      ctx.h(
        'span',
        { ref, class: ctx.cls, title: label },
        body,
        countIsNumber,
        doubled,
      ),
    );
  },
};

// pkg/tooling.js's validateMarkup is validateStoryMarkup bound to the macro
// metadata.
declare const validateStoryMarkup: typeof SourceValidateStoryMarkup;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _validateMarkup: typeof PublishedValidateMarkup = (passages, options) =>
  validateStoryMarkup(passages, [], options);

// The rest of the headless entry point, and the play entry point
// (`@rohal12/spindle/play`): each must be the same type in the source and in
// types/headless.d.ts or types/play.d.ts.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _headlessAndPlayTypes: [
  Same<typeof SourceHeadless.gotoError, typeof PublishedHeadless.gotoError>,
  Same<
    typeof SourceHeadless.storyVariables,
    typeof PublishedHeadless.storyVariables
  >,
  Same<
    typeof SourceHeadless.createTranscript,
    typeof PublishedHeadless.createTranscript
  >,
  Same<SourceHeadless.BootStoryOptions, PublishedHeadless.BootStoryOptions>,
  Same<SourceHeadless.Transcript, PublishedHeadless.Transcript>,
  Same<SourceHeadless.TranscriptEntry, PublishedHeadless.TranscriptEntry>,
  Same<SourceHeadless.TranscriptOptions, PublishedHeadless.TranscriptOptions>,
  Same<typeof SourcePlay.openPlaySession, typeof PublishedPlay.openPlaySession>,
  Same<
    typeof SourcePlay.resolveStoryHtml,
    typeof PublishedPlay.resolveStoryHtml
  >,
  Same<SourcePlay.PlaySession, PublishedPlay.PlaySession>,
  Same<SourcePlay.PlaySessionOptions, PublishedPlay.PlaySessionOptions>,
  Same<SourcePlay.StoryInput, PublishedPlay.StoryInput>,
  Same<SourcePlay.ResolvedStory, PublishedPlay.ResolvedStory>,
  Same<SourcePlay.Observation, PublishedPlay.Observation>,
  Same<SourcePlay.ObservedAction, PublishedPlay.ObservedAction>,
  Same<SourcePlay.TranscriptEntry, PublishedPlay.TranscriptEntry>,
  Same<SourcePlay.TranscriptOptions, PublishedPlay.TranscriptOptions>,
] = [
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
];

const _htmlExecutableFunction: Same<
  typeof SourceTooling.htmlExecutableSources,
  typeof PublishedTooling.htmlExecutableSources
> = true;
const _htmlExecutableSource: SameShape<
  SourceTooling.HtmlExecutableSource,
  PublishedTooling.HtmlExecutableSource
> = true;
const _htmlExecutableUnknown: SameShape<
  SourceTooling.HtmlExecutableUnknown,
  PublishedTooling.HtmlExecutableUnknown
> = true;
const _htmlExecutableSources: SameShape<
  SourceTooling.HtmlExecutableSources,
  PublishedTooling.HtmlExecutableSources
> = true;

// Scope-aware story effects (#855).
type StoryCodeEffectsChecks = AssertTrue<
  [
    Same<
      typeof SourceTooling.analyzeStoryCodeEffects,
      typeof PublishedTooling.analyzeStoryCodeEffects
    >,
    SameShape<
      SourceTooling.CodeEffectsScope,
      PublishedTooling.CodeEffectsScope
    >,
    SameShape<
      SourceTooling.CodeEffectsSource,
      PublishedTooling.CodeEffectsSource
    >,
    SameShape<
      SourceTooling.StoryCodeEffects,
      PublishedTooling.StoryCodeEffects
    >,
    SameShape<
      SourceTooling.StoryCodeEffectsSource,
      PublishedTooling.StoryCodeEffectsSource
    >,
    SameShape<
      SourceTooling.StoryCodeEffectsOptions,
      PublishedTooling.StoryCodeEffectsOptions
    >,
    SameShape<
      SourceTooling.StoryCodeEffectsUnknown,
      PublishedTooling.StoryCodeEffectsUnknown
    >,
  ]
>;
