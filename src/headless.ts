/**
 * Node entry point (`@rohal12/spindle/headless`): boot a compiled story in
 * the DOM the caller provides (a vitest `happy-dom`/`jsdom` environment, or
 * a global registrator), so the automation API works without a browser.
 *
 * DOM shims don't execute the story format's `<script type="module">`, so
 * loading the compiled HTML alone never starts Spindle. This entry runs the
 * same boot sequence directly.
 */
import { constants, runInThisContext } from 'node:vm';
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import { MessageChannel } from 'node:worker_threads';
import { boot } from './index';
import { parseStoryData } from './parser';
import { readOnlyValue } from './execute-mutation';
import { deepClone } from './structural';
import { isSpecialPassage, useStoryStore } from './store';
import { noPassageError, specialPassageError } from './runtime-errors';
import type { StoryAPI } from './story-api';
import type { Observation } from './observe/observe';
import type {
  HTMLElement as HappyDomElement,
  HTMLLinkElement as HappyDomLink,
  CSSStyleSheet as HappyDomStyleSheet,
  Window as HappyDomWindow,
} from 'happy-dom';
import type HappyDomMediaQueryParser from 'happy-dom/lib/match-media/MediaQueryParser.js';
import { isJavaScriptType } from './utils/script-type';
import { errorMessage } from './utils/error-message';
import { orderedEventHandler } from './utils/headless-event-listeners';
import {
  cascadeStylesheets,
  setHeadlessStylesheetCollector,
} from './utils/cascade-stylesheets';
import {
  expandStylesheetImports,
  interceptStylesheetImports,
  installHeadlessCSSSupports,
  installHeadlessMediaQueries,
  installHeadlessWhiteSpaceCascade,
  stylesheetMediaMatches,
  stylesheetSupportsMatches,
  updateRuleDeclarations,
} from './headless-css';
import { readHeadAsset } from './headless-assets';
import { installHappyDomFormReset } from './headless-form-reset';
import { loadOptional } from './play/optional';
import { watchShadowFormResets } from './components/macros/input-macro';
import {
  attachedShadowRoot,
  watchShadowAttachments,
} from './utils/shadow-attachments';
import {
  watchStylesheetRuleChanges,
  type RuleChangeListener,
} from './utils/stylesheet-rule-changes';

export interface BootStoryOptions {
  /**
   * A compiled story: a full HTML file produced by Twine/twee-ts with the
   * Spindle format, or any HTML containing its `<tw-storydata>` element.
   */
  html: string;
  /**
   * Keep passage transitions. Default `false`: the default transition is set
   * to `none` before boot, because headless runs have nothing to animate and
   * `fade-through` delays mounting the next passage (and its actions) by its
   * duration. Passage `[transition:…]` tags and the story's own
   * `Story.setTransition()` calls still apply.
   */
  transitions?: boolean;
}

let booted = false;

/** Load a module graph, then let evaluation run until it completes or yields. */
async function startHeadModule(
  url: string,
  onError: (error: unknown) => void,
  external?: HTMLScriptElement,
  prepare?: () => Promise<void>,
): Promise<void> {
  const key = `spindle-module-${randomUUID()}`;
  const globals = globalThis as unknown as Record<string, unknown>;
  let linked = false;
  const started = new Promise<void>((resolve) => {
    globals[key] = () => {
      linked = true;
      resolve();
    };
  });
  const marker = `data:text/javascript,${encodeURIComponent(`globalThis[${JSON.stringify(key)}]();`)}`;
  // All static dependencies are loaded and linked before evaluation starts.
  // The first dependency signals that point even when the author's graph is
  // suspended in a dependency's top-level await. A wrapper leaves authored
  // module identity, cycles, relative imports and import.meta.url intact.
  const wrapper = `data:text/javascript,${encodeURIComponent(`import ${JSON.stringify(marker)}; import ${JSON.stringify(url)};`)}`;
  try {
    if (prepare) await prepare();
    const evaluation = import(/* @vite-ignore */ wrapper);
    void evaluation.catch(onError);
    await Promise.race([started, evaluation]);
    // Drain synchronous evaluation and its microtasks before the next script.
    // Completion of a top-level await is not a prerequisite for story boot.
    await Promise.race([
      evaluation,
      new Promise<void>((resolve) => setImmediate(resolve)),
    ]);
  } finally {
    delete globals[key];
    // A loaded module can still be evaluating a top-level await, or throw
    // during evaluation. Load reports that its graph was ready to execute.
    external?.dispatchEvent(new Event(linked ? 'load' : 'error'));
  }
}

type ModuleUpdate =
  | { url: string; inline?: { source: string; base: string } }
  | { importMap: string; base: string }
  | { prepare: string };

function registerHeadModuleHooks(): (update: ModuleUpdate) => Promise<void> {
  // The package build copies the Node hook beside this entry point.
  const hooksFile = './headless-module-hooks.js';
  const url = new URL(hooksFile, import.meta.url);
  // Each registration needs its own module state in the loader thread.
  url.searchParams.set('instance', randomUUID());
  const { port1, port2 } = new MessageChannel();
  register(url, { data: port2, transferList: [port2] });
  return (update) =>
    new Promise((resolve, reject) => {
      const reply = new MessageChannel();
      reply.port1.once('message', (error: unknown) => {
        reply.port1.close();
        if (error) reject(error);
        else resolve();
      });
      port1.postMessage({ update, reply: reply.port2 }, [reply.port2]);
    });
}

const resourceHandlers = new WeakSet<HTMLElement>();

function compileEventHandler(name: string, source: string, base: string) {
  try {
    return runInThisContext(`(function ${name}(event) {\n${source}\n})`, {
      filename: base,
      importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }) as (event: Event) => unknown;
  } catch (error) {
    window.dispatchEvent(
      new ErrorEvent('error', { error, message: errorMessage(error) }),
    );
    return null;
  }
}

