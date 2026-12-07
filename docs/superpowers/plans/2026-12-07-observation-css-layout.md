# Observation CSS layout fixes

**Goal:** Fix open issues #835 and #836 in one pull request, retaining existing observation visibility and control semantics.

**Scope:** Refreshed `origin/main` contains #829–#832 via #833. No open issue has the `blocked` label and no existing PR covers the two open issues.

**Approach:** Extend the shared CSS value lookup in `src/utils/element-visibility.ts`. Use effective inherited whitespace in `src/observe/observable-text.ts` and computed outer display for boundaries, with native tag defaults when styles are unavailable. Keep observation edge trimming, hidden filtering, SVG instances and control markers.

## Tasks

- [x] Add failing DOM and public headless regressions for `pre`, `pre-wrap`, `break-spaces`, `pre-line`, inherited styles and normal overrides. Preserve interior preformatted whitespace during final normalization, then run the focused tests.
- [x] Add failing regressions for inline and stylesheet block styles, custom elements, native blocks overridden to inline/contents, and block controls. Derive boundaries from outer CSS display and run the focused tests.
- [x] Add Chromium public API coverage, update the changelog and observation docs, and run the full unit/headless, browser, TypeScript, formatting and duplication checks.
- [x] Review the diff and prepare the branch and PR description with `Closes #835` and `Closes #836`.

## Review focus

- Nested `white-space: normal` must override inherited preformatting.
- `pre-line` must collapse spaces while preserving line breaks.
- SVG and composed DOM text must inherit effective styles.
- CSS inline/contents boxes must not create block boundaries.
- Native and registered controls must retain their markers at CSS block boundaries.

## Review decisions

- Chromium computes SVG text as `display: block` even though graphics do not create HTML line breaks. Restrict CSS boundaries to flow boxes and outer SVG roots.
- Preserve only newlines for `pre-line`, allowing spaces to collapse across inline nodes while retaining nonbreaking spaces.
- Copy inherited whitespace into SVG instance hosts so explicit inheritance follows the `use` element.
- Authored story formatting removes literal indentation and can generate paragraphs inside containers; public fixtures use encoded spaces and explicit paragraph styles to test the rendered DOM.
- Independent read-only review identified the cross-node `pre-line` and SVG inheritance cases; DOM and Chromium regressions cover the corrections.
- PR review found that mixed whitespace runs were normalized as a whole, either retaining collapsible spaces or dropping spaces beside nested preformatted content. Normalize each preserved/unpreserved segment separately, and retain ordinary spaces before a preformatted newline. DOM and public Chromium regressions cover all three cases.
- The second review found an extra collapsible space when normal text follows pre-line text; both modes now share the same preserved-boundary-aware leading-space check.
- Observations deliberately collapse normal-mode source newlines to spaces. A narrow Chromium heuristic removes such a newline after otherwise empty pre-wrap/break-spaces indentation; reproducing this browser-specific transformation is outside the deterministic observation contract. CSS Text 3 section 4.1.3 leaves those transformations UA-defined.

## Validation

- `npx vitest run`: 5,843 tests pass in 370 files after the PR review corrections.
- `npm run test:e2e -- --maxWorkers=4`: 509 Chromium tests pass in 40 files.
- `npm run typecheck` and `npx prettier --check .` pass.
- `bun run duplication` passes with PMD configured; semantic duplicated lines and clone count are unchanged against `origin/main`.
- No open issue needs the `blocked` label.
