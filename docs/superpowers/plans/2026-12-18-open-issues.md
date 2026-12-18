# Open Issues 880–881 Implementation Plan

**Goal:** Fix every currently open actionable issue in rohal12/spindle.
**Spec:** GitHub issues #880 and #881; no open issues carry `blocked`.
**Architecture:** Reuse completed and unfinished computed-target bracket scans within each tokenizer, preserving long valid targets. Capture classic script URLs in encounter order before scheduling execution.
**Tech Stack:** TypeScript, Acorn, Vitest, Happy DOM.

## Tasks

- [x] #880: Add unfinished nested-target scaling regressions and retain large valid target coverage. Watch the scaling test fail, cache shared bracket results, then run lexer and tooling tests.
- [x] #881: Add a real HTTP boot test with preceding and following base changes. Watch it load the wrong asset, move URL capture before deferral, then verify correct state and execution order.
- [x] Update changelog, run typecheck, formatting, complete Vitest suite, build, and all duplication checks against main. Review the diff, commit, push, check for an existing PR, and create one PR with both closing references.

## Review Focus

- Long valid computed assignment targets must still parse and execute.
- Independent assignments after malformed lookahead must retain conservative token coverage.
- Restarts after malformed literals must share the speculative-work bound.
- Both preceding and following base changes must affect only the appropriate script URLs.
- Deferred execution must remain after ordinary classic scripts.

## Review and verification record

- Initial regressions: three unfinished-target scaling tests and encounter-time deferred URL test failed, then passed after their fixes.
- Independent review found quadratic rescanning with mismatched `)` and `}` closers. Both additional scaling regressions failed before rejecting mismatched groups and caching their failures.
- Valid nested target compatibility was checked against the previous lexer on 5,000 generated inputs; the reviewer independently exercised function, generator, template, and regex contexts.
- Packaged play-session verification fetched `/a/setup.js` despite a later base change to `/b/`. Validation, completion, and Twine highlighting also completed promptly on the 8,000-fragment reproduction.

Final checks: 6,019 tests passed across 390 files; typecheck, formatting, build, and all three duplication tools passed, with no added clones against `origin/main`. Browser tests passed 532/534 initially; the two wide-paragraph cases hit the existing 30-second navigation timeout tracked in PR #879, also on an isolated rerun. All five tests in that file passed with #879's timeout adjustment applied temporarily for verification; that patch was removed and is not part of this branch. No issues required the `blocked` label.