/** Compile content attributes in the same realm as the authored head code. */
function installResourceHandlers(
  element: HTMLScriptElement | HTMLLinkElement,
  base: string,
): boolean {
  if (happyDomSettings()?.enableJavaScriptEvaluation !== false) return false;
  if (resourceHandlers.has(element)) return false;
  resourceHandlers.add(element);
  for (const name of ['onload', 'onerror'] as const) {
    // Scripts may already have assigned an IDL handler to a dynamic link.
    let handler: unknown = element[name];
    let source = handler ? element.getAttribute(name) : undefined;
    Object.defineProperty(element, name, {
      configurable: true,
      get() {
        const attribute = element.getAttribute(name);
        if (source !== attribute) {
          source = attribute;
          handler =
            source === null
              ? null
              : (compileEventHandler(name, source, base)?.bind(element) ??
                null);
        }
        return handler;
      },
      set(value: unknown) {
        source = element.getAttribute(name);
        handler = typeof value === 'function' ? value : null;
      },
    });
  }
  return true;
}

/** Happy DOM calls IDL handlers after all listeners. Give load its own slot. */
function orderWindowLoadHandler(
  view: HappyDomWindow,
  body: HappyDomElement,
  symbols: typeof import('happy-dom').PropertySymbol,
): void {
  // Suppress Happy DOM's IDL dispatch on both targets. The body's accessor
  // reflects the window handler, which runs only on the window.
  const existing = window.onload;
  const ignoreLoad = () => {};
  view[symbols.propertyEventListeners].set('onload', ignoreLoad);
  body[symbols.propertyEventListeners].set('onload', ignoreLoad);
  Object.defineProperty(window, 'onload', orderedEventHandler(window, 'load'));
  window.onload = existing;
  // A body's load handler reflects the window slot even without an attribute.
  Object.defineProperty(body, 'onload', {
    configurable: true,
    get: () => window.onload,
    set: (handler: Window['onload']) => {
      window.onload = handler;
    },
  });

  const onSetAttribute = body[symbols.onSetAttribute];
  body[symbols.onSetAttribute] = (attribute, replaced) => {
    onSetAttribute.call(body, attribute, replaced);
    if (attribute.name === 'onload' && !attribute.namespaceURI) {
      body[symbols.propertyEventListeners].set('onload', ignoreLoad);
      window.onload = compileEventHandler(
        'onload',
        attribute.value ?? '',
        document.baseURI,
      );
    }
  };
  const onRemoveAttribute = body[symbols.onRemoveAttribute];
  body[symbols.onRemoveAttribute] = (attribute) => {
    onRemoveAttribute.call(body, attribute);
    if (attribute.name === 'onload' && !attribute.namespaceURI) {
      body[symbols.propertyEventListeners].set('onload', ignoreLoad);
      window.onload = null;
    }
  };
}

function happyDomSettings() {
  return (document.defaultView as unknown as HappyDomWindow | null)?.happyDOM
    ?.settings;
}

/** Happy DOM starts link loads even in DOMParser documents; defer them. */
function withoutStylesheetLoading<T>(install: () => T): T {
  const settings = happyDomSettings();
  if (!settings) return install();
  const { disableCSSFileLoading, handleDisabledFileLoadingAsSuccess } =
    settings;
  settings.disableCSSFileLoading = true;
  settings.handleDisabledFileLoadingAsSuccess = true;
  try {
    return install();
  } finally {
    settings.disableCSSFileLoading = disableCSSFileLoading;
    settings.handleDisabledFileLoadingAsSuccess =
      handleDisabledFileLoadingAsSuccess;
  }
}

function isCSSStylesheet(element: Element): boolean {
  const inline = element.localName === 'style';
  const authoredType = (element.getAttribute('type') ?? '').toLowerCase();
  const type = inline ? authoredType : authoredType.split(';')[0]!.trim();
  return !type || type === 'text/css';
}

const stylesheetDocuments = new WeakSet<Document>();
const refreshDocumentStylesheets = new WeakMap<Document, () => void>();

function stylesheetApplies(element: Element): boolean {
  const inline = element.localName === 'style';
  const disabled = inline
    ? (element as HTMLStyleElement).disabled
    : element.hasAttribute('disabled');
  return (
    isCSSStylesheet(element) &&
    !disabled &&
    stylesheetMediaMatches(
      element.ownerDocument,
      element.getAttribute('media') ?? '',
    )
  );
}

function isStylesheetLink(link: Element): boolean {
  const rel = (link.getAttribute('rel') ?? '')
    .toLowerCase()
    .split(/[\t\n\f\r ]+/);
  return rel.includes('stylesheet') && !rel.includes('alternate');
}

let installStylesheetLookup:
  Promise<typeof HappyDomMediaQueryParser> | undefined;

function collectStylesheets(
  root: Document | ShadowRoot,
  activeOnly: boolean,
): CSSStyleSheet[] {
  const sheets = [];
  for (const element of root.querySelectorAll<
    HTMLStyleElement | HTMLLinkElement
  >('style, link[href]')) {
    if (element.localName === 'link' && !isStylesheetLink(element)) continue;
    if (activeOnly ? !stylesheetApplies(element) : !isCSSStylesheet(element))
      continue;
    const sheet = element.sheet;
    if (sheet && (!activeOnly || !sheet.disabled)) sheets.push(sheet);
  }
  return sheets;
}

