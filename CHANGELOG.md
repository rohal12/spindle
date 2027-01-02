# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `formatPassage` supports tabs and configurable space widths for block macro indentation (#1212).
- Package consumers can import the YAML parser and runner from `@rohal12/spindle/automation` (#895).

- Tooling exposes `htmlExecutableSources` for native HTML handlers, scripts and executable URLs, with decoded source maps and explicit uncertainty for code that cannot be extracted completely (#854).
- Tooling exposes `analyzeStoryCodeEffects` and optional widget-local context for batch effect analysis, retaining harmless literal widget parameters without hiding array aliases, mutations or unknown HTML effects (#855).
- Tooling `pairMarkup` accepts effective macro/widget metadata with explicit hook overrides, including widgets replacing raw builtins and contextual branch ownership (#838).
- Tooling exports `widgetInvocation` for runtime positional widget parameters and annotations, excluding implicit `@children` while retaining declaration metadata separately (#839).
- Tooling exports `analyzeCodeEffectsBatch` for whole-story shape checks that recognize untouched primitive/unset references and standard array search calls while keeping unknown calls and prototype changes conservative (#805).
- Passage pieces expose decoded name boundaries through `sourceOffsets` and `pieceOffset`, including JavaScript escapes, UTF-16 surrogate pairs and line continuations. Maps compose through nested labels and attributes while whole-argument navigation/rename spans retain their existing meaning (#793).
- Tooling exports `indexStrictCodeEnds(source)` for cached strict expression-boundary queries, pruning repeated unmatched plain-code prefixes while preserving completed inner interpolations (#785).
- `Story.on('settingchanged', (name, value) => …)` fires after a setting's value changes through the settings controls or `Story.settings.set()`, so story code can apply a setting (a theme, a text size) without polling. It does not fire when settings are registered, when persisted values are applied at startup (read those with `Story.settings.get()` from `storyinit` on), or when a value is set to what it already is.
- `Story.settings.addToggle`, `addList` and `addRange` accept an optional plain-text `description`. `{settings-controls}` shows it under the setting in a `.settings-description` element that the control references with `aria-describedby`; settings without one render as before.

### Fixed

- Passage formatting preserves multiline HTML attribute values (#1280).
- Packaged dialogs move and restore focus, apply modal focus restrictions and `:modal`, and dismiss unrelated auto popovers (#1281–#1283).
- Packaged form events follow assigned shadow slots and reset propagation flags after dispatch. Links and buttons inside labels preserve the associated control's state (#1284–#1286).

- Packaged dialogs honor toggle events, support scripted `requestClose()`, and preserve return values on argumentless or repeated closes (#1269, #1270, #1276).
- Packaged form events report the at-target phase to capture listeners and retarget across shadow boundaries (#1271, #1273).
- Passage formatting keeps macro indentation across multiline HTML (#1272).
- Packaged inputs enforce the upper date limit, read leading-zero calendar years correctly, and normalize padded hex colors (#1274, #1275, #1277).

- Passage formatting preserves whitespace when an interpolated inline style can control it (#1257).
- Slot pickers read localStorage saves directly. Renaming and deleting playthroughs preserve newer checkpoints written by other tabs (#1258, #1266, #1267).
- Packaged forms expose named controls even when their names shadow inherited properties, submit the default submit-input label, and expose fieldset validity (#1259, #1264, #1265).
- Packaged play dispatches button commands, reflects retargeted popover invokers, moves focus into autofocus popovers, and keeps modal and popover state in sync (#1260–#1263).

- Passage formatting preserves multiline Markdown code spans and stays stable when mixed prose could wrap before an inline HTML tag (#1249, #1250).
- Packaged play supports scripted popovers and their toggle events, restores dropdown selection when options become available, and matches the browser's missing-value and named form control rules (#1251–#1254).
- Tabs on HTTP origins can update shared save slots without leaving orphaned saves in IndexedDB or localStorage (#1255).

- Packaged play activates buttons through their contents, reflects native form owners and indeterminate checkboxes, and opens or hides native popovers through their invokers (#1238, #1241, #1243, #1244).
- Packaged inputs keep their sanitized live value across type changes. Dialog submissions distinguish absent and empty values, and submit inputs serialize their direction before their value (#1239, #1245, #1247).
- Passage formatting preserves whitespace controlled by escaped or commented inline CSS, handles long runs of leading byte order marks, and leaves a passage intact when no stand-ins are available (#1240, #1242, #1246).

- Passage formatting preserves text governed by passage CSS whitespace rules and stays stable when prose wrapping encounters single-line HTML (#1225, #1226).
- Packaged play normalizes implicit option labels and values, keeps listbox selection in sync, and supports the native `Option` constructor (#1227, #1228, #1233).
- Packaged forms expose named descendant images and respect effective disabledness in CSS and DOM selectors (#1229, #1232).
- Packaged inputs wrap numeric time assignments at midnight, read local date-times without the host time zone, and clear edited values when entering file mode (#1230, #1231, #1234).
- A checkpoint load requested by a `beforenavigate` handler takes the place of the original move (#1235).
- Typewriters recheck visible text when an ancestor attribute changes (#1236).

- Passage formatting preserves tab-padded list nesting in blockquotes and keeps Markdown lists together across multiline HTML (#1214, #1215).
- Packaged forms preserve edited values when inputs become hidden, accept internationalized email domains, and normalize textarea line endings (#1216–#1218).
- Packaged forms wrap `wrap="hard"` textarea entries using the authored column count and an estimate of the default monospace layout (#1222).
- Packaged play updates validity and placeholder selectors as form state changes, recognizes native command buttons, and continues startup after empty head script sources (#1219–#1221, #1223).

- Passage formatting preserves text in `<xmp>` and inline CSS whitespace declarations, including entity-encoded attributes. Packaged observations honor `white-space-collapse` (#1204, #1205).
- Packaged forms validate single email addresses using the HTML grammar and normalize selection when a select switches to single selection (#1202, #1203).
- Packaged inputs return the correct ISO week timestamp, accept pre-1970 month assignments, preserve seconds and milliseconds in time assignments, reject infinite numeric assignments, and normalize CSS colors for scripts and form submissions (#1206–#1210).

- Passage wrapping preserves strings and quoted URLs in inline stylesheets (#1194).
- Packaged forms sanitize authored email lists on load and reset, reflect scripted select sizes, and support stepping numeric and temporal inputs (#1195–#1197).
- Headless media queries recognize desktop display capabilities and support typed arithmetic and CSS `round()` (#1198–#1200).

- Packaged forms enforce temporal bounds and steps, snap sliders to their configured step, honor user edits for length validation, and accept absolute URLs such as `mailto:` links (#1185–#1188).
- Headless stylesheets and `matchMedia()` evaluate resolution, color and aspect-ratio ranges, and accept font-relative units, viewport units and CSS math in width and height queries (#1189, #1190, #1192).
- Passage formatting preserves MathML whitespace, including nested elements (#1191).

- Headless media queries preserve nested conditions and ignore malformed alternatives (#1177).
- Packaged checkboxes dispatch browser-compatible input and change events. Packaged forms validate decimal steps, HTML patterns, and date bounds, and restore authored output defaults on reset (#1178–#1181, #1183).
- The typewriter skips hidden text when pacing visible characters (#1182).

- Formatting preserves Markdown code-span whitespace inside HTML blocks (#1165).
- Packaged play loads local browser JavaScript modules as ESM and exposes live nested iframe windows (#1166, #1169).
- Packaged reset buttons use their current form owner. Radio checks and remembered field names update when form IDs change ownership, and validation eligibility accounts for disabled fieldsets and datalists (#1167, #1168, #1171, #1172).
- The typewriter reveals and reports shadow text in slot order (#1170).
- Headless media queries honor unknown media types and their negation (#1173).
- Story state and saves reject resizable buffers and their views. Loop rows distinguish regular expression cursors of different types (#1174, #1175).

- Tooling uses the effective link widget's parameter declarations to identify passage references in bracket links (#1163).

- Packaged form controls report their explicit owners, validate required selects with browser placeholder rules, and dispatch non-bubbling validation events. Image submit buttons pass click coordinates to closing dialogs (#1150–#1153).
- Packaged radio groups use actual form owners, restore the previous selection after cancelled clicks, and reset to a single checked default (#1154–#1156).
- Packaged form lookups support live named radio lists with writable values, ignore empty lookup names, and remember accessed control names while the controls belong to the form (#1157–#1160).
- Packaged iframes retain their active target name when the markup changes and keep the same window reference across navigation (#1161, #1162).

- Packaged form collections and resets honor explicit form owners, and single-select resets restore browser default selections (#1144, #1148).
- Packaged form submissions keep the action, method, encoding, and target captured before `formdata` listeners run, while sending the data those listeners edit (#1145).
- Packaged form submissions preserve the attachment order of named iframe targets when an iframe changes `srcdoc` (#1146).
- Quick Save and Quick Load leave browser shortcuts using Ctrl, Meta, or Alt available (#1147).

- In packaged play, `import.meta.resolve()` resolves optional module URLs through the import map without requesting them (#1138).
- Packaged form resets restore all default selections in multi-selects and clear file inputs (#1139, #1141).
- Focused sliders and checkboxes keep their native keyboard controls when keys overlap with Quick Save or Quick Load shortcuts (#1140).
- Packaged stories can find child iframes by index or name through `window.frames`, and same-origin child frames can access the story window through `parent` (#1142).

- New Save and Save Here capture the loaded passage and playthrough when queued behind a load (#1127).
- Packaged forms validate associated radio groups, suppress disabled submit-button activation, and honor explicit form owners (#1128, #1129, #1135).
- Packaged `requestSubmit()` skips detached forms and ignores reentrant requests during validation, `submit`, and `formdata` (#1130, #1131).
- Packaged play accepts authored files in `DataTransfer` and preserves image submit click coordinates (#1132, #1136).
- Focused selects keep native navigation keys when they overlap with Quick Save or Quick Load shortcuts (#1133).
- Packaged play enforces HTTP module MIME types (#1134).

- Slot saves queued after a load from the Saves dialog capture the loaded passage and playthrough (#1123).
- Packaged play normalizes form methods, resolves actions against the live document base, and submits to named iframes (#1118, #1119, #1125).
- Packaged form submission checks explicit submitter ownership, skips fieldset-disabled controls during validation, and activates image submit buttons. Edits to a retained `formdata` event after dispatch no longer change the constructed `FormData` (#1120, #1121, #1122, #1124).

- Saves queued behind an empty or rejected load keep the original checkpoint and include changes from `beforesave` (#1110).
- Rebound Quick Save and Quick Load keys preserve native select type-ahead (#1111).
- Packaged forms report a null submitter for argumentless `requestSubmit()`, fire `formdata` on native submissions, and include generated direction and encoding entries (#1112, #1113, #1114).

- Pending gameplay continues when a `beforeload` hook rejects a load (#1104).
- Saves queued behind a load snapshot their custom metadata when called and let `beforesave` edit each save's copy (#1105).
- Packaged play keeps programmatic window and body `load` handlers in registration order, including on a plain body (#1106).
- Packaged `FormData` preserves successful controls and fires `formdata` before returning so listeners can update multipart fields (#1107, #1108).

- A save queued after a slot load captures the loaded game in the loaded playthrough (#1097).
- Packaged play constructs multipart `FormData` from authored forms, resolves relative `Request` URLs against the live document base, and dispatches DOM `CloseEvent` instances (#1098, #1099, #1101).
- Headless startup runs the authored body load handler in registration order and exposes the document as the startup event's target (#1100, #1102).

- Dialogs keep focus when controls cancel Tab or Shift+Tab and refresh automatic names when responsive styles change heading visibility (#1088, #1089).
- Packaged play resolves relative fetch URLs against the current document base and uses the DOM's `MessageEvent` constructor (#1090, #1091).
- Packaged play updates computed styles when adopted sheets are disabled or their lists change in place. Media-query `onchange` handlers run in registration order (#1092, #1093, #1094).
- Automation rejects activation of controls inside authored inert content, including through shadow slots (#1095).

- Dialogs honor cancelled Escape events, keep radio groups reachable by Tab, and refresh automatic names when authored attributes or CSS rule declarations change (#1081, #1082, #1084, #1085).
- Save-title callbacks receive copies of the saved state so they can derive a title without modifying the stored save (#1083).
- Packaged play updates computed styles after CSS rule declaration edits and exposes the story window through the top-level document's `defaultView` (#1084, #1086).

- Packaged play removes window event listeners by phase, updates computed styles after CSSOM rule edits, and emits media query change events only when the match changes (#1075, #1076, #1079).
- Dialogs use the accessible name referenced by their heading and refresh their automatic name after CSSOM rule edits (#1077, #1078).

- Dialogs refresh their automatic names after native form resets and stylesheet changes and use the names referenced by shadow headings (#1067, #1068, #1069).
- Restarting or moving back during a navigation watcher drops the interrupted navigation's queued redirects and completion event (#1070).
- Story observations and modal focus support SVG and MathML elements named `slot` (#1071).
- Packaged play matches media query alternatives consistently in stylesheets and story JavaScript (#1072).
- Numberbox automation rejects malformed and non-finite inputs before writing story variables (#1073).

- Packaged play fires one stylesheet load event per source in closed shadow roots (#1059).
- Embedded Story JavaScript failures stop startup and appear in the browser’s startup error UI or reject packaged play (#1060).
- Saves snapshot custom metadata after synchronous `beforesave` hooks (#1061).
- Watchers follow cascading changes past ten scans and show a runtime error when the action limit is reached (#1063).
- Dialogs refresh automatic accessible names after native control changes and resolve headings within the dialog, including in shadow DOM (#1062, #1064, #1065).

- Packaged play waits for navigation and destination stylesheets triggered by stylesheet load handlers (#1051).
- Quick-save and quick-load leave keystrokes alone in closed shadow editors created by head scripts (#1052).
- Headless play applies stylesheet imports in closed shadow roots, and reader observations follow their rendered text and actions (#1053, #1057).
- Dialogs use a visible heading for their automatic accessible name and update it when headings are hidden or shown (#1054).
- Native form resets synchronize bound radios when a control is named `elements` (#1055).
- Reader observations preserve authored leading line breaks in preformatted text (#1056).

- Native form resets synchronize bound macro controls moved into shadow roots and work when a bound control is named `reset` (#1045, #1046).
- Packaged play runs authored inline stylesheet load and error handlers (#1047).
- Quick-save and quick-load shortcuts leave keystrokes in text editors alone (#1048).
- Revealing many inline macro fragments in one paragraph avoids laying out the paragraph for every insertion (#1049).

- Native form resets synchronize bound macro controls after their form ownership changes (#1038).
- Headless play loads body stylesheets added by deferred scripts before story initialization and expands imports in open shadow roots (#1039, #1040).
- Headless play keeps a passage stylesheet's local rules and successful imports when another import fails (#1041).
- Fade transitions reveal the start of a passage inside outer scrolling containers (#1042).
- Large inline macro outputs in dynamic paragraphs no longer scan the whole paragraph part on each insertion (#1043).

- New passages scroll into view when they start above the visible area of a scrolling container (#1032).
- Packaged play preserves textbox updates from document capture handlers during native form resets (#1033).
- Headless play loads imports from passage stylesheet links before reporting the passage's text and actions (#1034).
- Computed includes inside Markdown emphasis keep headings and lists when their target changes (#1035).
- The compiler examples select the installed story format using twee-ts 2.x options (#1036).

- Scripted reset buttons preserve native reset values when handlers stop propagation. Initially blank listboxes honor new native defaults, and unmatched values leave listboxes blank in headless play (#1024, #1025, #1027).
- CSS selectors on block-producing conditionals, loops and timers attach to block wrappers (#1026).
- Headless play applies passage-local stylesheet imports for the current passage (#1028).
- Reader observations preserve trailing preformatted spaces and blank lines (#1029).
- Typewriter clipping uses local coordinates under axis-aligned 3D scaling (#1030).

- Native form resets synchronize bindings after stopped event propagation and leave bindings alone for synthetic notifications. Cancelling a reset in headless play preserves the displayed values (#1015, #1016, #1022).
- Nested dialog headings no longer rename the enclosing dialog (#1017).
- Typewriter clips use local coordinates when a passage is scaled (#1018).
- Computed includes with CSS selectors retain Markdown blocks and use an inline wrapper for inline content (#1019).
- Reader observations mask native password values and retain empty-field placeholders (#1020).
- Parser-blocking head scripts in headless play run before the body is installed. Deferred scripts and modules see the body (#1021).

- Computed includes forwarded through built-in macros, widgets, and custom macros keep their Markdown blocks as the target changes (#1004).
- Headless play schedules async modules independently of DOM readiness, resolves authored import maps, runs external script event handlers, and validates `CSS.supports()` in story JavaScript (#1005, #1006, #1007, #1012).
- Form reset bindings use the defaults in effect during each reset (#1008).
- Dialogs update their accessible name when their heading changes, and meters expose their value with the visual label hidden (#1009, #1013).
- Typewriter clipping follows passage container resizes, and observations include placeholders displayed by empty native text fields (#1010, #1011).

- Computed includes, widget slots, and custom block macros preserve Markdown blocks beside prose (#997, #998, #999).
- Headless play honors CSS `@supports` groups and dispatches external script load events on their elements (#1000, #1001).
- Same-task form resets apply in order when forms share a bound variable (#1002).
- Markdown lists, headings and other blocks inside conditionals and loops keep their formatting beside prose (#992).
- Headless play expands stylesheet imports when head links are added or changed and fires one load event per source (#993).
- External classic async scripts in the head allow parsing to continue and finish before window load in headless play (#994).
- Headless play updates the cascade immediately when an authored stylesheet is disabled or re-enabled through CSSOM (#995).
- Outgoing transition snapshots honor the story's positioning rules, so the incoming passage can lay out in its final position immediately (#984).
- Newly revealed macros can focus or measure their content from layout effects inside generated paragraphs (#985).
- Headless play expands imports in head stylesheets added or edited during play and honors matching alternatives in CSS media lists (#986, #989).
- Named passage includes preserve Markdown blocks beside prose, and meters, settings controls, and save managers stay outside generated paragraphs (#987, #988).
- Native forms accept fractional values entered in `{numberbox}` (#990).
- Block macro bodies no longer put a `<p>` inside a `<p>`: a macro in a sentence stays in its paragraph, one that stands alone puts its paragraphs beside the others, and a paragraph whose macros show nothing leaves no empty `<p>` (#982).
- The passage formatter preserves Markdown hard breaks before multiline inline HTML (#974).
- Startup rejects special passages as the configured story start (#975).
- Timing macros report malformed and out-of-range delays before scheduling timers (#976).
- Headless play honors media queries on dynamically inserted head stylesheets and exposes inactive inline stylesheets through CSSOM (#977, #979).
- Missing-passage dialogs identify the destination and remain dismissible (#978).
- Closing a dialog immediately after opening it cancels the pending dialog (#980).
- Headless play resolves relative assets in Twee projects from the intended output location (#964).
- Form resets preserve updates to bound variables made by document capture handlers (#965).
- Headless play waits for stylesheets activated by window load handlers before the first observation (#966).
- Headless play honors `Story.setCSS()` and preserves authored stylesheet link `rel` values in the cascade (#967, #968).
- Automation rejects wait durations beyond the platform timer limit (#969).
- Discarding an incompatible session preserves a fresh checkpoint written by StoryInit (#970).
- Clearing one story removes its saves and playthroughs from both available durable stores (#958).
- Classic head scripts can dynamically import modules during headless play (#959).
- Passage formatting preserves JavaScript on the same line as a script tag (#960).
- Headless play loads head stylesheets when their media queries start matching (#961).
- Observation text reports live form values and checked states (#962).
- Passage styles accept nested CSS at-rules and still interpolate local values (#950).
- Headless play honors inline head stylesheet media and type attributes (#951).
- Headless play preserves authored document attributes and stylesheet link `href` values (#952, #955).
- Table observations preserve empty edge rows and visible spaces at internal cell boundaries (#953, #954).
- Clearing all data removes saves from both available durable storage backends (#956).
- Headless classic scripts see the base URL and stylesheets in effect at their position in the head (#941).
- Prose wrapping consumes separator spaces without creating Markdown hard breaks (#942).
- Clearing IndexedDB saves commits across all stores even while another tab has the database open (#943).
- StoryContext rejects stylesheets in its markup, including those from included passages, so observations cannot restyle the live passage (#944).
- Headless play preserves relative image and font URLs from valid declarations in malformed imported stylesheets (#945).
- Passage styles accept minified CSS declarations and still interpolate story values (#946).
- Observations preserve tabs between table cells, including plain-text and empty cells (#947).
- Play reads the format version from the first actual story element, including single-quoted and unquoted attributes (#948).
- Restart preserves the session checkpoint written by a redirect in the StoryInit passage (#932).
- Circular widget calls stop at a local macro error, so the surrounding passage still renders (#933).
- Headless play keeps screen styles when an inactive stylesheet import is missing and expands valid imports before malformed declarations (#934, #936).
- Headless stylesheet imports recognize feature queries for `:popover-open` and `::part()` (#937).
- The passage formatter preserves nonbreaking spaces at line boundaries (#938).
- Listbox observation text shows the selected option's visible label (#939).
- Saves made by restart startup hooks belong to the new playthrough, even when a `beforeload` handler initiates the restart (#924).
- Older IndexedDB saves export with their JSON-compatible metadata, including dates as ISO strings, without rewriting the save (#925).
- Headless play skips stylesheet imports whose feature conditions fail (#926).
- Automation YAML names unknown top-level fields and rejects the script (#927).
- Clearing all storage resets saved preferences across backends and restores defaults before restart hooks initialize the new run (#928).
- Circular passage includes stop at a local macro error so the surrounding passage still renders (#929).
- Headless inline modules can start with a JavaScript hashbang (#930).
- Reading storage statistics estimates the size of legacy saves without writing them back (#917).
- Headless play loads imports in head styles and Story Stylesheet before the author scripts that use them (#918).
- Resetting a form restores an initially unselected listbox and its bound value (#919).
- Dynamic links to special passages show an error before offering an action or running the link body (#920).
- Play sessions compile project directories whose names end in `.html` or `.htm` (#921).
- Settings explicitly changed in Story JavaScript persist under the story's IFID and take precedence over stored values during startup (#922).
- Overwriting an older IndexedDB save keeps its portable metadata and drops legacy fields that cannot be exported as JSON (#909). The Saves dialog rejects backups that refer to removed passages before adding them to the list (#915).
- Controls mounted in open shadow roots stay out of the keyboard tab order until their typewriter finishes (#910). Dynamic links that reappear keep generated action IDs unique (#914).
- Play sessions wait for CSS imported by linked stylesheets before running author scripts and initializing the story (#911).
- Settings changed in separate tabs persist independently (#912). Clearing saves preserves the new checkpoint written during restart (#913).
- Imports that refer to removed passages reject before replacing a working save slot (#897). Save metadata must round-trip through JSON across storage backends (#905).
- Controls inside a typewriter enter keyboard navigation once revealed (#898). Reader observations omit fully transparent authored text and controls (#907).
- One-shot transitions set in `afternavigate` apply to the following navigation (#899). Clearing storage removes outgoing restart-hook saves, and restarting during deferred startup releases readiness when the new passage renders (#900, #902).
- Play sessions can resolve relative head assets from a compiled story HTML file (#901).
- Failed dynamic links stay out of the action registry until their targets resolve, and a mounted control's action ID follows its authored selector (#903, #906).
- Failed automation assertions describe BigInts and cyclic values and let later steps run (#904).

- Observations read the mounted passage, and action waits finish when navigation removes the passage display (#885, #886).
- Failed slot writes restore the previous slot and remove the incomplete save (#887). The Saves dialog reports incompatible backup versions (#891).
- Invalid history limits leave the current history intact (#888).
- Headless author module errors after story readiness are delivered to the window (#889).
- Automation YAML rejects empty assertion mappings (#890).
- Watchers can see state changes during the first `StoryInit` (#892).
- The typewriter reveals full graphemes, including combined marks and joined emoji (#893).
- `PassageReady` and `PassageDone` each run once per navigation across multiple passage displays (#894).

- JavaScript transient-target lookahead reuses completed and unfinished bracket scans, avoiding quadratic rescanning of nested editor input while preserving long valid assignments (#880).
- Headless boots and play sessions capture deferred classic script URLs in encounter order, so later base changes cannot redirect an already encountered script (#881).

- Whole-story analysis handles wide markup bodies and branches without exceeding JavaScript's argument limit (#871).
- Whole-story analysis retains nested display and widget-argument ownership and indexes decoded text boundaries, avoiding quadratic searches across labels and attributes while preserving source offsets (#872).
- HTML attribute values leave a character reference that is cut off inside a longer name as written, as browsers do: `title="&centerdot x"` stays `&centerdot x` instead of becoming `¢erdot x`. The fix comes with `entities` 9.
- Whole-story shape analysis preserves unrelated missing-member advisories through read-only builtin array loops and widget argument transfers, while retaining uncertainty for aliases, calls and mutations (#869).
- Whole-story widget analysis indexes definition ownership and head offsets instead of rescanning every definition for each source (#865).
- Registered dialog close actions and contextual callbacks close their owning stack entry, while `Story.closeDialog()` continues to close the topmost dialog (#866).
- Reader observations and transcripts preserve nonbreaking and typographic spaces in normal text, including line-start indentation and native option labels (#867).
- Headless startup delivers the story's window `load` event once after author assets and the story API are ready, including in an already-complete host document (#868).
- Whole-story effects preserve missing-member advisories around proven harmless macro registrations and valid numeric-index display paths, while retaining arbitrary callback and mutation uncertainty (#863).
- Play sessions inherit Node host flags safely, including V8 heap flags combined with `--input-type`, while retaining module loaders and conditions (#857).
- Whole-story effect analysis includes executable `SaveTitle` function bodies and their prototype mutations (#858).
- Widget parameter analysis indexes incoming calls and propagates facts to dependents instead of repeatedly rescanning the full graph (#859).
- Headless HTTP module graphs support JSON imports with native import-attribute validation (#860).
- Headless author script execution shares browser-compatible type detection with tooling and formatting, including legacy JavaScript MIME aliases and inert parameter-bearing types (#861).
- Headless startup delivers author `DOMContentLoaded` callbacks after a single runtime boot, with loading and interactive states for classic and deferred scripts (#862).
- Twine editor highlighting no longer replays comments in retained macro openers across subsequent lines.
- Builtin macros remain callable outside custom parents that declare their names as companions, preserving builtin argument checks and contextual branch behavior (#853).
- Wide array literals in mutations no longer exceed the host's argument limit during input analysis (#843).
- QuickSave and QuickLoad actions reject on storage failures so automation reports failed steps, while buttons and hotkeys keep showing the error without unhandled rejections (#844).
- A throwing `beforeload` hook leaves gameplay in its original playthrough, including queued saves and hook backups (#845).
- The npm package now requires `preact` `>=11.0.1 <11.2.0`. Preact 11.2.0 and 11.3.0 fail to render a passage whose elements sit below a custom element that has its own `is` property (Chromium throws "The custom element registry and "is" option can't be set at the same time"), and the previous `^11.0.1` range let projects install them.
- Mutations that store an existing object under a symbol key keep working with Immer 11.2.14 and later, which skip symbol-keyed fields when finalizing unless strict iteration is on; the store and mutation working copies now turn it on, so no revoked draft is left in story state (#810).
- Object-valued local assignments preserve source identity for untouched loop items and widget arguments, including aliases and subsequent native membership checks, while actual local edits remain isolated. Captured values survive commit subscribers replacing or removing newly assigned sources (#840).
- Static macro discovery reuses enclosing-function results across nested lexical scopes, bounding ancestor traversal without changing scope or declaration-order semantics (#841).
- Widget argument analysis and passage references exclude implicit body parameters consistently with runtime registration (#839).
- Reader observations preserve CSS `white-space: pre`, `pre-wrap`, `break-spaces` and `pre-line`, including inherited styles, normal overrides and mixed whitespace boundaries in passages, dialogs and StoryContext (#835).
- Reader observations separate CSS block elements and block controls, including stylesheet-defined custom elements, while keeping inline and contents boxes contiguous (#836).

- Registered array subclasses restore own elements over inherited getters and setters without invoking them, preserving holes, cycles and aliases (#829).
- Registered Array, Map, Set, Date and RegExp subclasses retain enumerable symbol metadata through cloning, equality, structural sharing and mutation commits (#830).
- Closed-details visibility shares a first-summary index across each observation and modal-focus traversal, avoiding repeated sibling scans while reflecting live DOM changes (#831).
- Read-only mutation computations preserve object identity between locals and their story, temporary or transient sources, including native array membership queries; code that may edit an input retains isolated local copies (#832).

- Markdown rendering and passage formatting bound failed inline HTML scans to the actual paragraph or table cell, even when a later paragraph contains a closer (#824).
- Authored block HTML, including block content in authored links and other transparent containers, stays outside generated Markdown paragraphs, preserving direct children in mixed text/block flex and grid layouts (#825).
- Headless boots and play sessions let suspended author modules yield to later modules and story readiness while retaining native dependency evaluation, and stop startup if a module fails before boot (#826).
- Static macro discovery indexes visible bindings across independent scopes that reuse the same local configuration name, including write invalidation (#827).

- Native input values containing literal, escaped or entity-encoded braces keep reader edits across unrelated updates and restore authored defaults on form reset (#818).
- Headless boots and play sessions await external author stylesheets before dependent head scripts and story defaults, resolve their URLs against the document base, ignore empty stylesheet URLs, and report loading failures (#819).
- Loop rows refresh mount-time locals when same-description symbols or same-name callbacks are replaced, including nested values, while observations retain portable descriptions (#820).
- Cached passage bodies, attributes and labels reparse when macro pairing metadata or widget block classification changes; ordinary state updates retain parsed node identities (#821).
- MathML attribute names follow HTML foreign-content normalization, including `definitionURL`, so mixed-case `ENCODING` selects native HTML children in `annotation-xml` (#822).

- Loop item identities include enumerable symbol-keyed fields, so external transient updates, additions and deletions refresh mount-time locals (#814).
- Headless boots and play sessions load HTTP(S) author modules and resolve inline and external dependencies against their document/module URLs, including redirects, cycles, dynamic imports and base changes by preceding classic scripts; inline `import.meta.url` uses the document base (#815).
- Shorthand object properties and destructuring retain the exact keys of digit-leading variable names instead of interpreting them as JavaScript numbers or invalid tokens (#809).
- Mutation commits preserve enumerable symbol-keyed additions, updates and deletions in transient, temporary and local objects, including nested values, mixed string keys and shared references (#810).
- Headless boots and play sessions retain compiled head assets and initialize author scripts before story defaults, including twee-ts `modules` and `headFile` assets, while excluding the compiled runtime script (#806).
- Widget text forms omit parsed HTML comments in labels, tooltips and observations, including forwarded children, while preserving literal comment-shaped strings (#807).
- Modal keyboard traversal and autofocus skip generic elements with empty or invalid `tabindex` while retaining native controls and editing hosts (#795).
- Explicit companion-named widgets and macros render outside their consuming parents, including in attributes and labels; actual branches retain their parent semantics (#796).
- Static macro discovery walks deeply nested unbraced statement scopes without exhausting the call stack (#797).
- Passage formatting leaves markup beyond the supported nesting limit unchanged before recursive tree walks (#798).
- Tolerant markup recovery shares indexed link and comment delimiters across parse attempts instead of repeatedly scanning malformed-link suffixes (#265).

- HTML and MathML element names are normalized before rendering, so uppercase and mixed-case markup creates native controls and mathematical elements (#787).
- Native form resets restore macro input defaults and synchronize their story bindings and observations, including checkbox, radio and listbox controls, while preserving newer binding writes made before reset synchronization completes (#788).
- Adjacent macro flags are consumed independently of their declaration order, preserving positional arguments and tooling spans (#789).
- Passage formatting bounds whitespace suffix checks while preserving Markdown hard breaks and literal whitespace (#790).
- Raw JavaScript body parsing indexes potential closers, including absent ones, instead of rescanning every unclosed opener's suffix (#791).
- Reader observations trim trailing whitespace in linear time while retaining preformatted indentation and interior whitespace (#792).

- `PassageReady` watchers no longer become persistent interface watchers when loading an earlier checkpoint (#547).
- Reader observations resolve absolute and relative same-document SVG `<use>` URLs while excluding external documents (#764).
- Registering or redefining settings refreshes the Settings button and mounted controls, including during deferred startup, without emitting `settingchanged` (#782).
- Widget registration and discovery reuse one effective macro parameter lookup per scan instead of rebuilding it for every body call (#783).

- Input-triggered watchers that replace loop rows now initialize the replacement rows' locals and mount-only macros, while ordinary input edits preserve focus (#778).
- Static macro discovery indexes identifier occurrences and lexical scopes across distinct configuration names, and bounds mutating-callee checks instead of rescanning script prefixes (#779).
- Modal Tab traversal and autofocus skip `display: contents` candidates while keeping their focusable descendants reachable in both directions (#780).

- Copied class fields shadow inherited accessors without invoking them, including registered built-in subclasses and structural sharing (#773).
- Root-level `Story.set()` copies mutable inputs into state, preserving aliases while protecting live state and recorded history from later caller mutations (#774).
- Modal keyboard traversal and autofocus include controls revealed by CSS overrides of `hidden`, while continuing to skip hidden and inert controls (#775).
- Dialog passage bodies preserve unpaired quotes and apostrophes; runtime and validation share the reader for optionally quoted names (#776).

- Reader observations exclude text, actions and errors inside `content-visibility: hidden` subtrees where layout containment applies, including dialogs, shadow trees and `StoryContext`, while retaining visible inline and `display: contents` content (#767).
- Reader observations honor author CSS that shows elements with the `hidden` attribute, while preserving unrevealed `hidden="until-found"` contents (#768).
- Typewriter observations expose only the revealed text and errors, offering choices after their labels are revealed, consistently in browsers and headless sessions (#769).
- Page refresh restores sessions containing classes registered in `StoryInit`, including when initialization navigates before restoration (#762).
- Reader observations honor CSS rules and later inline declarations that override `display:none`, retaining visible text, actions and errors (#761).
- Inline SVG applies HTML's known SVG name adjustments, preserving gradients, viewport attributes and HTML inside lowercase or mixed-case `foreignObject` markup (#763).
- Reader observations include text rendered by local SVG `<use>` instances in order, with bounded expansion of nested references and visibility inherited from each instance's use host (#764).
- Multiple passage displays share each navigation's one-shot transition, including when passage tags override it (#765).

- Outgoing snapshot controls no longer belong to live or cloned forms, keeping obsolete values and required fields out of live submissions and validation (#757).
- Named details accordions in outgoing snapshots retain their open state independently of incoming accordions in the same group (#758).
- `{cycle}` shows “Choose an option” for a nullish binding until the first click selects the first option, keeping the displayed selection consistent with story state (#759).

- A `StoryInterface` that writes `{passage}` with selectors or in another case (`{#passages passage}`, `{Passage}`) no longer logs the warning that it does not contain `{passage}`. The check reads the markup of the `StoryInterface` passage instead of searching for the literal text (a `{passage}` inside a widget or an included passage is still not looked into), so an escaped `\{passage}`, or the text in an attribute value or a comment, now does warn. The documented example `{#my-story .custom-story passage}` was not markup (selectors are written without a space between them) and is corrected to `{#my-story.custom-story passage}`.
- Navigating no longer keeps memory: a passage shown inside an element of the story interface held the DOM nodes, event listeners and component state of the passage before it, so each navigation added to them for the rest of the session. A passage's content, header, footer and done passages are drawn by components that Preact compares instead of vnodes kept between renders, and the passage on its way out is drawn again from the props it was shown with.
- `{set}`, `{do}`, `{unset}`, `{goto}`, `{computed}` and the render count of `{include}` no longer run when they mount in a passage that was already left. State changed just before a navigation (`Story.set` then `Story.goto` in one tick, or a link that sets a variable and goes on) could show a branch in the passage on its way out, whose code then ran against the destination's state and failed on the temporary variables it no longer had.
- Bracket links recognize interpolated selectors before skipping label expressions, keeping code operators out of link separators (#741).
- Reader observations omit non-rendered SVG metadata and definitions while retaining drawn text and foreign HTML (#742).
- Reader observations describe live native HTML control values, checkedness, and selected labels without requiring registered actions (#743).
- Outgoing passage stylesheets retain snapshot-scoped SVG rules without affecting incoming passage content (#744).
- Outgoing native radio snapshots preserve checkedness independently of live radio groups, including externally associated forms (#745).

- SVG transition snapshots traverse stylesheet rules once during alias installation and cleanup, avoiding repeated CSSOM enumeration for large stylesheets (#736).
- Twine highlighting indexes unfinished macro ownership instead of repeatedly searching earlier recovery errors (#737).
- Reader observations exclude SVG stylesheet and script bodies while preserving visible SVG text (#738).
- Native summaries and legends remain direct children of their containers after setup macros, preserving disclosure labels and enabled controls in disabled fieldsets. Later body macros retain their Markdown paragraphs and spacing (#739).

- Back and Forward revalidate their target after a navigation callback lowers the history limit, restoring the correct variables or safely cancelling when the target was removed (#732).
- Authored customized built-in HTML elements preserve their creation-time `is` option so their registered constructors and behavior initialize across renderer paths. Their `is` attribute remains available to attribute callbacks even when the component defines an `is` property, without repeating callbacks for unchanged attributes (#733).

- Malformed deeply nested template literals return positioned markup diagnostics instead of overflowing the lenient scanner's stack, including in unvisited passages at startup (#727).
- CodeMirror consumes highlighted spans with a cursor, keeping token emission linear for long valid passages and preserving copied line state (#728).
- Interface buttons and links register click bodies before rendering so a restart within that same body cancels its pending timers while synchronous code finishes in order (#401).

- Passage formatting preserves JSON, JSON-LD and other non-JavaScript script bodies, including literal whitespace and scripts nested in HTML (#722).
- Standalone tooling classifies the built-in `dialog` macro as a block without runtime registration (#723).
- Static macro discovery handles large flat scripts with many writes to one configuration variable without exceeding JavaScript's argument-count limit (#724).
- Twine highlighting partitions overlapping unclosed-error ranges, retaining span boundaries without repeatedly repainting long suffixes (#725).

- Modal focus traversals index radio groups once per DOM tree, keeping large dialogs responsive while respecting form ownership and live changes (#718).
- Formatting large HTML, script and SVG regions and wrapping long prose lines no longer exceeds JavaScript's argument-count limit (#719).
- Widget discovery accumulates large completed and incomplete definition lists without exceeding JavaScript's argument-count limit (#720).

- HTML formatting counts all real nested tags from the first region line and keeps multiline tags whole, preserving attributes and valid containers without adding extra closing tags (#713).
- JavaScript tokenizers skip repeated passage-prefix newline searches when starting at an offset, keeping valid macros on long single lines responsive (#716).

- Tooling exposes complete identifier replacement spans and source mappings at the cursor, including escaped suffixes in unfinished nested labels and attributes (#706).
- Tooling exposes contextual dispatch for unfinished macro heads, distinguishing genuine invocations from parent-owned clauses with effective metadata (#707).
- MathML keeps literal text and case-sensitive attributes through macro and widget bodies, and HTML integration points preserve HTML rendering and reactive content (#708).
- Twine highlighting probes unfinished HTML candidates with one shared parse instead of repeatedly tokenizing overlapping suffixes (#709).
- Play sessions snapshot request arguments when called, preserving queued values, requested names and transcript choices after caller mutation (#710).
- JavaScript parsing resolves modulo/transient ambiguity from parser context, including async-function operands, without repeatedly reparsing the full code prefix (#711).
- Raw JavaScript bodies find their closing macro delimiter after template interpolations containing class fields, preserving delimiter-shaped literal text.

- Async custom actions can flush rendered controls with `Story.waitForActions({ includeRunningActions: false })` without waiting for themselves; default waits still include running actions (#701).
- Session persistence refreshes cached PRNG history metadata after initialization or reseeding so reload and back navigation restore the correct seed (#702).
- HTML text-only elements preserve tag-shaped text and comment markers, including script and style strings and native textarea defaults (#703).
- Loop keys distinguish shared Date/RegExp objects from independent equal ones so changed aliases refresh initialized locals (#704).

- Twine's line mode retains enclosing macro and element context across lines so continued branch arguments match whole-passage highlighting (#699).
- Modal keyboard navigation includes radio buttons associated with a form through the `form` attribute (#688).
- Registered companion-named macros render in passages, attributes and labels while built-in choice controls retain their option clauses (#689).
- Formatter structural scans share the runtime's bounded Markdown tokenization, and markup parsing rejects unclosed comment openers without rescanning each remaining suffix (#690).
- Transcripts snapshot object-valued choices before actions run, preserving earlier choices when requests are reused or mutated (#691).

- Wide Markdown and placeholder paragraphs render without exceeding JavaScript's argument-count limit, including paragraph unwrapping (#681).
- Custom macros can share built-in branch names through their declared companion metadata, keeping custom branch arguments separate from built-in conditions (#682).
- Placeholder assembly joins source chunks once, avoiding repeated string flattening as element counts grow (#683).
- Stateless tooling indexes companion parents per metadata snapshot while respecting replacements, widget precedence and built-in value clauses (#684).

- Static tooling exposes `isSpecialPassage()` and diagnoses literal navigation to runtime-special passages while preserving include, dialog and replacement macro contracts (#672).
- Nested label and attribute validation and variable-reference collection share depth and work limits and flatten source-offset mappings (#673).
- Large shallow token batches, including recovery prefixes, avoid JavaScript's argument-count limit (#674).
- JavaScript syntax-tree analysis walks long expression and member chains without recursive stack overflow (#675).
- Inline macro and widget replacements of built-in blocks no longer require obsolete closing tags (#676).
- Observations include visible persistent interface errors once, retaining hidden, dialog, snapshot and StoryContext filters (#677).
- Computed targets and direct story, temporary and transient setters preserve changes between positive and negative zero (#678).

- HTML formatting preserves Markdown paragraphs, hard breaks and block structure inside containers without parsing placeholder-only bodies as Markdown (#663).
- Inline scripts render as script text and execute with either paragraph setting, while outgoing snapshots remain inert (#664).
- Listbox and cycle independently retain their shared option markers when the other macro is replaced (#665).
- Variable references include reads in computed unset receivers and decode escaped receiver roots and member identifiers (#666, #668).
- Markup deeper than 256 HTML elements and block macros reports a positioned validation error before recursive AST construction (#667).
- Computed targets use the shared reference parser to decode supported escaped root names (#669).
- Root story and transient assignments preserve signed zero through both Story.set overloads (#670).

- Custom replacements of branching macros retain their bodies, selectors and declared companions (#656).
- Tolerant markup recovery indexes damage intervals when filtering pairing diagnostics, avoiding quadratic scans (#657).
- Automation variable and action getters protect mutable story values and recorded history while preserving snapshot aliases (#658).
- Observations follow open shadow roots and slot distribution, omit unslotted controls and unused fallback, and include rendered shadow errors (#659).
- Stateless tooling drops superseded block and companion metadata with case-insensitive replacement precedence (#660).
- Code attributes resolve escaped variable roots consistently with text attributes and tooling (#661).

- Tooling includes sigilless and escaped input bindings in complete variable-reference lists, with decoded paths and editable root spans from the runtime's shared `parseBoundVariable` reader (#654).

- Forwarded click bodies and replacements of synchronous builtin macros retain asynchronous work until their owner leaves (#646).
- Tooling drops superseded parameter and variable-binding metadata and applies builtin conditional and dialog rules only to builtin implementations (#647, #648).
- Plain numeric passages render without quadratic ordered-list probing (#649).
- Action visibility follows shadow hosts and assigned slots, including hidden/inert ancestors and closed details (#650).
- Strict code-attribute parsing and tolerant malformed-tag recovery share indexed brace feasibility checks, including sources with a trailing brace, without repeatedly scanning passage prefixes for fallback diagnostics (#265, #641).

- Tooling distinguishes genuine builtin `do` execution from replacement macros by registration provenance, so ignored raw bodies do not create phantom macro definitions, variable references or code completion contexts (#644).

- Save hooks retain explicit writes across nested backup saves and release captures when a hook fails (#638).
- Tooling bounds unmatched markup closer searches, bracket recovery during macro discovery, and code-attribute scans without possible interpolation closers (#639, #640, #641).
- Widgets named after built-in companions, such as `option`, render in passages, attribute values and link labels (#642).
- Restart and save load use incoming-only transitions regardless of history length or position (#643).
- Formatting preserves significant whitespace in standalone and embedded SVG text (#569).

### Added

- Navigation events say how the story moved: `beforenavigate` handlers receive `(passageName, kind)` and `afternavigate` handlers `(to, from, kind)`, where `kind` is `'navigate'` for a navigation that records a new moment (a link, `{goto}`, `Story.goto()`, a watcher's goto) and `'back'` or `'forward'` for a move through the history (`Story.back()`, `Story.forward()`, the `{back}` and `{forward}` buttons). The type is exported as `NavigationKind`. Handlers that take fewer arguments are unaffected.
- `Story.history` reads the history: `length` (the moments kept), `index` (the current moment), `passage(index?)` and `variables(index?)` (the variables recorded on entering a moment, which Back and Forward restore, as a frozen copy). An index the history does not hold throws a `RangeError` naming the valid range. Stories ported from SugarCube can use these in place of `State.length`, `State.size` and `State.index`.
- `dialogclose` event: `Story.on('dialogclose', (passage) => …)` fires once for each dialog that closes, whichever way it closed (the `✕` button, Escape, a backdrop click, `Story.closeDialog()`, `Story.closeAllDialogs()`, a restart, leaving the passage of an open `{dialog}`), with the passage `dialogrender` gave for it. It fires after the dialog is removed from the DOM (a passage transition may still show an inert copy of the outgoing passage, dialog included) and focus has returned to the element that had it before the dialog opened, so a handler can release what it set up in `dialogrender` or move focus, and `Story.isDialogOpen()` inside it is `true` only if other dialogs are still open. Dialogs that close together fire innermost first. A story ported from SugarCube can use it where it listened for `:dialogclosed`.
- `Story.recordMoment()` records the story variables as they are as the state of the current moment, without navigating: a page refresh, a save made on the passage and loaded, and Back/Forward then restore a change made on the passage (in a dialog opened over it, say) instead of the state on entering it. It writes the session, drops the moments after the current one when the player had gone back, keeps the moment's entry PRNG state, and takes its place in program order inside running code.

- Tooling exports `macroCalls(source, macros?)` to distinguish macro/widget invocations, parent-consumed value clauses and declared branches with original source spans and owner tokens (#680).

- Public tokenizers accept effective macro and widget metadata through `options.macros`, exposing live calls inside widgets named `do` with original offsets and tolerant recovery (#652).

- Completion contexts expose enclosing string, attribute and link containers so editors can encode replacements in unfinished labels while retaining decoded source offsets (#651).

- Tooling: `completionContext(source, cursor, macros?)` exposes executable cursor contexts in unfinished markup, including nested labels, attributes and template interpolations, with source offsets (#632).

- Tooling exports the runtime’s `parseCode` with executable read/write roles, tolerant `macroArgumentSpans`, and identity-preserving `effectiveWidgetDefinitions`. Published widget metadata includes `holds`, `badHolds` and `ToolingMacro.widget` (#574, #589, #610).

- Tooling (`@rohal12/spindle/tooling`): `formatPassage(body, { kind?, prettier?, prettierOptions?, isBlock?, isDedentingSubMacro?, maxLineLength? })` formats the text of a passage: block macro bodies indented, trailing whitespace removed, `<script>` and HTML blocks formatted with an injected Prettier, and everything the runtime executes (macros, links, `{do}` bodies, multi-line template literals) kept as written, in the line endings of the text.
- Tooling (`@rohal12/spindle/tooling`): `validateStoryMarkup(passages, macros)` and `collectStoryPassageReferences(source, macros)` take the macros to check against and keep no state, so one process can analyse several projects; `builtinMacros` is the built-in macro list as data, loaded without `fs` so a bundler inlines it (`getMacroRegistry()` read `macro-registry.json` next to the file, and was empty in a bundle) (#446).
- Tooling: a `MarkupDiagnostic` has a stable `code`, the `start` and `end` of the offending text in the passage's content, and `data` naming what it is about (the macro, the passage, the closest known name); a `MarkupError` has `code`, `end` and `data` too (#447).
- Tooling: `pairMarkup(tokens, options)` pairs the flat tokens into a tree with the spans of the opening tag, closer and branches, and returns every unclosed, mismatched or stray tag instead of throwing; `isBlockMacro` is exported. `parseMarkup` builds its AST from the same pairing, so the runtime and tooling agree (#448).
- Tooling: `parseDeclarations(content, sigil?)` reads a `StoryVariables` or `StoryTransients` passage without evaluating it or throwing: every declaration with the spans of its name and value, a `schema` for static initializers, and every error with its offsets; `parseStoryVariables` reads with the same grammar (#449).
- Tooling: every markup token says where its parts are: a macro's name and arguments, a link's label, a variable's name, an expression, the selectors, an HTML tag's name and each attribute's name, value and quote, as written (`attributeSpans`); a text token that is an HTML comment says so (#450).
- Tooling: `passagePieces(source, macros?)` returns which parts of a passage are code, passage names, text with markup of its own and malformed arguments, with UTF-16 offsets into the source, also for the markup in labels and attribute values (and over the escapes of a quoted string: `pieceOffset`). The story-start check and `collectPassageReferences` read the same pieces, so the latter now also finds the passages named in labels (#451).

- Tooling: `widgetDefinitions(passages, macros?)` lists the widgets a story defines as the runtime registers them (name, `@` parameters, whether the body renders `{@children}`, and the offsets of the opening tag, the name and the closer), tolerant of half-typed definitions; `parseWidgetDef(rawArgs)` is exported. The runtime's startup reads definitions with the same code (#462).

- Tooling: `variableReferences(source, macros?)` returns the `$`/`%` variable references a passage evaluates with their dotted path and span, and `validateVariableReferences(passages, declarations, macros?)` checks them as the story start does (undeclared variables, fields of primitives), with codes and offsets. The story start reads references with the same code, with its messages unchanged (#464).
- Tooling: `discoverMacros(source)` reads what the `defineMacro` and `Story.defineMacro` calls in JavaScript declare (name and its offsets, `block`, `subMacros`, typed `parameters`, `interpolate`, `storeVar`) without running it, tolerant of half-typed code (#468).
- Tooling: `variableReferences(source, macros, { all: true })` also returns the variable named by a `variable` parameter (the target of `{unset}` and `{computed}`) and the `{$name}` in the selectors of a link, display or expression, which rename and find-references need; the default list, which the story start checks, is unchanged (#468).
- Tooling: `validateStoryMarkup(passages, macros, { tolerant: true })` reports every problem of a passage (all malformed and unpaired tags, and the unknown macros, code syntax errors, argument errors and unknown passages in the markup around them), not only the first malformed or unpaired tag; without the option nothing changes (#469).
- Tooling: `parseDeclarations` reports a `syntax` error, with the offset of the problem, for an initializer the runtime cannot compile (#466).
- Twine editor extensions: the format's `format.js` carries a `hydrate` that adds, in Twine 2.4 and later, syntax highlighting for Spindle markup in the passage editor (a CodeMirror 5 mode on the tooling's tokenizer), dotted story-map lines for the passages named by `{goto}`, `{include}`, `{link}`, `{dialog}` and `{watch}`, and a toolbar with snippet menus (Links, Logic, Variables, Inputs, UI), **Check** (underlines the problems of the passage) and **Format** (`formatPassage` with a bundled Prettier). `format.js` grows by about 1.1 MB; compiled stories are unchanged. Twine's **Use Editor Extensions** setting turns them off. See [Twine Editor Extensions](docs/twine-editor.md).

### Changed

- Deleting a save in the save dialog asks for a second press on the same button instead of the browser's confirmation box. The first press turns the button into "Press again to delete" (class `is-armed`, `data-armed="true"`, announced to screen readers); moving on, pressing Escape or waiting a few seconds puts it back. Styles can mark the armed state.
- **Breaking:** Node entry points now require Node.js 24 or later. The optional compiler peer and development compiler now use twee-ts 2.x, including its resolved project configuration paths (#612).
- Documentation covers null defaults, computed loop locals, the four merged variable scopes, passage lifecycle hooks, loading controls and save/settings dialog customization (#603–#606).

- **Breaking:** Play sessions require explicit `trusted: true` before executing story code, which has unrestricted access to host Node APIs. Worker threads and happy-dom do not provide a security sandbox (#583).
- **Breaking:** `{link}`'s target is a passage name as in `{goto}`: a quoted string or an expression, so `{link "Go" $dest}{/link}` navigates to the passage `$dest` names. A quoted name is checked when the story starts; an expression naming a missing passage shows an error in place.
- **Breaking:** an argument that must be a quoted string and isn't (`{link Go north}`, `{option Red}`, `{watch $x > 0}`) is an error, reported when the story starts and in place when rendered, instead of being dropped or read loosely. An optional quoted string at the end (`{meter $hp 100}`) may still be left out.

### Fixed

- Macro and widget bodies preserve leading and trailing whitespace separating surrounding prose, including conditional branches in passages without `nobr` (#634).
- Play sessions expose properties authored on `window` as bare globals and provide timer-backed idle callbacks with cancellation (#635).

- Saves replay earlier watchers consumed during passage entry, preserving their effects and equal-priority order while retaining later player removals. Watcher effects already recorded by navigation are not replayed twice (#627).
- Loading trims imported history before expanding variable snapshots and retains sharing between repeated namespaces (#628).
- Twine reference callbacks filter bracket links with linear lookup work (#629).
- Startup widget discovery finds forwarded children through widgets that replace `do`, including inside labels and attributes (#630).
- Static macro discovery bounds config nesting and skips deep values without exhausting the call stack (#631).

- Widgets named `if`, `switch`, `timed` or `do` preserve their invocation markup and selectors, including calls during `StoryInit` validation; tooling also reads a `do` widget's child links and variables (#620, #621).
- Static macro discovery reuses binding facts and parsed configuration literals when many registrations share one object (#622).
- Validation bounds optional name-suggestion work and indexes source positions for passages with many diagnostics (#623, #624).
- Dialog keyboard navigation visits authored open shadow roots and slotted controls, restores shadow-root openers, and enters iframe controls during initial focus even when the frame loads later (#625, #460).

- Outgoing transition snapshots retain native Markdown styling, authored ID styles, important declarations, generated content and list marker colors without restoring authored IDs (#615).
- Outgoing SVG snapshots use fresh local IDs and preserve gradients, clipping, masks, filters and both modern and namespaced fragment references, including definitions in templates and open shadow roots. Reused artwork retains inherited colors, `currentColor`, stylesheet precedence and passage-local styles (#616).
- Variable and transient initializers may end with JavaScript line comments in both story startup and tooling validation (#617).
- Widgets override same-named macro argument, special validation and variable-binding metadata, including widgets without `holds` declarations (#618).

- Object-path writes preserve changes between positive and negative zero in Immer drafts, including array elements.
- Story startup validates other passages' variable references after StoryInit applies macro overrides, while checking StoryInit before executing it (#601).
- Outgoing transition snapshots use passive stand-ins for custom elements and ordinary native elements for customized built-ins, avoiding repeated constructors and connection callbacks while preserving generated pseudo-element content. Embedded documents inside open shadow roots also become passive placeholders (#607).
- Prose wrapping keeps inline HTML tags intact, preserving attribute values and JavaScript event handlers (#608).
- Tooling validates widget arguments against the effective closed definitions, including StoryInit overrides regardless of passage order (#609).
- Formatting checks placeholder counts in one document pass and advances through HTML tags in source order, avoiding quadratic scans in passages with many interpolations (#611).

- Loop rows reconcile before their computed expressions react to new story state, avoiding evaluations with indices removed by a shrinking array (#596).
- Formatting restores Spindle and SVG placeholders in one pass, preserving literals that spell other placeholders; HTML with ambiguous SVG markers stays as written (#597).
- Navigation gives way to a redirect or history traversal performed by a `beforenavigate` callback, without recording the superseded destination (#598).
- Unsubscribing runtime event handlers releases their captured data immediately instead of retaining it until restart (#599).
- Code and passage-reference checks scan plain-text `{do}` and `{dialog}` bodies without repeatedly visiting earlier tokens (#600).

- Sparse story arrays are cloned, compared, shared, keyed and revived by populated indices. Saves refuse arrays longer than 1,000,000 elements, including those held in non-enumerable array indices and Error messages or custom fields, before replacing live state, bounding downstream array scans during loading (#591).
- Prose wrapping preserves the source line when new breaks would introduce Markdown headings, lists, quotes or other block syntax (#592).
- Simple variable displays and bound controls retain outgoing values until transition snapshots are captured (#593).
- Space-separated widget arguments accept leading-dot numbers, including signed forms such as `-.5` (#594).

- Malformed sparse save histories and watcher lists are rejected without expanding their declared length into dense arrays (#584).
- Formatter line mapping indexes source offsets and searches overlapping Markdown spans, avoiding quadratic scans across repeated constructs (#585).
- Mixed-case `{DO}` and `{Do}` bodies retain JavaScript literal whitespace and are excluded from prose wrapping (#586).
- Automation fails before running steps when its start passage is missing or special; valid starts may still redirect (#587).
- Input bindings decode escaped root and member identifiers before reading or writing story variables (#588).

- Passage wrapping preserves Markdown headings, tables and other structures whose line breaks carry syntax (#575).
- URI autolinks such as `<mailto:support@example.com>`, `<tel:12345>` and `<urn:isbn:12345>` reach the Markdown renderer without being mistaken for unclosed HTML tags during story validation; URI-shaped passage text, attributes and labels keep their interpolations active (#576).
- Observations omit stylesheet-hidden text and errors in passages, dialogs and `StoryContext`, and reflect later CSS visibility changes (#577).
- Observed action values are detached, JSON-serializable snapshots, with stable text descriptions for BigInt, cycles, symbols and other non-JSON values (#578).

- Imported saves remap playthrough IDs already owned by another story; deleting a playthrough removes only that story's saves and slots (#562).
- Outgoing passage snapshots remove inline event handlers before resources can load or fail again, keeping transitions from changing destination state (#563).
- Custom sub-macros build the documented branches in the runtime and tooling; replacing a parent releases companions that no other parent declares, with indexed companion lookups keeping parsing fast (#564, #571).
- Observations omit hidden and collapsed controls, initialization and detached click bodies publish no actions, and action execution respects native disabled fieldsets and the first-legend exception. Dialog controls use their own visibility and native disabled state when another view shares an authored action ID (#565, #566).
- Passage formatting preserves literal tabs, trailing whitespace and long lines in fenced code and whitespace-sensitive HTML, including nested tags and Markdown list continuations (#567, #569). Formatter bundles use the DOM-free Markdown entity decoder so editor extensions and Node tooling still load without a document.
- Changed shared graphs produce bounded structural diffs while preserving aliases and target-only fields; literal NUL-prefixed keys no longer collide with internal collection-entry paths (#568, #570).

- Imported saves cannot introduce executable watcher conditions or actions: saved watchers must match definitions supplied by the running story before they are restored (#545). Passage and dialog watchers no longer inherit persistent interface ownership when loading early checkpoints (#547).
- Outgoing passage snapshots replace iframe/object/embed browsing contexts with passive placeholders, so transitions never reload their scripts (#546). Dialog keyboard handlers follow document replacement in nested same-origin iframes (#557).
- RegExp saves preserve primitive cursor values, including fractional numbers, `NaN`, infinities, strings and negative zero. Object-valued cursors are refused before a slot can be overwritten (#548).
- StoryContext rejects `{unwatch}` and `{widget}` definitions, includes contribute no gameplay render counts, and expression evaluation leaves seeded gameplay randomness unchanged across initial and reactive renders (#549–#551).
- Variable display conversion and field-access failures render local errors; inline expression failures use the same error representation and appear in observations (#552, #555).
- Replacing a custom block macro with an inline definition updates parser classification without removing separately owned block registrations (#553).
- Observations handle BigInt and cyclic control values, hide closed-details bodies and their errors, and separate table cells and rows (#554, #556, #558).

- `{dialog}` buttons are registered as `open-dialog` actions (`open-dialog:"View Inventory"`, or the `#id`), and the `✕` button of an open dialog as a `close-dialog` action while it is shown, so `Story.getActions()`, `Story.performAction()` and automation scripts can open author dialogs and close any dialog, including one opened by `Story.openDialog()`, a `{watch}` or the menubar (#540).
- The outgoing passage of a crossfade or fade-through keeps what the player left on screen: every selected option of a multiple `<select>` (#525), the frame and position of a `<video>` (drawn into its poster; the clone stays muted and paused; a video with no decoded frame or a canvas-tainting cross-origin source keeps its own poster) (#536), the position of `<audio>`, an indeterminate checkbox, and the scroll offsets of scrolled elements.
- Closing stacked dialogs together (`Story.closeAllDialogs()`, nested `{dialog}`s, two `Story.closeDialog()` calls in a row) returns focus to the original opener instead of dropping it on the page; focus that author code moved elsewhere is still left alone (#529).
- A dialog opened from a control inside a same-origin iframe (also a nested one) returns focus to that control when it closes, instead of the iframe element; the frame itself takes it when the control is gone (#530).
- A `beforesave` handler's `Story.set()` of an array's `length` or of an index past its end is stored in the save as the value it set, in every save on the passage, not as a relative diff that doubled the length or dropped the element (#515).
- An `afterload` handler that draws random numbers and navigates leaves the entered passage's recorded PRNG position equal to the one it renders from, so saving and loading it replays the same rolls (#535).
- Going back or forward with a `beforenavigate` handler that restarts, loads or navigates drops the traversal instead of throwing or mixing the variables of one moment with the passage of another; a navigation requested while a restart or load happens in its `beforenavigate` handlers, and the navigations deferred past an `afternavigate` handler that restarts, are dropped too; a `beforesave` handler that restarts or loads rejects the save instead of storing one that mixes the two games (#516).
- A restart (or load) issued from a `beforeload` handler wins over the load that emitted it, instead of the load being applied over the restarted game (#517).
- `{unset $data["field"]}`, `{unset $list[0]}` and `{unset $data[$key]}` delete the field or element in every namespace, as `{unset $data.field}` does, instead of doing nothing; a target that is not a variable path (`{unset $data["a"] + 1}`, `{unset $a, $b}`) is a macro error (#524).
- A keyword-like name after `?.` (`a?.of`, `a?.yield`) ends an operand as after `.`, so `x?.of / 2` divides and `x?.of⏎%p` takes the modulo instead of reading a regex or a transient, in the expression engine and in tooling (`discoverMacros` no longer loses the macros after such a line) (#521).
- Generated namespace bindings are `__variables`, `__temporary`, `__locals` and `__transient` (and `__fns`), so an authored `variables`, `locals`, `random` etc. no longer captures a `$`/`_`/`@` reference or clashes with the generated function. The public `transform()` output from `@rohal12/spindle/tooling` changes from `variables["x"]` to `__variables["x"]` (#492).
- Tooling: `discoverMacros` skips regex literals (`/}/`, `/[)]/`) and ends a line comment at any JavaScript line terminator (CR, U+2028, U+2029 too), so a macro whose method contains one is still found with its `block` (#493); a config variable is the declaration its call sees (the innermost, in scope, before the call unless the call is in another function), and a parameter, pattern, assignment or second declaration of the name makes it unknown instead of reading another declaration's config (#494).
- Tooling: `discoverMacros` reads a config declared after the first item of a `const`/`let`/`var` list (#531); ends the `let`/`const` of a `for` header with the loop, also an unbraced one (#532), and gives a `var` in a class static block a scope of its own (#537); reads no config after a destructuring, logical or compound assignment, `++`/`--` or `for (config of …)` (#533), or after a write to its `name`, `block`, `subMacros`, `parameters`, `interpolate`, `storeVar`, `merged` or `description` (#538); and reads a property that a later spread of an object literal sets again, and drops one that a later accessor, method, shorthand, computed key or other spread can set, instead of the earlier literal (#534).
- Tooling: `parseDeclarations` gives a `number` schema to an unsigned `Infinity` and to a signed `NaN` (#509), and keeps object fields whose numeric key has a decimal point, a signed exponent, a separator or a radix (`{ 1.5: 1 }`, `{ 1e+2: 1 }`), named as the runtime names them (#510).
- `parseDeclarations` agrees with the runtime on initializers: `{ a: undefined, a: 1 }` and a call such as `function () { return 1 }()` are no longer reported as unsupported; `void 0` is `undefined`; `+1n` is reported as the evaluation error it is; a message names the value the runtime finds, as `parseStoryVariables` throws it; and an object with a spread, a computed key or a later member that is not static has no field a later member can replace (#466).
- `widgetDefinitions` reports `block: true` for a widget whose `{@children}` is in an HTML attribute value (`<p title="{@children}">`), as the runtime and the docs do (#467).
- Parameters of a `{widget}` separated by commas (`{widget "Box" @a, @b}`) are read as `@a` and `@b` by the runtime and by tooling, instead of `@a,` (#470).
- The `from` and `to` values of a `variableChanged` event are read-only like `Story.get()` results (a `Date`, `URL`, typed array or registered class instance is a copy), so a callback can no longer change live state or recorded history through them (#518); the event compares values with SameValue and entries by presence, so an unchanged `NaN` is no longer reported on every store update, `0` to `-0` is a change, and adding or removing a variable holding `undefined` is reported (#519).
- Saving from a tab whose playthrough another tab deleted stores the save in a playthrough that exists (the story's current one, or a new one) and moves the tab to it, instead of grouping the save as "Unknown Playthrough (current)" for good (#527).
- Tab in a dialog steps through the segments of a native date, time, datetime-local, month or week input before moving on (#461), and enters the controls of an iframe, at its first (or last, with Shift) control, instead of its empty body (#460).
- Dialogs have an accessible name: the built-in Saves and Settings dialogs their label, a story dialog its first heading, or else its passage name (#456).
- A `{button}` or `{link}` click body made of plain macros is released once it has run, instead of being kept, with its detached nodes, until the control goes away; bodies that may still be working (a `{timed}`, a widget) are kept as before (#458).
- An HTML comment in a table body or before a `<details>` summary no longer wraps the rows in paragraphs or hides the summary (#459).
- `{type}` renders inline Markdown (`**bold**`, links, images) in its content (#455).
- `{settings-controls}` follow changes made with `Story.settings.set()` and by other views (#454).
- The CSS in a passage `<style>` keeps character-reference lookalikes as written (`?theme=dark&notch=1`, `content: "&amp;"`) (#453).
- A save dialog open in another tab lists a save created, renamed, imported or deleted there, including one in no slot (#445).
- Tab moves through the native controls of an `<audio controls>` or `<video controls>` in a dialog before moving on to the next control, instead of skipping them (#444).
- A localStorage save that fails to store (a full quota) puts back its record and index entries, so no record is left that the save dialog cannot list and clearing the story cannot delete (#443).
- Two saves chosen in the save dialog before the first is read load in order: the one chosen last wins, also over a `Story.load()` issued after (#442).
- A bracket link whose label holds markup with a separator in its code (`[[{if $key || $lockpick}Open{/if}->Hall]]`) splits at the separator outside the label's markup (#441).
- HTML comments in a custom `StoryInterface` (and in SVG content) are hidden, as in a passage (#421).
- HTML inside an SVG `<foreignObject>` keeps its boolean attributes (`checked`, `disabled`), including inside a nested `<svg>` (#420).
- A `{watch}` in `StoryInterface` keeps watching after a checkpoint saved in `StoryInit`, before the interface mounted, is loaded; a `once` or `{unwatch}`-removed watcher stays removed in later saves (#419).
- A `{for}` list remounts an iteration whose `URL`, `URLSearchParams`, `Error`, buffer, typed array or boxed primitive item was replaced by one with other contents (#418).
- A `{@children}` in an HTML attribute or a macro label (`<span title="{@children}">`, `{button "{@children}"}`) makes a widget a block widget, so it takes a closing tag (#417).
- Saves a `beforeload` handler issues during a load from a slot belong to the playthrough being left, not the loaded one (#416).
- An input macro bound to a temporary variable or a local (`{textbox _name}`, `{textbox @name}`) shows an error, as one bound to a transient variable does, instead of reading and writing a story variable literally named `_name` (#414).
- Native `<audio controls>` and `<video controls>` are tab stops of a dialog, so a dialog holding only a media player no longer traps Tab on its Close button (#413).
- Assigning an object to, or from, an own field of a registered `Map`, `Set`, `Date` or `RegExp` subclass instance (`{set $state.bag.selected = $state.item}`) keeps the identity of the object, as it does for plain objects (#412).
- A `{button}` or `{link}` in a `{for}` loop whose body edits the loop's item no longer remounts the iteration, so its `{timed}` or `{repeat}` finishes and the control keeps focus (#411).
- A `{repeat}` or `{timed}` of a passage the player has left no longer runs its body, and so no longer writes into the destination's state, before the outgoing passage unmounts (#410).
- `Story.set()` and input bindings write the own properties of an instance of a registered `Array`, `Map`, `Set`, `Date` or `RegExp` subclass (`Story.set("bag.label", "Satchel")`), as `{set}` does, instead of throwing (#408).
- A `{for}` iteration renders anew, running its `{set}` and `{do}` again, when its item is replaced by an instance of a registered collection or date subclass that differs only in its own properties or class (#407).
- A `{for}` over items that share objects (a graph reusing subtrees) no longer spends time and memory exponential in the depth of the sharing to tell whether an item changed (#406).
- A `StoryVariables` or `StoryTransients` default holding a cycle (`node.self = node`) no longer stops the story from booting (#405).
- `Story.hasSave()` and the QuickLoad button follow saves made or deleted in another tab of the story, instead of keeping what the tab knew when it loaded (#404).
- Calling `Story.deferRender()` again while the first render is deferred no longer leaves `:storyready` unfired and `bootStory()` unresolved after `Story.ready()` (#403).
- A `{watch}` in `StoryInterface` watches again after a restart, as it did in the first game (#402).
- A restart or a load cancels the pending work of a `{button}` or `{link}` body in `StoryInterface` (a `{timed}` it started), so it no longer writes into the new game (#401).
- A `{for}` iteration whose `{set}` or `{do}` writes its own item (`{set $party[@i].hp += 1}`) runs once per item instead of again for each write, which without a bound made the game hang (#400).
- A `StoryTransients` default that is an instance of an unregistered class (`%engine = new Engine()`) keeps its class and methods when the story starts, restarts or loads a save, instead of becoming a plain object (#398).
- Restarting closes dialogs opened by a `{dialog}` or menubar button in `StoryInterface`, not only those opened through `Story.openDialog()`, so an Options dialog with a Restart button no longer stays open over the new game (#397).
- Radiobuttons for one variable form a group within their passage or dialog only, so opening a dialog with radiobuttons for a variable the passage also binds no longer unchecks the passage's selection (#396).
- An email autolink such as `<support@example.com>` renders as a `mailto:` link instead of stopping the story with an unclosed `<support>` element (#395).
- Instances of registered `Date` and `RegExp` subclasses keep their class, value and own properties when read, assigned in code, in history and in saves; a save holding one loads. `Story.registerClass()` throws for a class extending a built-in whose value a save cannot hold (typed arrays, `URL`, `Promise`, ...) instead of letting its save fail to load (#393).
- Copying, comparing and saving a registered `Map` or `Set` subclass reads the entries it holds, not the ones its overridden iterator, `entries()`, `get()` or `size` show, so a code change to an inventory that iterates only some of its items no longer drops the others (#394).
- Instances of registered `Array`, `Map` and `Set` subclasses keep their class, elements and own properties when assigned in code, in history and in saves; a save of a `Map` or `Set` subclass loads (#391).
- A dialog's Tab trap skips the hidden content of a closed `<details>` and chooses a radio group's tab stop among the members Tab can reach, so a hidden option no longer makes the visible ones unreachable (#389, #390).
- `Story.get()` hands out a copy of a `Map` or `Set` holding a class instance or a `Date`, so changing it no longer changes recorded history (#388).
- A `{@children}` in an HTML comment or a `{do}` body no longer makes a widget a block widget (#387).
- A block widget that forwards `{@children}` to another block widget renders its content instead of recursing until the stack overflows (#386).
- Generating a save title (the `SaveTitle` passage or a title generator) no longer advances the seeded random sequence (#375).
- Native `<button>` labels, headings and paragraphs render their content without block markdown, so a label starting with `+` or `-` is not turned into a list (#374).
- A dialog's Tab trap follows the browser's real tab stops: the checked member of a radio group, no controls with a negative `tabindex`, positive `tabindex` order (#373).
- `{computed}` expressions using `rendered()` / `hasRendered()` update when an included passage mounts (#372).
- Widgets that declare no parameters get their own local scope (#371).
- Widgets from `[widget]` passages, and those `StoryInit` defines at its top level, can be invoked from `StoryInit` on the first launch (#370).
- Typing into a control inside a `{for}` iteration no longer remounts the iteration and drops the focus (#369).
- A `/` after a `function` or `class` expression following a conditional's `:` (`a ? b : class {} / 2`) or `async function () {}` is a division, not a regex start (#367).
- `{case}` and `{default}` keep their CSS selectors on the branch shown (#366).
- A widget invocation's dynamic selectors (`{.{$theme} Badge}`) resolve and follow the state (#365).
- The Saves dialog's playthrough headings are buttons with `aria-expanded`, operable with the keyboard (#364).
- A dialog's focus trap skips controls a disabled `<fieldset>` disables (#363).
- A `{watch}` using `hasRendered()` or `rendered()` runs when an `{include}` bumps the count (#362).
- Character references in `<pre>`, `<textarea>` and SVG text are decoded (#361).
- An HTML comment's contents are not markup: tags and variables in it are neither validated nor rendered (#360).
- A widget invocation with CSS selectors (`{.badge#hero Stats}`) puts the class and ID on a wrapper element (#358).
- A rejected slot load (a save whose passage the story no longer has) leaves the game in its current playthrough (#357).
- A refreshed tab continues its own playthrough, not the one another tab made current since (#356).
- `rendered()` and `hasRendered()` in an included passage and its surroundings update when the `{include}` mounts (#355).
- A new passage opens at its beginning after navigation, instead of at the previous passage's scroll position (#354).
- `{numberbox}` keeps unfinished input such as `-` or `2e` while the player types (#353).
- The passage being left no longer runs its macros against the destination's state: it keeps the state it last rendered with (#352).
- A `{button}` or `{link}` body decides once per click; branches skipped at click time do not run on later state changes (#351).
- A global or sticky RegExp keeps its `lastIndex` through mutations, saves and the session, and a `lastIndex` change counts as a change (#349).
- `{type}` reveals its text in reading order across wrapped lines (#348).
- The Saves dialog tells the player when saves are held in memory only and are lost on reload (#347).
- Built-in buttons are `type="button"`, so they do not submit an enclosing HTML form (#346).
- Outgoing passage snapshots are `inert` and `aria-hidden` during transitions (#345).
- Clicking the backdrop of a nested dialog closes only that dialog (#344).
- `{do}` runs in passage order with `{set}` (#343).
- A save or session whose passages no longer exist is rejected (load) or dropped (refresh) before the game state is replaced (#342).
- `{watch}` watchers are kept in saves and the session, so they survive a refresh (#341).
- The named save-slot index and playthrough numbering are updated under a Web Lock, so two tabs do not drop each other's slots (#340).
- `visited()`, `hasVisited()`, `rendered()` and their any/all forms in mutation code read the counters after a `Story.goto()` earlier in the same block, as the `Story` methods do.
- Escape cancels a save rename without saving it or closing the Saves dialog.
- A `{timed}` or `{repeat}` inside a `{button}` or targetless `{link}` runs its delayed body; the clicked body stays mounted until its owner unmounts.
- With reduced motion preferred, the JavaScript transition delays shrink with the CSS animations, so the next passage appears at once.
- Save-backend detection falls back to memory when browser storage access throws (a sandboxed iframe without `allow-same-origin`).
- Block widgets defined in `[widget]` passages with hyphenated names, other letter case or `{@children}` with selectors are known as block macros at startup.
- The modal focus trap ignores CSS-hidden controls (the Saves dialog's file input).
- The Settings dialog's close button no longer covers the first control.
- QuickSave and QuickLoad failures from the built-in buttons and hotkeys show a banner; a session-storage write failure shows the reload-recovery warning.
- The class examples in the docs use `{do}...{/do}`.
- A next-transition set in author JavaScript or StoryInit is kept for the first navigation, not used up by the initial render.
- Boot checks variable references again after StoryInit, so an undeclared variable in the markup of a macro StoryInit defines is rejected.
- Assigning a typed array or DataView onto another variable's buffer keeps the buffer shared when the mutation commits.
- `{computed}` updates its variable when only the aliases inside its result change.
- Saves refuse symbol keys on class instances, errors and objects with escaped keys, as they do on plain objects.
- Unregistered transient and temporary objects keep their prototype inside `{set}`, `{do}` and watcher code.
- The save dialog's New Save and Save Here take their place in the storage queue at the click, so a clear issued after them removes them.
- `Story.setNobr()` after boot no longer remounts the passage and runs its mount-only macros again.
- The documentation builds again: an unclosed `{{` example in `markup.md` no longer breaks VitePress.
- `Story.get("text.length")` reads properties of string, number and boolean values like direct access does. ([#316](https://github.com/rohal12/spindle/issues/316))
- `{unset $obj.x}` (and `_`, `%`, `@` paths) deletes the field instead of silently deleting nothing. ([#315](https://github.com/rohal12/spindle/issues/315))
- Diffing a state that shares objects (`{ left: g, right: g }` nested) no longer walks every path to them: the cost was exponential in the depth. ([#314](https://github.com/rohal12/spindle/issues/314))
- `beforesave` hooks keep sparse arrays: holes, holes added at the end, and `undefined` elements written into holes survive a save and load. ([#313](https://github.com/rohal12/spindle/issues/313))
- Mutation code resumed after navigation keeps the aliases and shared objects `afternavigate` hooks made. ([#312](https://github.com/rohal12/spindle/issues/312))
- `{set @a = @b}` over equal local objects makes the two locals one object. ([#311](https://github.com/rohal12/spindle/issues/311))
- Mutation code detects an object replaced by an equal one below a Map value, Set member or Error `cause` (`$m.get("x").child = $a`). ([#310](https://github.com/rohal12/spindle/issues/310))
- An object that only Map and Set entries hold stays one object when copied between them (`$m2.set("x", $m1.get("x"))`). ([#309](https://github.com/rohal12/spindle/issues/309))
- An object added to a Set (`$members.add($a)`) stays readable: the Set no longer keeps a revoked Immer draft. ([#308](https://github.com/rohal12/spindle/issues/308))
- `clearGameData()` removes only the metadata the cleared story owns, not that of another story whose IFID or slot name contains its IFID. ([#300](https://github.com/rohal12/spindle/issues/300))
- Mutation code keeps references through arrays and between namespaces: `$items[1] = $items[0]` aliases the elements, `$sel.link = $items[0]` refers to the element, and `%copy = $a` / `_copy = $a` share the object; a write below an aliased object keeps it one object. `Story.set("a.n", …)` keeps aliases and cycles. ([#295](https://github.com/rohal12/spindle/issues/295), [#297](https://github.com/rohal12/spindle/issues/297), [#298](https://github.com/rohal12/spindle/issues/298), [#299](https://github.com/rohal12/spindle/issues/299))
- A sparse array below a registered class instance keeps its length when an element is written. ([#296](https://github.com/rohal12/spindle/issues/296))
- `{include}` counts a render of the included passage when it mounts or changes, not on every re-render. ([#294](https://github.com/rohal12/spindle/issues/294))
- Numeric keyword options are read signed and fractional (`{watch "$f" run "…" priority -1}`, `priority 1.5`) instead of as an unsigned digit run. ([#291](https://github.com/rohal12/spindle/issues/291))
- `{type}` reveals text that becomes nonempty after mounting; it is measured after every render. ([#290](https://github.com/rohal12/spindle/issues/290))
- The story-start variable check covers interpolated macro selectors (`{.{$typo} button "Go"}`), `{do}` blocks in any letter case, and bracket-link labels; the markup check covers bracket-link labels too. ([#287](https://github.com/rohal12/spindle/issues/287), [#288](https://github.com/rohal12/spindle/issues/288), [#289](https://github.com/rohal12/spindle/issues/289))
- `Story.isDialogOpen()`, `closeDialog()` and `closeAllDialogs()` include dialogs opened by `{dialog}` and the menubar, and close the topmost one. ([#286](https://github.com/rohal12/spindle/issues/286))
- Save, import and playthrough IDs are generated on plain HTTP origins, where `crypto.randomUUID` is missing. ([#285](https://github.com/rohal12/spindle/issues/285))
- IndexedDB connections close when another tab deletes or upgrades the database, and `clearAllData()` rejects with a clear error instead of hanging if a connection stays open. ([#284](https://github.com/rohal12/spindle/issues/284))
- Typed-array views keep their `byteOffset` and backing buffer through saves: `shareEqual()` no longer treats views of different buffers as equal. ([#283](https://github.com/rohal12/spindle/issues/283))
- Mutation code keeps references: `$a = $b` aliases equal objects, an object written at two paths stays one object across a pending commit, and `$a.self = $a` refers to the existing root. ([#280](https://github.com/rohal12/spindle/issues/280), [#281](https://github.com/rohal12/spindle/issues/281), [#282](https://github.com/rohal12/spindle/issues/282))
- `{link}` and `[[…]]` labels and the `{meter}` label are markup, as their parameters declare: `{link "HP {$hp}" "A"}` and `[[HP {$hp}->A]]` show `HP 75` (also in `Story.getActions()`), and `{meter $hp 100 "{$unit}"}` shows `75 HP / 100 HP`; they update with the variable. ([#273](https://github.com/rohal12/spindle/issues/273), [#274](https://github.com/rohal12/spindle/issues/274))
- The story-start variable check reads macro arguments by what they hold: literal text (a `{textbox}` placeholder, a `{watch}` `goto` passage name) and strings in code (`{do}_s = "{$price}"{/do}`) are no longer scanned for `{$var}`, and a `$name` is no longer accepted for being the name of a `{for @name …}` local. ([#272](https://github.com/rohal12/spindle/issues/272), [#275](https://github.com/rohal12/spindle/issues/275))
- Saves and history keep the shared references and cycles of variables: `shareEqual()` no longer splits aliases when it reuses an earlier moment's subtree, and history records the variables a navigation changes together. ([#269](https://github.com/rohal12/spindle/issues/269), [#270](https://github.com/rohal12/spindle/issues/270))
- IndexedDB writes and deletes resolve when their transaction completes and reject if it aborts, so a save no longer reports success for data that was not committed. ([#271](https://github.com/rohal12/spindle/issues/271))
- Automation `assert.variables` compares arrays and objects by value. ([#276](https://github.com/rohal12/spindle/issues/276))
- An automation `assert.actions` matcher honors `disabled` (`disabled: true` no longer matches an enabled Back button) (#484).
- `parseAutomationYaml` rejects a malformed step with its number instead of running it as a passing test: an empty or non-object `assert`, `assert: {score: 100}` without `variables:`, an unknown field in a step, assertion, action matcher or action, a value of the wrong type, a `start` that is not a string, a negative `wait` (#485).
- `Story.performAction()` returns the promise of an action that finishes later (`{quicksave}`, `{quickload}`), `Story.waitForActions()` waits for such actions, and the automation runner awaits them, so a step after `load:quickload` no longer sees the old passage (#504).
- A widget that defines a block widget (`{widget "inner"}{@children}{/widget}` in its body) is an inline widget: the nested `{@children}` belongs to the innermost definition, in the runtime, the startup scan and `widgetDefinitions()` alike, so `{outer}` needs no closer (#522). A widget redefined as inline stops being a block macro: the parser follows the latest definition (the widget passages register before StoryInit), while a block macro registered under the same name stays one (#523).
- `collectStoryPassageReferences()` returns references in source order whatever the order of a macro's keyword arguments. ([#277](https://github.com/rohal12/spindle/issues/277))
- The automation runner waits for the UI to render after a `set` step (also one combined with an `action`), so a conditional choice the step shows or removes is registered or gone before the next assert or action (#514).
- `{repeat}` renders its body in a keyed fragment instead of a `<span>` per tick, so table rows, list items and the like stay direct children of their parent (#520).
- Passage data that is not HTML-encoded keeps literal character references in parsed elements: `<span title="&amp;lt;">&amp;lt;</span>` shows `&lt;` in both, not `<` (#526).
- A static `value`, `checked` or `selected` on a native control is its HTML default (reset restores it) and no longer overwrites what the reader entered on each rerender; a value bound to variables (`value="{$name}"`) is still live (#528).

### Added

- `holds` on a `string` or `text` parameter says what the argument holds — `markup`, `text`, `passage`, `expression` or `statements` — so the story-start check reads custom macros' quoted arguments as they are used: a passage name is looked up, code is syntax-checked and its variables checked against `StoryVariables`, plain text is left alone. Without it, an argument holds `markup` on a macro with `interpolate` and `text` otherwise, so braces in `{checkbox}`/`{radiobutton}` labels, input placeholders and `{watch}`'s `goto`/`dialog` passage names no longer stop the story. The built-in macros declare theirs, and `holds` is in `getMacroRegistry()` and `macro-registry.json` for tooling. See [What a String Holds](docs/custom-macros.md#what-a-string-holds). ([#259](https://github.com/rohal12/spindle/issues/259), [#264](https://github.com/rohal12/spindle/issues/264))
- Runtime errors can be shown on the page: a dismissible banner (`role="alert"`, `spindle-error-banner` classes for theming) above the story, kept until the player dismisses it; the same error again counts up on its banner. A navigation that cannot write the session (a variable holds a function, an instance of an unregistered class, a unique symbol) shows one naming the variable, e.g. "Cannot save a function (at $cb)", and still throws to the console. See [Error banners](docs/story-interface.md#error-banners).
- The npm package declares `engines: { node: ">=22.17" }` (required by devalue).
- `Story.save()`, `Story.deleteSave()` and `Story.load()` return a `Promise<void>` that resolves once the operation has been persisted/applied (so `await Story.save(slot)` followed by `Story.listSaves()` sees the new save) and rejects if storage fails. Callers that ignore the result behave as before; failures are still logged and do not surface as unhandled rejections. ([#183](https://github.com/rohal12/spindle/issues/183))
- Accessible dialogs: dialog panels have `role="dialog"` and `aria-modal="true"`, focus moves into a dialog when it opens (an `autofocus` element, else the first focusable element, else the panel) and returns to the previously focused element when it closes, Tab/Shift+Tab stay inside the topmost dialog, Escape closes the topmost dialog when it is dismissible, and the `✕` button has `aria-label="Close"`. ([#185](https://github.com/rohal12/spindle/issues/185))
- `@rohal12/spindle/headless` entry point: `bootStory({ html })` boots a compiled story inside a happy-dom/jsdom document in Node and resolves with the `Story` API, so `getActions()`, `performAction()`, `waitForActions()` and `runAutomation()` work in headless tests. The boot sequence is now an exported `boot()` in `src/index.tsx`; the browser format calls it from `src/main.tsx`. ([#187](https://github.com/rohal12/spindle/issues/187))
- `Story.get()` and `Story.set()` accept the `$` sigil (`Story.get('$hp')`, `Story.set({ $gold: 10 })`), which previously read or created a separate variable literally named `$hp`. `Story.set()` logs a one-time console warning per name when it writes a variable not declared in `StoryVariables` (or a transient not declared in `StoryTransients`). ([#184](https://github.com/rohal12/spindle/issues/184))
- `passagerender` and `dialogrender` events: `Story.on('passagerender', (passage, el) => …)` fires when a passage's `.passage` element has been committed to the DOM (after transitions swap it in), and `Story.on('dialogrender', (passage, el) => …)` when a dialog has rendered, with its `.dialog-panel`. Replaces `MutationObserver`/`requestAnimationFrame` guesses for DOM work after navigation or `Story.openDialog()`. ([#182](https://github.com/rohal12/spindle/issues/182))
- Published types for custom macros are no longer `any`: `MacroContext.hooks` are Preact's generic hooks (`useState<T>`, `useRef<T>`, `useEffect`, `useMemo`, ...), `ctx.h`, `ctx.wrap`, `ctx.renderNodes` and `ctx.renderInlineNodes` use Preact's types, and `MacroProps.children`/`branches` use the newly exported AST node types (`ASTNode`, `MacroNode`, `Branch`, ...). `MacroDefinition.render` may return any `ComponentChildren`. A compile-time check keeps the published macro types in sync with the implementation. ([#181](https://github.com/rohal12/spindle/issues/181))
- `Story.config.quickSaveKey` and `Story.config.quickLoadKey` rebind the built-in quick save / quick load shortcuts (default `'F6'` / `'F9'`), or disable them with `null`. The `{quicksave}` / `{quickload}` button tooltips follow the configured keys.
- `Story.exportSave(slot?)` and `Story.importSave(data, slot?)` export a save slot as a portable `SaveExport` object and import one into a slot. Import replaces the slot's previous save, rejects files from other stories (IFID check), creates the "Imported" playthrough when needed, and updates `Story.hasSave()`. Both work with the IndexedDB, localStorage and memory backends. `SaveExport`, `SaveRecord` and `SaveMeta` are now in the published types.
- `dismissible` option for `Story.openDialog()`: `Story.openDialog(name, { dismissible: false })` opens a dialog the player cannot close by clicking the backdrop and hides the `✕` button by default. Close it from code with `Story.closeDialog()` / `Story.closeAllDialogs()`.
- Transient variables (`%var`): reactive Zustand-backed variables that are excluded from all persistence (history snapshots, save payloads, session storage). Declared in a `StoryTransients` passage with `%name = value` syntax. Ideal for large derived state projected from external engines. Accessible via `{%var}` in passages, `{set %var = expr}`, and `Story.set('%var', value)` / `Story.get('%var')` in the API. ([#137](https://github.com/rohal12/spindle/issues/137))
- `Story.on('storyinit', callback)` event that fires after `StoryInit` completes — on initial boot and after every `restart()` call (including `Story.storage.clearGameData()` and `Story.storage.clearAllData()`). Allows external state engines to reliably re-sync after a restart. ([#115](https://github.com/rohal12/spindle/issues/115))
- Tooling API: `Story.getMacroRegistry()` returns metadata for all registered macros (built-in and user-defined) — name, block status, sub-macros, feature flags, source origin, and optional description/parameters
- `@rohal12/spindle/tooling` entry point for Node.js/LSP use — lightweight `defineMacro()` shim that captures metadata without Preact, pre-loaded with builtin metadata from build-time JSON
- Optional `description` and `parameters` fields on `defineMacro()` config for tooling hints (LSP hover docs, completions, parameter info)
- Space-separated widget arguments: `{StatLine "Health" $hp 100}` now works for any standalone values — quoted strings, variables, numbers, booleans, and grouped expressions. Commas are only required when arguments contain operators (e.g. `$x * 2`). ([#103](https://github.com/rohal12/spindle/issues/103), [#106](https://github.com/rohal12/spindle/issues/106))
- Block widgets: widgets can now wrap body content using `{@children}` as a rendering placeholder. Define a block widget with `{@children}` in its body, then invoke it with `{WidgetName args}...body...{/WidgetName}`. Supports multiple `{@children}` slots (mirroring), nested block widgets, and full locals propagation.
- `:storystartup` DOM event dispatched after Story API installation and author JS execution, but before first render — enables external scripts to register custom macros (including block macros) in time for passage parsing
- `block` flag on `Story.defineMacro()` to declare custom block macros that accept `{macro}...{/macro}` children; inferred automatically when `subMacros` is provided
- Configurable passage transitions with outgoing phase support
  - Four transition types: `none` (instant), `fade` (incoming only), `fade-through` (fade out, optional pause, fade in), `crossfade` (simultaneous overlap)
  - `Story.setTransition(config)` sets a persistent default transition
  - `Story.setNextTransition(config)` sets a one-shot transition for the next navigation only
  - Per-passage transition via tags: `[transition:crossfade duration:600 pause:200]`
  - Priority chain: passage tags > one-shot > persistent default > built-in default
  - CSS custom properties (`--passage-in-duration`, `--passage-out-duration`, `--passage-pause`) for author styling
  - `data-transition` attribute on `.passage` for CSS targeting per type
  - `prefers-reduced-motion` support
- `:storyready` DOM event dispatched after Spindle finishes loading and rendering
- Escaped braces (`\{`, `\}`) to display literal `{` and `}` characters in passage text
- String-aware expression transformer that preserves `$var`/`_var`/`@var` sigils inside string literals and template literal text, while still transforming code and `${…}` interpolations
- Variable interpolation in HTML attributes (e.g. `<div class="{$className}">`)
- Variable interpolation in CSS selectors on macros and variable display (e.g. `{.{$color} print $msg}`)
- Interpolation engine (`interpolate()` / `hasInterpolation()`) for resolving `{$var}`, `{_var}`, `{@var}` with dot-path support in string contexts
- `{include}` macro `inline` flag to render included passage without markdown processing (e.g. `{include "Data" inline}`)
- `{nobr}...{/nobr}` block macro to suppress `<p>` wrapping while keeping inline markdown
- `[nobr]` passage tag to suppress `<p>` wrapping for an entire passage
- `Story.setNobr(true)` global config to disable `<p>` wrapping for content nested inside macros, HTML elements and included passages
- `Story.setCSS(false)` to disable all built-in Spindle styles at runtime
- Programmatic dialog API: `Story.openDialog(passageName, options?)`, `Story.closeDialog()`, `Story.closeAllDialogs()`, `Story.isDialogOpen()` for imperative dialog control from `{do}` blocks, custom macros, and event handlers
- `showCloseButton` option for dialogs: hide the default `✕` close button via `{dialog "Label" noclose}`, `Story.openDialog(name, { showCloseButton: false })`, or `defineMenubarAction({ dialog: { showCloseButton: false } })`
- Comprehensive e2e test suite covering edge cases (nested macros, widget locals, computed reactivity, timed/repeat macros, form inputs, and more)
- Unit tests for expression transformer, interpolation engine, option-utils, and tokenizer

### Changed

- **Breaking:** the code in passages is read with the [acorn](https://github.com/acornjs/acorn) JavaScript parser, and syntax errors in it are found when the story starts: they stop the story with the [markup errors](docs/markup.md#markup-errors), in the same check (and in the tooling `validateMarkup`). That covers `{$…}` expressions, `{do}` bodies, `{if}`/`{elseif}`/`{case}` conditions, the code arguments of built-in and custom macros (parameters of type `expression`, the default, or the new `statements`), `{watch}` conditions and `run` actions, and the same markup in HTML attributes and quoted labels (whose markup is now checked like attribute values': `{button "…{$x"}`). Each error names the passage, line and column, what is wrong and the open bracket that is likely missing its closer (`Unexpected end of code (missing ")" for the "(" at line 3, column 14) in {print ($gold + $count}`); the same messages show in place when code runs. Code that a browser would only fail on when it runs (`++f()`, `f() = 1`) is now a syntax error, sigil variables can't be declared (`let _x`, `(_a) => …`) and `@x`/`%x` can't be property names. See [Code in passages](docs/variables.md#code-in-passages).
- Macro parameter types `statements` (code run as statements, as `{set}` takes) and `passage` (a passage name: a quoted string or an expression, as `{goto}` and `{include}` take). `{widget}` declares its `@` parameters as `text`.
- **Breaking:** a passage name in a macro argument (`{goto}`, `{include}`, the `passage` parameters of custom macros) is a quoted string or an expression; it no longer falls back to its text when it can't be evaluated. An unquoted name stops the story when it starts (`{goto Bob's room}` as a syntax error, `{goto Kitchen}` as `Unquoted passage name in {goto Kitchen}: write "Kitchen"`). Write `{goto "Bob's room"}`.
- **Breaking:** every passage name written out must name a passage, or the story doesn't start: links in all four forms (`[[Hall]]`, `[[Go|Hall]]`, `[[Go->Hall]]`, `[[Hall<-Go]]`), quoted `passage` arguments (`{goto "Hall"}`, `{include "Hall"}`, custom macros), the passage of `{link "Go" "Hall"}`, the body of `{dialog "Map"}Hall{/dialog}` and the `goto` and `dialog` actions of `{watch}`. The error gives the passage, line and column, and the closest passage name when there is one: `No passage named "Kichen" in [[Cook->Kichen]]. Did you mean "Kitchen"?`. The tooling `validateMarkup` checks names against the passages it is given.
- A `{goto}` or `{include}` whose expression names no passage when it runs shows an error in its place naming that passage and the current one (`{goto error: No passage named "Nowhere" (in passage "Start")}`), and `{goto}` stays on the passage; `{goto}` previously only logged to the console, and its other errors now show in place too. A navigation to a missing passage from code (`Story.goto()`) shows an [error banner](docs/story-interface.md#error-banners) with the same message.
- **Breaking:** every parameter a macro declares needs a `type`; `expression` is no longer the default. `Story.defineMacro()` (and the tooling `defineMacro()`) throws when a declared parameter, or an option of an `options` parameter, has no type or an unknown one, naming the macro and the parameter and listing the types. `type` is required in the published `ParameterDef`. Macros that declare no parameters still read `props.rawArgs`. See [Parameter Types](docs/custom-macros.md#parameter-types).
- **Breaking:** saves, exports and the session use a new, versioned format: the payload is stored as `{ formatVersion, data }`, with `data` serialized by [devalue](https://github.com/sveltejs/devalue) in one piece. Saves now keep cycles and shared references (also through class instances), array holes, typed arrays, `ArrayBuffer`, `DataView`, `URL`, `URLSearchParams`, errors, boxed primitives, `Symbol.for()` symbols, prototype-less objects and `Temporal` values, and store a value the history moments share once (a 100-moment history went from about 2.1 MB to 0.2 MB). Saves, exports and sessions from earlier versions cannot be loaded. `SaveExport.version` is now `formatVersion`, `SaveRecord.payload` is an opaque `EncodedPayload`, `isSavePayload()` was removed and `deserializePayload()` is now `decodeSavePayload()`. See [Save Format](docs/saves.md#save-format).
- **Breaking:** a save, and a navigation (which writes the session), throw an error naming the variable when the state holds a function, an instance of an unregistered class, a unique symbol or a symbol key; previously these were dropped or turned into plain objects silently. Loading a save that holds an instance of a class that is not registered fails instead of loading a plain object. A navigation completes before it throws; `{goto}` logs the error like `{do}` does. See [What Cannot Be Saved](docs/saves.md#what-cannot-be-saved).
- Clones, history and change detection handle the same values as saves: `deepClone()` keeps array holes, shared dates and the built-in types above, and `deepEqual()` tells an array hole from an `undefined` element and compares errors, URLs and typed arrays by content. History navigation no longer overflows the stack on variables with cycles.
- Loading a save (`Story.load()`, the quick load key, `{quickload}`, **Load** in the save dialog) moves the game to the loaded save's playthrough, so saves made afterwards are grouped with it; previously the game stayed in the playthrough it was in. The switch takes effect in call order with other save operations, survives a page refresh, and a restart issued after a pending `Story.load()` now wins over it. See [Playthroughs](docs/saves.md#playthroughs).
- Default passage transition changed from incoming-only fade to `fade-through` (300ms fade out, 50ms pause, 300ms fade in). Use `Story.setTransition({ type: 'fade' })` to restore the old behavior.
- Passage animation easing changed from `ease-in` to `ease`
- `.passage` element is now wrapped in a `.passage-container` div

### Fixed

- An error in `{goto}`, or in `{do}`, `{set}` or `{computed}` code that navigated before it failed, is logged with the source location of the macro's own passage; it named the passage navigated to.
- Dialogs honour the opened passage's `[nobr]` tag, like passages and `{include}` already did. ([#186](https://github.com/rohal12/spindle/issues/186))
- `Story.setNobr()` docs described it as removing `<p>` wrapping "everywhere"; they now describe what it does: it removes wrapping for content nested inside macros, HTML elements and included passages, while a passage's top-level text keeps its paragraphs unless the passage is tagged `[nobr]`. Tests pin this behaviour. ([#186](https://github.com/rohal12/spindle/issues/186))
- `Story.waitForActions()` resolved before a navigation's passage was mounted when Preact's effects or a `fade-through` transition ran later than two animation frames, returning the previous (or no) passage actions. It now also waits until the current passage has rendered. ([#187](https://github.com/rohal12/spindle/issues/187))

- `@rohal12/spindle/tooling` now ships the type declarations its `exports` entry points to (`types/tooling.d.ts` was missing from the package) and exports `parseStoryVariables`, so tests and tooling can validate `StoryVariables`/`StoryTransients` declarations with the same parser Spindle uses at boot
- Allow array method/property access (e.g. `$inventory.push`, `$journal.find`) in story variable validation
- `{timed}` macro CSS class/id applies per-section: each `{next}` branch's selectors only affect that branch, not the outer wrapper
- Synchronous macro execution during render (Set, Unset, Computed update immediately rather than deferring)
- Variables embedded in markdown code spans (backticks) are now passed through as text rather than rendered as reactive variable displays
- `{dialog}` macro now correctly registers as a block macro so `{dialog}...{/dialog}` syntax works in all environments

## [0.4.0] - 2026-3-5

### Added

- Seedable PRNG (Mulberry32) with `Story.prng.init()`, `Story.random()`, `Story.randomInt()`
- `random()` and `randomInt(min, max)` available in expressions
- PRNG state survives save/load and history navigation via pull-counter approach
- `metadata` field on passages, parsed from Twee 3 passage header metadata (exposed as `Record<string, string>`)
- `Story.currentPassage()` and `Story.previousPassage()` return the full `Passage` object
- `currentPassage()` and `previousPassage()` available in expressions
- Pre-commit hook with husky + lint-staged to run prettier on staged files

## [0.3.2] - 2026-3-5

### Added

- `useMergedLocals` hook to deduplicate variable/locals merging across macros
- Typed settings getters: `settings.getToggle()`, `settings.getList()`, `settings.getRange()`
- `isSaveExport()` type guard for validating imported save files
- Save/load error state (`saveError`, `loadError`) in the store
- Exhaustive switch in AST builder and render pipeline for compile-time safety

### Fixed

- Hoist regex patterns in expression transformer to avoid recompilation per call
- Hoist shared empty-array default for `If`, `Switch`, and `Timed` branch props
- Use ref-tracked timer in `SaveLoadDialog` to prevent stale status clearing
- LRU eviction for expression cache (previously unbounded)
- Cache `buildExpressionFns()` result when visit/render counts haven't changed
- Catch unhandled promise rejections in save system init, quick save, quick load, and restart
- Division-by-zero guard in `Meter` percentage calculation
- Consistent `instanceof Error` checks in all macro error messages
- Deduplicate locals merging in `If`, `For`, `Meter`, `Computed`, and `Switch` via `useMergedLocals`
- Validate localStorage data shape before merging in settings loader
- Prevent repeated `loadFromStorage` calls with initialization guard
- Add non-null assertions throughout tokenizer, AST builder, and macro parsers for strict TypeScript
- Immutable save record updates in `overwriteSave` and `renameSave`
- Safer JSON.stringify comparison with try/catch in `Computed` value equality check

## [0.3.1] - 2026-3-4

### Fixed

- Update all npm dependencies to latest versions (immer 11, vite 7, preact 10.28, typescript 5.9, zustand 5.0.11, happy-dom 20.8, twee-ts 1.1.2)

## [0.3.0] - 2026-3-4

### Added

- Action API for registering custom story actions with `useAction` hook
- YAML automation runner for scripted story walkthroughs
- `Player` class for programmatic story interaction
- E2e test job with Playwright in CI workflow

### Fixed

- Allow unknown object fields in StoryVariables validator
- Apply prettier formatting to new files

## [0.2.0] - 2026-3-4

### Added

- `meter` macro for displaying progress/value bars
- Class instance support with class registry
- Switch to twee-ts compiler for story compilation
- Redesigned VitePress documentation site
- CI lint checks

### Fixed

- Default to auto theme (follows system preference) for docs
- Case-insensitive DOCTYPE check in build test

## [0.1.0] - 2026-3-4

### Added

- Initial release: Preact-based Twine 2 story format
- Curly-brace macro syntax with CSS class/id selectors on macro tags
- Control flow macros: `if`/`elseif`/`else`, `for`, `switch`/`case`, `do`
- Variable macros: `set`, `unset`, `computed`, `print`
- Navigation macros: `goto`, `back`, `forward`, `restart`, `include`
- Form input macros: `textbox`, `numberbox`, `textarea`, `checkbox`, `radiobutton`, `listbox`, `cycle`
- Timing macros: `timed`, `repeat`, `stop`, `type`
- Composition macros: `button`, `link`, `widget`
- Save macros: `quicksave`, `quickload`, `saves`, `settingsbutton`
- Story and temporary variables with dot notation and full JavaScript expressions
- Expression functions: `visited()`, `hasVisited()`, `rendered()`, `hasRendered()` (and `Any`/`All` variants)
- StoryVariables passage for strict variable declarations with type checking
- Special passages: StoryInit, StoryVariables, StoryInterface, SaveTitle
- Full CommonMark markdown via micromark (GFM tables, strikethrough)
- `window.Story` JavaScript API (get/set variables, navigation, visit tracking, save/load)
- Save system with IndexedDB persistence, playthroughs, quick save/load, and JSON export/import
- Persistent settings system (toggle, list, range) with localStorage
- Reusable widgets defined in tagged passages
- History navigation (back/forward) with state snapshots
- Menubar with restart, save/load, and settings UI
- npm package (`@rohal12/spindle`) with ESM wrapper, TypeScript declarations, and readable source
- VitePress documentation site
- GitHub Actions workflows for CI, docs deployment, and npm releases
- 290 tests across 12 test suites
