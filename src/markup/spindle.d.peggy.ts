// Types of the parser spindle.peggy compiles to (see scripts/peggy.ts).

/** A position in the input; only `offset` is used by parse.ts. */
export interface Location {
  offset: number;
  line: number;
  column: number;
}

/** What the generated parser throws for malformed markup. */
export declare class SyntaxError extends globalThis.SyntaxError {
  location: { start: Location; end: Location };
}

export interface ParseOptions {
  startRule: 'Tokens' | 'SelectorsPrefix';
  /** Internal cursor-context mode accepts unfinished EOF tokens. */
  completion?: boolean;
  /** Text mode (attribute values, labels). */
  text: boolean;
  /** What the grammar leaves to code (see parse.ts MarkupHooks). */
  hooks: unknown;
  /** Indexed literal search, relative to this parse attempt. */
  findDelimiter: (delimiter: string, from: number) => number;
  /** Check whether a CSS at-keyword could instead start a local expression. */
  isLocalExpression: (start: number) => boolean;
}

/**
 * Parse markup: the tokens for `Tokens`, the selectors and where they end for
 * `SelectorsPrefix`.
 */
export declare function parse(input: string, options: ParseOptions): unknown;