/** Apply media and disabled filtering only when computing the cascade. */
async function honorStylesheetCascade(
  doc: Document,
  view: Window & typeof globalThis,
  userAgentStylesheet?: HappyDomStyleSheet,
): Promise<void> {
  if (stylesheetDocuments.has(doc)) return;
  // Happy DOM's private collector uses an exact rel selector and doesn't
  // check media. Override it only for booted story documents.
  installStylesheetLookup ??= (async () => {
    const computedStyleModule =
      'happy-dom/lib/css/declaration/computed-style/CSSComputedStyle.js';
    const mediaQueryModule = 'happy-dom/lib/match-media/MediaQueryParser.js';
    const [{ default: computedStyle }, { default: mediaQueryParser }] =
      await Promise.all([
        import(/* @vite-ignore */ computedStyleModule) as Promise<{
          default: {
            prototype: {
              getComputedStyle(): unknown;
              getStyleSheets(
                root: Document | ShadowRoot | null,
              ): CSSStyleSheet[];
              element: Element;
              parseCSSRules(options: { cssRules: CSSRule[] }): void;
            };
          };
        }>,
        import(/* @vite-ignore */ mediaQueryModule) as Promise<{
          default: typeof HappyDomMediaQueryParser;
        }>,
      ]);
    const native = computedStyle.prototype.getStyleSheets;
    computedStyle.prototype.getStyleSheets = function (root) {
      if (
        root &&
        stylesheetDocuments.has(root.ownerDocument ?? (root as Document))
      )
        return cascadeStylesheets(root);
      return native.call(this, root);
    };
    // Happy DOM's rule evaluator requires every alternative to match.
    // Expand matching media and supports groups in place, keeping sibling order
    // and leaving the authored rules exposed through the CSSOM.
    const parseRules = computedStyle.prototype.parseCSSRules;
    computedStyle.prototype.parseCSSRules = function (options) {
      const doc = this.element.ownerDocument;
      const MediaRule = doc.defaultView?.CSSMediaRule;
      const SupportsRule = doc.defaultView?.CSSSupportsRule;
      if (!stylesheetDocuments.has(doc)) return parseRules.call(this, options);
      const matchingRules = (rules: CSSRule[]): CSSRule[] =>
        rules.flatMap((rule) => {
          if (MediaRule && rule instanceof MediaRule)
            return stylesheetMediaMatches(doc, rule.conditionText)
              ? matchingRules(Array.from(rule.cssRules))
              : [];
          if (SupportsRule && rule instanceof SupportsRule)
            return stylesheetSupportsMatches(doc, rule.conditionText)
              ? matchingRules(Array.from(rule.cssRules))
              : [];
          return [rule];
        });
      parseRules.call(this, {
        ...options,
        cssRules: matchingRules(options.cssRules),
      });
    };
    await installHeadlessWhiteSpaceCascade(computedStyle.prototype, (element) =>
      stylesheetDocuments.has(element.ownerDocument),
    );
    return mediaQueryParser;
  })();
  const parser = await installStylesheetLookup;
  if (stylesheetDocuments.has(doc)) return;
  Object.defineProperty(doc, 'styleSheets', {
    configurable: true,
    get: () => collectStylesheets(doc, false),
  });
  setHeadlessStylesheetCollector(doc, (root) => {
    const sheets = collectStylesheets(root, true);
    if (userAgentStylesheet)
      sheets.unshift(userAgentStylesheet as unknown as CSSStyleSheet);
    return sheets;
  });
  installHeadlessMediaQueries(doc, view, parser);
  stylesheetDocuments.add(doc);
}

const stylesheetAttributes = ['media', 'disabled', 'type'];
const linkSourceAttributes = ['href', 'rel', 'crossorigin'];
const patchedStylesheetPrototypes = new WeakSet<object>();
const watchedSheets = new WeakSet<CSSStyleSheet>();
const stylesheetLinkLoads = new WeakMap<Element, object>();
const privateStylesheetLinks = new WeakSet<Element>();
let invalidateEditedStylesheet: RuleChangeListener | undefined;

function* shadowRoots(tree: ParentNode): Generator<ShadowRoot> {
  const own = tree instanceof Element ? attachedShadowRoot(tree) : null;
  if (own) {
    yield own;
    yield* shadowRoots(own);
  }
  for (const element of tree.querySelectorAll('*')) {
    const root = attachedShadowRoot(element);
    if (root) {
      yield root;
      yield* shadowRoots(root);
    }
  }
}

