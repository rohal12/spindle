import type { Observation, StoryAPI } from './index.js';

/** Options for {@link bootStory}. */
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

/**
 * Boot a compiled story in the current `document` (provided by happy-dom,
 * jsdom, ...) and resolve with the `Story` API once the first passage is
 * shown. One story per module instance: boot each story in its own test file.
 * Retains head assets and awaits applicable stylesheets before following
 * parser-blocking scripts. Story Stylesheet imports finish before Story
 * JavaScript and story defaults. Happy DOM CSS loading is enabled. Other DOM
 * hosts must provide a stylesheet resource loader for links. Excludes the
 * compiled format's runtime. Suspended modules yield to later scripts and boot.
 * Parser-blocking scripts see a loading document. Deferred scripts and modules
 * see an interactive document. External classic async scripts load alongside
 * parsing and finish before window load. DOMContentLoaded is dispatched after
 * the runtime boots, followed by window load when readyState becomes complete.
 * A fresh host's native load settles before author assets install, so author
 * listeners run once. Load listeners can call Story.ready() to release deferred
 * rendering.
 * HTTP modules support JSON imports with native import-attribute validation.
 * Asset initialization failures reject; module failures after readiness emit
 * an `error` event on the window.
 */
export function bootStory(options: BootStoryOptions): Promise<StoryAPI>;

/**
 * The story's `$` variables, keyed by name without the `$`. Mutable values
 * are copied together, preserving aliases without exposing live state.
 */
export function storyVariables(): Record<string, unknown>;

/**
 * Why `Story.goto(name)` would not navigate, or `null` if it would: `name` is
 * a special passage (StoryInit, ...) or names no passage. The message is the
 * one Spindle logs (and, for a missing passage, shows on the page), since
 * `Story.goto()` reports these instead of throwing.
 */
export function gotoError(name: string): string | null;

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

/** Options for {@link createTranscript}. */
export interface TranscriptOptions {
  /**
   * How many of the latest entries to keep: a non-negative integer, or
   * `Infinity` for all. Default 10. Anything else throws.
   */
  limit?: number;
  /** Default `{ text: true, context: false }`. */
  include?: { text?: boolean; context?: boolean };
}

/** A recorder returned by {@link createTranscript}. */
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
  options?: TranscriptOptions,
): Transcript;

export type { Observation, StoryAPI };