function honorStylesheetProperties({
  Document: HappyDocument,
  ShadowRoot: HappyShadowRoot,
  PropertySymbol: symbols,
}: typeof import('happy-dom')) {
  const invalidate = (doc: Document) => {
    if (stylesheetDocuments.has(doc))
      (doc as unknown as HappyDomWindow['document'])[
        symbols.clearComputedStyleCache
      ]();
  };
  const watchDisabled = (sheet: CSSStyleSheet, doc: Document) => {
    if (watchedSheets.has(sheet)) return;
    let disabled = sheet.disabled;
    Object.defineProperty(sheet, 'disabled', {
      configurable: true,
      enumerable: true,
      get: () => disabled,
      set(next: boolean) {
        if (disabled === Boolean(next)) return;
        disabled = Boolean(next);
        invalidate(doc);
      },
    });
    watchedSheets.add(sheet);
  };
  for (const prototype of [
    HappyDocument.prototype,
    HappyShadowRoot.prototype,
  ]) {
    if (patchedStylesheetPrototypes.has(prototype)) continue;
    const adopted = Object.getOwnPropertyDescriptor(
      prototype,
      'adoptedStyleSheets',
    )!;
    const read = adopted.get!;
    const write = adopted.set!;
    const lists = new WeakMap<
      typeof prototype,
      {
        sheets: HappyDomStyleSheet[];
        backing: HappyDomStyleSheet[];
        list: HappyDomStyleSheet[];
      }
    >();
    adopted.get = function (this: typeof prototype) {
      const doc = (this.ownerDocument ?? this) as unknown as Document;
      if (!stylesheetDocuments.has(doc)) return read.call(this);
      let state = lists.get(this);
      if (!state || state.backing !== this[symbols.adoptedStyleSheets]) {
        const sheets = this[symbols.adoptedStyleSheets].slice();
        // Keep Happy DOM's validation and observe writes to its backing array.
        const changed = (success: boolean) => {
          if (success) invalidate(doc);
          return success;
        };
        const backing = new Proxy(sheets, {
          set: (target, key, value) => changed(Reflect.set(target, key, value)),
          deleteProperty: (target, key) =>
            changed(Reflect.deleteProperty(target, key)),
          defineProperty: (target, key, descriptor) =>
            changed(Reflect.defineProperty(target, key, descriptor)),
        });
        this[symbols.adoptedStyleSheets] = backing;
        state = { sheets, backing, list: read.call(this) };
        lists.set(this, state);
      }
      state.sheets.forEach((sheet) =>
        watchDisabled(sheet as unknown as CSSStyleSheet, doc),
      );
      return state.list;
    };
    adopted.set = function (
      this: typeof prototype,
      next: HappyDomStyleSheet[],
    ) {
      write.call(this, next);
      const doc = (this.ownerDocument ?? this) as unknown as Document;
      if (!stylesheetDocuments.has(doc)) return;
      const sheets = this[symbols.adoptedStyleSheets].slice();
      const state = lists.get(this);
      if (state) {
        // Assignment replaces the contents of the list held by callers.
        state.sheets.length = 0;
        for (const sheet of sheets) state.sheets.push(sheet);
        this[symbols.adoptedStyleSheets] = state.backing;
      } else {
        this[symbols.adoptedStyleSheets] = sheets;
      }
    };
    Object.defineProperty(prototype, 'adoptedStyleSheets', adopted);
    patchedStylesheetPrototypes.add(prototype);
  }
  // Happy DOM shares some CSSOM prototypes across windows. Resolve the owning
  // document from the edited sheet and register the same callback on each.
  invalidateEditedStylesheet ??= (sheet, change) => {
    const doc = (sheet as unknown as HappyDomStyleSheet)[symbols.window]
      ?.document;
    if (!doc || !stylesheetDocuments.has(doc as unknown as Document)) return;
    // Happy DOM's cascade reads the original declaration text on the rule
    // instead of reading the CSSStyleDeclaration edited by the author.
    const rule = change?.declaration.parentRule as unknown as
      import('happy-dom').CSSStyleRule | undefined;
    if (change && rule && symbols.cssText in rule) {
      const { assignedCssText, declaration, previousCssText } = change;
      const authored = rule[symbols.cssText];
      // The rule initializes its declaration on first read with the raw text.
      if (authored === assignedCssText) return;
      if (typeof assignedCssText === 'string') {
        rule[symbols.cssText] = `${assignedCssText};`;
      } else {
        const current = declaration.cssText;
        rule[symbols.cssText] =
          previousCssText === undefined
            ? current
            : updateRuleDeclarations(authored, previousCssText, current);
      }
    }
    invalidate(doc as unknown as Document);
  };
  watchStylesheetRuleChanges(document.defaultView!, invalidateEditedStylesheet);
  const stylePrototype = Object.getPrototypeOf(document.createElement('style'));
  const linkPrototype = Object.getPrototypeOf(document.createElement('link'));
  if (!patchedStylesheetPrototypes.has(stylePrototype)) {
    const disabled = Object.getOwnPropertyDescriptor(
      stylePrototype,
      'disabled',
    )!;
    Object.defineProperty(stylePrototype, 'disabled', {
      ...disabled,
      set(this: HTMLStyleElement, value: boolean) {
        const wasDisabled = disabled.get!.call(this);
        disabled.set!.call(this, value);
        const doc = this.ownerDocument;
        if (this.isConnected) invalidate(doc);
        if (wasDisabled && !this.disabled && this.isConnected)
          refreshDocumentStylesheets.get(doc)?.();
      },
    });
  }
  // Happy DOM lacks the link property that reflects this boolean attribute.
  if (!Reflect.has(linkPrototype, 'disabled')) {
    Object.defineProperty(linkPrototype, 'disabled', {
      configurable: true,
      get(this: HTMLLinkElement) {
        return this.hasAttribute('disabled');
      },
      set(this: HTMLLinkElement, value: boolean) {
        this.toggleAttribute('disabled', Boolean(value));
      },
    });
  }

  const isManagedLink = (element: Element) => {
    const doc = element.ownerDocument;
    if (!stylesheetDocuments.has(doc) || privateStylesheetLinks.has(element))
      return false;
    // Discovery follows every tracked root, including nested closed roots.
    let root = element.getRootNode();
    while (root instanceof ShadowRoot && attachedShadowRoot(root.host) === root)
      root = root.host.getRootNode();
    return root === doc;
  };
  // Let Spindle own author stylesheet requests while retaining Happy
  // DOM's native handling of other link relationships (such as preload).
  const withoutNativeLoad = (link: HappyDomLink, update: () => void) => {
    const element = link as unknown as Element;
    if (!isManagedLink(element) || !isStylesheetLink(element)) {
      update();
      return;
    }
    const disabled = link[symbols.disableEvaluation];
    link[symbols.disableEvaluation] = true;
    try {
      update();
    } finally {
      link[symbols.disableEvaluation] = disabled;
    }
  };
  if (!patchedStylesheetPrototypes.has(linkPrototype)) {
    const connected = (linkPrototype as HappyDomLink)[
      symbols.connectedToDocument
    ];
    (linkPrototype as HappyDomLink)[symbols.connectedToDocument] = function () {
      withoutNativeLoad(this, () => connected.call(this));
    };
  }

  // Attribute changes affect computed styles even before the head observer
  // runs, for example when an author reads the cascade in the same script.
  const attributeChanged = (element: HappyDomElement, name: string) => {
    const link = element as HappyDomLink;
    if (element.localName === 'link' && linkSourceAttributes.includes(name)) {
      stylesheetLinkLoads.delete(element as unknown as Element);
      if (isManagedLink(element as unknown as Element)) {
        link[symbols.sheet] = null;
        invalidate(element.ownerDocument as unknown as Document);
      }
    } else if (element.isConnected && stylesheetAttributes.includes(name)) {
      invalidate(element.ownerDocument as unknown as Document);
    }
  };
  for (const prototype of [
    stylePrototype,
    linkPrototype,
  ] as HappyDomElement[]) {
    if (patchedStylesheetPrototypes.has(prototype)) continue;
    const sheet = Object.getOwnPropertyDescriptor(prototype, 'sheet')!;
    Object.defineProperty(prototype, 'sheet', {
      ...sheet,
      get(this: HTMLStyleElement | HTMLLinkElement) {
        const doc = this.ownerDocument;
        if (!stylesheetDocuments.has(doc)) return sheet.get!.call(this);
        if (this.localName === 'style' && !isCSSStylesheet(this)) return null;
        const value: CSSStyleSheet | null = sheet.get!.call(this);
        if (value) watchDisabled(value, doc);
        return value;
      },
    });
    const setAttribute = prototype[symbols.onSetAttribute];
    const removeAttribute = prototype[symbols.onRemoveAttribute];
    prototype[symbols.onSetAttribute] = function (attribute, replaced) {
      const update = () => setAttribute.call(this, attribute, replaced);
      if (this.localName === 'link')
        withoutNativeLoad(this as HappyDomLink, update);
      else update();
      if (attribute.value !== replaced?.value)
        attributeChanged(this, attribute.name);
    };
    prototype[symbols.onRemoveAttribute] = function (attribute) {
      removeAttribute.call(this, attribute);
      attributeChanged(this, attribute.name);
    };
    patchedStylesheetPrototypes.add(prototype);
  }
}

interface StylesheetPassOptions {
  before?: HTMLScriptElement;
  includeBody?: boolean;
  observeRoot?: (root: ShadowRoot) => void;
  reportError?: (error: unknown) => void;
  prepareHandlers?: (element: HTMLLinkElement, base: string) => Promise<void>;
}

/** Load author sheets through the DOM so links retain their native sheets. */
async function initializeStylesheets(
  inline: WeakMap<Element, string>,
  options: StylesheetPassOptions = {},
): Promise<void> {
  while (await loadStylesheetPass(inline, options)) {
    // A load handler or async script can replace a source or add a sheet
    // while the current pass is loading. Rescan before advancing the parser.
  }
}

async function loadStylesheetPass(
  inline: WeakMap<Element, string>,
  {
    before,
    includeBody,
    observeRoot,
    reportError,
    prepareHandlers,
  }: StylesheetPassOptions,
): Promise<boolean> {
  const settings = happyDomSettings();
  if (settings) settings.enableCSSFileLoading = true;
  const sheets = new Map<string, Error | null>();
  const stop =
    settings &&
    interceptStylesheetImports(settings.fetch, sheets, !!reportError);
  const candidates = [
    ...(includeBody ? document : document.head).querySelectorAll(
      'link[href], style',
    ),
  ];
  if (includeBody) {
    for (const root of shadowRoots(document)) {
      observeRoot?.(root);
      candidates.push(...root.querySelectorAll('link[href], style'));
    }
  }
  let started = false;
  const loading = Promise.allSettled(
    candidates.map(async (original) => {
      if (
        stylesheetLinkLoads.has(original) ||
        (before &&
          !(
            original.compareDocumentPosition(before) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ))
      )
        return;
      if (!stylesheetApplies(original)) return;
      if (original.localName === 'style') {
        const source = original.textContent ?? '';
        if (inline.get(original) === source) return;
        started = true;
        const stillCurrent = () =>
          original.isConnected &&
          original.ownerDocument === document &&
          original.textContent === source;
        const errors: unknown[] = [];
        try {
          const expanded = await expandStylesheetImports(
            source,
            document.baseURI,
            {
              inline: true,
              onImportError: reportError && ((error) => errors.push(error)),
            },
          );
          if (!stillCurrent()) return;
          inline.set(original, expanded);
          if (expanded !== source) original.textContent = expanded;
        } catch (error) {
          if (!stillCurrent()) return;
          inline.set(original, source);
          throw error;
        }
        if (reportError) for (const error of errors) reportError(error);
        return;
      }
      const href = original.getAttribute('href')!;
      if (/^[\t\n\f\r ]*$/.test(href) || !isStylesheetLink(original)) return;
      const link = document.createElement('link');
      const base = document.baseURI;
      const url = new URL(href, base).href;
      started = true;
      // Happy DOM's fetch hook receives the full request URL, including its
      // fragment. The import expander handles cycle detection separately.
      if (!sheets.has(url)) sheets.set(url, null);
      const authored = settings ? original : link;
      const request = {};
      stylesheetLinkLoads.set(authored, request);
      const stillCurrent = () => {
        if (stylesheetLinkLoads.get(authored) !== request) return false;
        if (authored.isConnected && authored.ownerDocument === document)
          return true;
        stylesheetLinkLoads.delete(authored);
        return false;
      };
      const dispatchResult = async (type: 'load' | 'error') => {
        if (!settings || !stillCurrent()) return;
        await prepareHandlers?.(original as HTMLLinkElement, base);
        if (stillCurrent()) original.dispatchEvent(new Event(type));
      };
      const loading = new Promise<void>((resolve, reject) => {
        const listeners = new AbortController();
        link.addEventListener(
          'load',
          () => {
            listeners.abort();
            resolve();
          },
          { signal: listeners.signal },
        );
        link.addEventListener(
          'error',
          () => {
            listeners.abort();
            reject(new Error(`spindle: Could not load stylesheet ${url}`));
          },
          { signal: listeners.signal },
        );
        if (settings) {
          // Fetch with a private link so author listeners cannot interfere
          // with startup on the authored link.
          const credentials = original.getAttribute('crossorigin');
          if (credentials !== null)
            link.setAttribute('crossorigin', credentials);
          privateStylesheetLinks.add(link);
          link.rel = 'stylesheet';
          link.href = url;
          document.head.append(link);
          // Happy DOM starts the request on connection. Remove the loader
          // immediately so only the authored link participates in the cascade.
          link.remove();
        } else {
          for (const { name, value } of original.attributes)
            link.setAttribute(name, value);
          link.rel = 'stylesheet';
          original.replaceWith(link);
        }
      });
      try {
        await loading;
        const error = sheets.get(url);
        if (error && !reportError) throw error;
      } catch (error) {
        if (!stillCurrent()) return;
        await dispatchResult('error');
        throw error;
      }
      if (settings) {
        const { PropertySymbol } = await loadOptional<
          typeof import('happy-dom')
        >('happy-dom', 'headless stylesheets');
        if (!stillCurrent()) return;
        (original as unknown as HappyDomLink)[PropertySymbol.sheet] = (
          link as unknown as HappyDomLink
        )[PropertySymbol.sheet];
        (document as unknown as HappyDomWindow['document'])[
          PropertySymbol.clearComputedStyleCache
        ]();
        const error = sheets.get(url);
        await dispatchResult(error ? 'error' : 'load');
        if (error) reportError?.(error);
      }
    }),
  );
  try {
    for (const result of await loading) {
      if (result.status === 'rejected') {
        if (!reportError) throw result.reason;
        reportError(result.reason);
      }
    }
  } finally {
    stop?.();
  }
  return started;
}

/** Rescan when a stylesheet becomes eligible after the initial head pass. */
function watchDocumentStylesheets(
  inline: WeakMap<Element, string>,
  invalidate: () => void,
  prepareHandlers: StylesheetPassOptions['prepareHandlers'],
) {
  let pending = Promise.resolve();
  const reportError = (error: unknown) => {
    window.dispatchEvent(
      new ErrorEvent('error', { error, message: errorMessage(error) }),
    );
  };
  const refresh = () => {
    invalidate();
    pending = pending
      .then(() =>
        initializeStylesheets(inline, {
          includeBody: true,
          observeRoot,
          reportError,
          prepareHandlers,
        }),
      )
      .catch(reportError);
  };
  function handleMutations(records: MutationRecord[]) {
    const changedStyle = (element: Element) =>
      element.localName === 'style'
        ? inline.get(element) !== element.textContent
        : element.localName === 'link' &&
          !privateStylesheetLinks.has(element) &&
          !stylesheetLinkLoads.has(element);
    if (
      records.some(({ type, target, addedNodes }) => {
        const element =
          target instanceof Element ? target : target.parentElement;
        if (type === 'attributes') return element?.matches('style, link');
        return (
          (element && changedStyle(element)) ||
          Array.from(addedNodes).some(
            (node) =>
              node instanceof Element &&
              node.isConnected &&
              (changedStyle(node) ||
                Array.from(node.querySelectorAll('style, link')).some(
                  changedStyle,
                ) ||
                !shadowRoots(node).next().done),
          )
        );
      })
    )
      refresh();
  }
  const options = {
    subtree: true,
    attributes: true,
    attributeFilter: [...stylesheetAttributes, ...linkSourceAttributes],
    childList: true,
    characterData: true,
  };
  const observed = new WeakSet<ShadowRoot>();
  function observeRoot(root: ShadowRoot) {
    if (observed.has(root)) return;
    observed.add(root);
    new MutationObserver((records) => {
      if (root.host.isConnected) handleMutations(records);
    }).observe(root, options);
  }
  refreshDocumentStylesheets.set(document, refresh);
  new MutationObserver(handleMutations).observe(
    document.documentElement,
    options,
  );
  window.addEventListener('resize', refresh);
  const doc = document;
  watchShadowAttachments((host, root) => {
    if (host.ownerDocument !== doc || !host.isConnected) return;
    observeRoot(root);
    refresh();
  });
  return async (rescan = false, waitForRender?: () => Promise<unknown>) => {
    if (rescan) refresh();
    let pass: Promise<void>;
    do {
      pass = pending;
      await pass;
      await waitForRender?.();
      // A stylesheet load handler can activate another sheet.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } while (pass !== pending);
  };
}

/** Install head content in encounter order and run scripts in the boot realm. */
async function initializeHead(
  parsed: Document,
  onError: (error: unknown) => void,
  finishParsing: () => void,
  invalidate?: () => void,
) {
  // Older compiled formats have no marker. Recognize their Vite entry by
  // its runtime events too, so an author's crossorigin module is retained.
  const legacy = parsed.head.querySelector(
    'script[type="module"][crossorigin]:not([src])',
  );
  const runtime =
    parsed.querySelector('script[data-spindle-runtime]') ??
    (legacy &&
    ['spindle:', ':storyready', 'DOMContentLoaded'].every((marker) =>
      legacy.textContent?.includes(marker),
    )
      ? legacy
      : null);
  runtime?.remove();
  parsed.head.querySelector('script[data-spindle-shadow-tracking]')?.remove();
  const scripts = [...parsed.head.querySelectorAll('script')];
  const types = scripts.map((script) => script.getAttribute('type'));
  for (const script of scripts) script.type = 'application/x-spindle-inert';
  const head = document.importNode(parsed.head, true);
  const installed = [...head.querySelectorAll('script')];
  document.head.replaceChildren();
  const stylesheets = new WeakMap<Element, string>();

  let updateModules: ReturnType<typeof registerHeadModuleHooks> | undefined;
  const update = (entry: ModuleUpdate) =>
    (updateModules ??= registerHeadModuleHooks())(entry);
  const prepareHandlers = async (link: HTMLLinkElement, base: string) => {
    installResourceHandlers(link, base);
    if (link.hasAttribute('onload') || link.hasAttribute('onerror'))
      await update({ url: base });
  };
  const loadStylesheets = (options?: StylesheetPassOptions) =>
    initializeStylesheets(stylesheets, { ...options, prepareHandlers });
  const deferred: (() => Promise<void>)[] = [];
  const asynchronous: Promise<void>[] = [];
  const pending = [...head.childNodes];
  let next = 0;
  const installThrough = async (script?: HTMLScriptElement) => {
    while (next < pending.length && (!script || head.contains(script))) {
      const node = pending[next++]!;
      const tag = (node as Element).localName;
      if (tag === 'base' && document.head.firstChild) await loadStylesheets();
      document.head.append(node);
    }
  };
  for (const [i, script] of installed.entries()) {
    await installThrough(script);
    const type = types[i] ?? '';
    // Changing type after insertion does not execute a script; this keeps
    // metadata and selectors intact without relying on DOM shim evaluation.
    if (types[i] === null) script.removeAttribute('type');
    else script.type = type;
    const kind = type.trim().toLowerCase();
    const src = script.getAttribute('src');
    const external = src !== null;
    if (kind === 'importmap') {
      if (!external)
        await update({
          importMap: script.textContent ?? '',
          base: document.baseURI,
        });
      continue;
    }
    const module = kind === 'module';
    if (!module && script.noModule) continue;
    if (!isJavaScriptType(type)) continue;
    if (external) {
      const handlerBase = document.baseURI;
      if (installResourceHandlers(script, handlerBase))
        await update({ url: handlerBase });
    }
    if (src === '') {
      // Empty sources fail asynchronously without fetching the document or
      // executing any inline text on the same script element.
      asynchronous.push(
        new Promise<void>((resolve) => {
          setImmediate(() => {
            script.dispatchEvent(new Event('error'));
            resolve();
          });
        }),
      );
      continue;
    }
    const async = (module || external) && script.async;
    // Blocking scripts wait for earlier sheets. Later sheets resolve their
    // URLs after preceding classic scripts have had a chance to change <base>.
    if (!async) await loadStylesheets({ before: script });
    const base = document.baseURI;
    // Happy DOM's script.src can ignore the document's <base>.
    const sourceUrl = external ? new URL(src, base).href : undefined;
    let moduleUrl: string | undefined;
    if (module) {
      // Capture the base in script order: preceding classic scripts may
      // change it, while later scripts must not change this module's base.
      if (sourceUrl === undefined) {
        const source = script.textContent ?? '';
        moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#spindle-head-${randomUUID()}-${i}`;
        await update({ url: moduleUrl, inline: { source, base } });
      } else {
        moduleUrl = sourceUrl;
        await update({ url: moduleUrl });
      }
    }
    // Resolve classic URLs in encounter order too, before later scripts
    // can change <base> or mutate this deferred script's src.
    const run = async () => {
      if (moduleUrl !== undefined) {
        const url = moduleUrl;
        await startHeadModule(
          url,
          onError,
          external ? script : undefined,
          async ? () => update({ prepare: url }) : undefined,
        );
      } else {
        const asset =
          sourceUrl === undefined
            ? { source: script.textContent ?? '', url: base }
            : await readHeadAsset(new URL(sourceUrl), 'script').catch(
                (error: unknown) => {
                  script.dispatchEvent(new Event('error'));
                  throw error;
                },
              );
        await update({ url: String(asset.url) });
        // Classic scripts share global lexical bindings too (let/const),
        // which separate eval or Function calls would discard.
        const current = Object.getOwnPropertyDescriptor(
          document,
          'currentScript',
        );
        Object.defineProperty(document, 'currentScript', {
          configurable: true,
          value: script,
        });
        try {
          runInThisContext(asset.source, {
            filename: String(asset.url),
            importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
          });
        } finally {
          if (current)
            Object.defineProperty(document, 'currentScript', current);
          else
            delete (document as unknown as Record<string, unknown>)
              .currentScript;
          if (sourceUrl !== undefined) script.dispatchEvent(new Event('load'));
        }
      }
    };
    if (async) {
      const completion = run();
      // Parsing can continue before boot reaches the window load barrier.
      void completion.catch(() => {});
      asynchronous.push(completion);
    } else if (module || (external && script.defer)) deferred.push(run);
    else await run();
  }
  await installThrough();
  await loadStylesheets();
  finishParsing();
  const bodyLoad = document.body.getAttribute('onload');
  if (bodyLoad !== null) {
    const base = document.baseURI;
    window.onload = compileEventHandler('onload', bodyLoad, base);
    await update({ url: base });
  }
  Object.defineProperty(document, 'readyState', {
    configurable: true,
    value: 'interactive',
  });
  document.dispatchEvent(new Event('readystatechange'));
  for (const run of deferred) await run();
  await loadStylesheets({ includeBody: true });
  return {
    refreshStylesheets:
      invalidate &&
      watchDocumentStylesheets(stylesheets, invalidate, prepareHandlers),
    asyncScripts: asynchronous,
  };
}

/**
 * Boot the story in the current `document` and resolve with the `Story` API
 * once the first passage is shown (`:storyready`; after `Story.ready()` if
 * the story defers rendering).
 *
 * The document body is replaced by the story's `<tw-storydata>` element and a
 * `<div id="root">`. Spindle keeps its state in module scope, so a module
 * instance can boot one story; use a separate test file (vitest isolates
 * modules per file) for each fresh story.
 * Document attributes and head assets are retained. Applicable stylesheets
 * finish loading before following parser-blocking scripts. Story Stylesheet
 * imports finish before Story JavaScript and story defaults. Happy DOM CSS
 * loading is enabled. Other DOM hosts must provide a stylesheet resource loader.
 * Asset loading and author script initialization failures reject. Suspended
 * author modules yield to later scripts and story boot. Failures after
 * readiness emit `error` on the window, as in a browser.
 * Parser-blocking scripts see a loading document. Deferred scripts see an
 * interactive document. Async modules and external async classic scripts load alongside parsing
 * and finish before window load. Author DOMContentLoaded and window load
 * callbacks run after the runtime boots. A fresh host's native load settles
 * before author assets install, so author listeners receive the lifecycle once.
 */
export async function bootStory(
  options: BootStoryOptions,
  userAgentStylesheet?: HappyDomStyleSheet,
): Promise<StoryAPI> {
  if (typeof document === 'undefined') {
    return Promise.reject(
      new Error(
        'spindle: bootStory() needs a DOM. Run it in a happy-dom or jsdom environment.',
      ),
    );
  }
  if (booted) {
    return Promise.reject(
      new Error(
        'spindle: bootStory() was already called in this module instance; boot each story in its own test file.',
      ),
    );
  }

  const parsed = withoutStylesheetLoading(() =>
    new DOMParser().parseFromString(options.html, 'text/html'),
  );
  const storyData = parsed.querySelector('tw-storydata');
  if (!storyData) {
    return Promise.reject(
      new Error('spindle: bootStory() found no <tw-storydata> in the HTML.'),
    );
  }
  booted = true;

  if (!options.transitions) {
    useStoryStore.getState().setTransition({ type: 'none' });
  }

  const root = document.createElement('div');
  root.id = 'root';
  const body = document.body;
  let waitingForBody = false;
  const finishParsing = () => {
    if (!waitingForBody) return;
    body.replaceChildren(document.importNode(storyData, true), root);
    if (!body.isConnected) document.documentElement.append(body);
    waitingForBody = false;
  };
  const hostReadyState = Object.getOwnPropertyDescriptor(
    document,
    'readyState',
  );
  let reportModuleErrors = false;
  const onReady = () => {
    reportModuleErrors = true;
  };
  document.addEventListener(':storyready', onReady, { once: true });
  let moduleFailed!: (error: unknown) => void;
  const moduleError = new Promise<never>((_, reject) => {
    moduleFailed = reject;
  });
  const onError = (error: unknown) => {
    if (!reportModuleErrors) moduleFailed(error);
    else
      window.dispatchEvent(
        new ErrorEvent('error', {
          error,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
  };
  const start = async () => {
    // A fresh DOM host can still have its own load queued. Let it settle
    // before author listeners exist, so it cannot race or duplicate the
    // story lifecycle below (or run before the Story API is installed).
    if (document.readyState !== 'complete')
      await new Promise<void>((resolve) =>
        window.addEventListener('load', () => resolve(), { once: true }),
      );
    // The host document has finished parsing. Reproduce the loaded
    // story's lifecycle so classic assets can register DOM-ready callbacks,
    // while deferred assets and the format boot see an interactive document.
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      value: 'loading',
    });
    for (const tag of ['documentElement', 'head', 'body'] as const) {
      for (const { name, value } of parsed[tag].attributes)
        document[tag].setAttribute(name, value);
    }
    body.remove();
    waitingForBody = true;
    // A suspended module can fail while later assets are still loading.
    // Stop before boot even if those assets eventually finish.
    let invalidate: (() => void) | undefined;
    if (happyDomSettings()) {
      const happyDom = await loadOptional<typeof import('happy-dom')>(
        'happy-dom',
        'headless stylesheets',
      );
      const { PropertySymbol } = happyDom;
      const doc = document as unknown as HappyDomWindow['document'];
      // Happy DOM needs its own window to resolve the browsing context.
      const domWindow = doc[PropertySymbol.defaultView]!;
      const view = domWindow as unknown as Window & typeof globalThis;
      orderWindowLoadHandler(
        domWindow as HappyDomWindow,
        body as unknown as HappyDomElement,
        PropertySymbol,
      );
      installHappyDomFormReset(domWindow, PropertySymbol);
      invalidate = () => doc[PropertySymbol.clearComputedStyleCache]();
      await honorStylesheetCascade(document, view, userAgentStylesheet);
      honorStylesheetProperties(happyDom);
      installHeadlessCSSSupports(document, view);
    }
    watchShadowFormResets();
    const { refreshStylesheets, asyncScripts } = await Promise.race([
      initializeHead(parsed, onError, finishParsing, invalidate),
      moduleError,
    ]);
    const data = parseStoryData();
    data.userCSS = await Promise.race([
      expandStylesheetImports(data.userCSS, document.baseURI, { inline: true }),
      moduleError,
    ]);
    const ready = new Promise<StoryAPI>((resolve) => {
      document.addEventListener(':storyready', () => resolve(window.Story), {
        once: true,
      });
    });
    boot(data);
    document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
    await Promise.all(asyncScripts);
    await refreshStylesheets?.(true);
    // DOM-ready listeners and modules resumed by them drain their microtasks
    // while the document is still interactive.
    await new Promise<void>((resolve) => setImmediate(resolve));
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      value: 'complete',
    });
    document.dispatchEvent(new Event('readystatechange'));
    const load = new Event('load');
    // The window load event has a legacy target override in browsers.
    Object.defineProperty(load, 'target', {
      configurable: true,
      value: document,
    });
    window.dispatchEvent(load);
    await refreshStylesheets?.(true);
    const story = await ready;
    if (refreshStylesheets) {
      const waitForActions = story.waitForActions;
      story.waitForActions = async (options) => {
        await refreshStylesheets(false, () => waitForActions(options));
        return story.getActions();
      };
    }
    return story;
  };
  try {
    const story = await Promise.race([start(), moduleError]);
    // DOM-ready initialization can update state before Preact's initial
    // subscriptions mount. Include those renders in the startup barrier.
    await story.waitForActions();
    return story;
  } finally {
    reportModuleErrors = true;
    document.removeEventListener(':storyready', onReady);
    if (waitingForBody && !document.body) document.documentElement.append(body);
    waitingForBody = false;
    // Failed startup can stop at loading or interactive. Restore native host
    // readiness so an isolated module retry does not wait for a load that
    // already happened.
    if (hostReadyState)
      Object.defineProperty(document, 'readyState', hostReadyState);
    else delete (document as unknown as Record<string, unknown>).readyState;
  }
}

/**
 * The story's `$` variables, keyed by name without the `$`. Mutable values
 * are copied together, preserving aliases without exposing live state.
 */
export function storyVariables(): Record<string, unknown> {
  return { ...readOnlyValue(useStoryStore.getState().variables) };
}

/**
 * Why `Story.goto(name)` would not navigate, or `null` if it would: `name` is
 * a special passage (StoryInit, ...) or names no passage. The message is the
 * one Spindle logs (and, for a missing passage, shows on the page), since
 * `Story.goto()` reports these instead of throwing.
 */
export function gotoError(name: string): string | null {
  const { storyData, currentPassage } = useStoryStore.getState();
  if (isSpecialPassage(name)) return specialPassageError(name).message;
  if (!storyData?.passages.has(name)) {
    return noPassageError(name, currentPassage).message;
  }
  return null;
}

/** One recorded step: what the reader saw, and what they chose. */
export interface TranscriptEntry {
  turn: number;
  passage: string;
  /** Left out when the transcript was created with `include.text: false`. */
  text?: string;
  /** Only with `include.context: true`. */
  context?: string | null;
  chose: { id: string; label: string; value?: unknown };
}

export interface TranscriptOptions {
  /**
   * How many of the latest entries to keep: a non-negative integer, or
   * `Infinity` for all. Default 10. Anything else throws.
   */
  limit?: number;
  /** Default `{ text: true, context: false }`. */
  include?: { text?: boolean; context?: boolean };
}

export interface Transcript {
  /**
   * `Story.step()`, recording the observation it acted on and the choice.
   * Choice values are copied before the action runs.
   * Await each step before the next: steps are not queued.
   */
  step(id: string, value?: unknown): Promise<Observation>;
  readonly entries: readonly TranscriptEntry[];
}

/**
 * Record a playthrough for stateless decision models, which need the last few
 * steps sent with every call. A step that rejects records nothing.
 */
export function createTranscript(
  story: StoryAPI,
  options: TranscriptOptions = {},
): Transcript {
  const limit = options.limit ?? 10;
  if (
    limit !== Infinity &&
    !(typeof limit === 'number' && Number.isInteger(limit) && limit >= 0)
  ) {
    throw new Error(
      `spindle: createTranscript(): "limit" must be a non-negative integer or Infinity, got ${typeof limit === 'string' ? JSON.stringify(limit) : String(limit)}`,
    );
  }
  const withText = options.include?.text ?? true;
  const withContext = options.include?.context ?? false;
  const entries: TranscriptEntry[] = [];

  return {
    entries,
    async step(id, value) {
      const before = story.observe();
      const action =
        before.actions.find((a) => a.id === id) ??
        story.getActions().find((a) => a.id === id);
      // Snapshot before the action can mutate its input, including before
      // awaiting an asynchronous action (#691).
      const choice = deepClone(value);
      const next = await story.step(id, value);

      const chose: TranscriptEntry['chose'] = {
        id,
        label: action?.label ?? id,
      };
      if (value !== undefined) chose.value = choice;
      const entry: TranscriptEntry = {
        turn: before.turn,
        passage: before.passage,
        chose,
      };
      if (withText) entry.text = before.text;
      if (withContext) entry.context = before.context;
      entries.push(entry);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      return next;
    },
  };
}

export type { Observation, StoryAPI };
