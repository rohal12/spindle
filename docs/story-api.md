# Story API

Spindle exposes a `window.Story` global object for JavaScript access to story state and functionality. Use it inside `{do}` blocks or the browser console.

## Methods

### `Story.get(name)`

Get a story variable's value. The name may be written with or without the `$` sigil: `Story.get("health")` and `Story.get("$health")` read the same variable.

```
{do}
  var health = Story.get("health");
{/do}
```

Objects and arrays come back frozen; change them with `Story.set()` or an assignment such as `$player.hp = 5`. Inside running code (`{do}`, `{set}`, a `{watch}` run action) `Story.get()` sees the code's own writes so far, so `{do}$hp = 5; _h = Story.get("hp"){/do}` sets `_h` to 5. It returns a frozen copy of the value there, so `Story.get("obj") === Story.get("obj")` is false while the code runs.

### `Story.set(name, value)` / `Story.set(vars)`

Set one or more story variables. As with `Story.get()`, a leading `$` is optional.

```
{do}
  Story.set("health", 100);
  Story.set({ health: 100, name: "Hero" });
{/do}
```

Mutable save-supported inputs are copied into story state, including registered class instances and values nested inside objects. Changing a retained input afterwards does not change live state or recorded history. Values assigned together keep their shared references, including across story and transient variables; references to values already in the current mutation or store remain shared there. Unregistered instances (such as DOM nodes) remain by reference.

A dot path such as `Story.set("player.stats.str", 5)` goes through objects, class instances and array indices (`"inventory.0"`). A path through a missing object throws a `TypeError`. So does a write into a Map, Set, Date or RegExp, to a non-index key of an array, or through `__proto__`, since such a property would be lost on the next save. An instance of a registered class extending one of these keeps its own properties, so `Story.set("bag.label", "Satchel")` writes one (see [Using Classes](variables.md#using-classes)). A variable named `__proto__` throws a `TypeError` in `Story.get()` and `Story.set()` alike (see [Variable Names](variables.md#variable-names)); names such as `constructor` or `toString` are ordinary variables.

Writing a variable that is not declared in `StoryVariables` (or a `%` transient not declared in `StoryTransients`) still works, but logs a console warning once per name: passages cannot reference such a variable, so it is usually a typo. For dot-paths only the root name is checked.

#### Transient variables

Prefix variable names with `%` to read/write transient variables:

```
{do}
  Story.set("%npcList", [...]);
  Story.set({ "%agents": {...}, health: 100 });
  var agents = Story.get("%agents");
{/do}
```

Transient variables fire `variableChanged` events with `%`-prefixed keys:

```
Story.on("variableChanged", function(changed) {
  // changed = { "%npcList": { from: [...], to: [...] }, health: { from: 90, to: 100 } }
});
```

### `Story.goto(passageName)`

Navigate to a passage.

```
{do}
  Story.goto("Game Over");
{/do}
```

Inside running code, `Story.goto()`, `Story.back()`, `Story.forward()`, `Story.recordMoment()`, `Story.restart()` and `Story.save()` act in program order: the code's writes made before the call are applied first (so `{do}$hp = 0; Story.goto("Game Over"){/do}` records `$hp` as 0 in the Game Over moment, and a save includes it), and the code then continues from the state the call leaves, such as the new passage's empty temporaries.

The same holds for everything else running code sets off: a `{link}`, `{button}`, input or menubar action it performs with `Story.performAction()` (or a click or input event it dispatches), and the `{set}`, `{unset}`, `{computed}` and `{goto}` in a link or button body that runs. Their writes take effect at that point, as if the code had made them: the code reads them next, and a later write of the code's own wins over them, while one made before them does not.

Watchers, `variableChanged` handlers and anything else reading story state while the code runs see the state at that point in the code: before such a write reaches the story, the code's own assignments so far do (and stay, even if the code throws afterwards). In `{do}$a = 1; Story.set("b", 2){/do}`, `variableChanged` reports the change of `$a` and then that of `$b`, and a handler of the latter reads `$a` as 1. A `Story.watch()` called by the code starts from the code's state.

### `Story.back()`

Go to the previous passage in history.

### `Story.forward()`

Go to the next passage in history (after going back).

`Story.goto()`, `Story.back()` and `Story.forward()` write the [session](saves.md#session-persistence). If the story variables hold a value a save cannot hold (a function, an instance of an unregistered class, a unique symbol; see [What Cannot Be Saved](saves.md#what-cannot-be-saved)), the navigation completes and then throws an error naming the variable.

### `Story.recordMoment()`

Record the story variables as they are now as the state of the current moment, without navigating. Spindle records the variables when a passage is entered, and a page refresh, a load and Back/Forward restore that state (see [What a Load Restores](saves.md#what-a-load-restores)): a change made on the passage afterwards is lost by them. Call `Story.recordMoment()` after such a change to keep it, for example when the player changes something in a dialog opened over the passage:

```
:: Wardrobe
{button "Wear the hat"}
  {do}
    $worn = "hat";
    Story.recordMoment();
  {/do}
{/button}
```

From then on, these restore the recorded variables:

- a page refresh (the call writes the [session](saves.md#session-persistence));
- loading a save made on this passage after the call;
- moving back or forward to this moment.

What the call does and does not do:

- It is not a navigation. `beforenavigate` and `afternavigate` do not fire, the passage is not rendered again and no transition plays; open dialogs stay open; visit and render counts and temporary variables stay as they are. Watchers and `variableChanged` handlers are not called: they ran when the variables changed.
- It records all story variables, including what the passage's own `{set}` and `{do}` changed when the passage rendered. A restore renders the passage again, so those run again, on top of the recorded state. In a passage where you record, let such code set values (`{set $door = "open"}`) rather than add to them (`{set $gold += 5}`), or make the change in the link that leads to the passage.
- The moment keeps the PRNG state it was entered with. A restore renders the passage again from that state, so the passage's rolls come out as they did the first time. Rolls made after it rendered (in a button, say) are drawn again from the same position after a restore; their recorded results are not changed.
- If the player has gone back, so that the current moment is not the newest, the moments after it are dropped, as navigating from there drops them: `Story.forward()` and `{forward}` then have nowhere to go.
- When the variables are as the moment has them recorded already, the call does nothing: nothing is written and the moments after the current one stay.
- It returns nothing. Like `Story.goto()`, it throws when the variables hold a value a save cannot hold, after it has recorded the moment (the session keeps its last good copy; see [Session Persistence](saves.md#session-persistence)).
- In `StoryInit` (which runs on every page load, also before a session is restored over it) and in `storyinit` handlers of a new game (at the first start and after a restart) it does nothing: Spindle records the start moment itself once they have run. The same holds in a watcher that runs because a passage was entered: the navigation records the moment after its watchers.
- In a `beforesave` handler it records the handler's changes so far in the live history as well; without it they are stored in the save only.

Inside running code it takes its place in program order, as `Story.goto()` does: in the example above the write to `$worn` is recorded, and a write after the call would not be.

### `Story.restart()`

Restart the story. Restores variable defaults, closes every open dialog (whether opened by `Story.openDialog()`, a `{dialog}` or a menubar button) and re-runs `StoryInit`.

### `Story.watch(condition, callbackOrOptions)`

Register an edge-triggered watcher. Fires the callback or action when the condition transitions from false to true. Returns an unsubscribe function.

Changes made by a watcher can trigger other watchers in the same update. If a chain exceeds the runtime action limit, Spindle stops the chain and shows an error.

```
{do}
  // Callback style
  Story.watch('$health <= 0', function() { Story.goto('Game Over'); });

  // Options style
  Story.watch('$health <= 0', { dialog: 'Game Over', once: true });
  Story.watch('$gold >= 100', { goto: 'Victory', once: true, name: 'gold-watch' });
{/do}
```

Options: `goto`, `dialog`, `run`, `once`, `name`, `priority`. See [`{watch}` macro](macros.md#watch) for details.

### `Story.unwatch(name)`

Remove a named watcher.

```
{do}
  Story.unwatch('gold-watch');
{/do}
```

### `Story.openDialog(passageName, options?)`

Open a dialog displaying the given passage. Dialogs stack — if a dialog is already open, the new one appears on top of it. Each stacked dialog gets its own overlay. Closing the top dialog reveals the one beneath.

| Parameter                 | Type       | Description                                                                                   |
| ------------------------- | ---------- | --------------------------------------------------------------------------------------------- |
| `passageName`             | `string`   | Name of the passage to render in the dialog                                                   |
| `options`                 | `object?`  | Optional settings                                                                             |
| `options.panelClass`      | `string?`  | CSS class added to the dialog panel                                                           |
| `options.showCloseButton` | `boolean?` | Show the default `✕` close button (default: same as `dismissible`)                            |
| `options.dismissible`     | `boolean?` | Let the player close the dialog by clicking the backdrop or pressing Escape (default: `true`) |

```
{do}
  Story.openDialog("Help");
  Story.openDialog("Credits", { panelClass: "wide-panel" });
  Story.openDialog("Custom", { showCloseButton: false });
{/do}
```

#### Keyboard and screen readers

Every dialog (from `Story.openDialog()`, `{dialog}`, `watch` triggers and the menubar) is a modal dialog for assistive technology: the panel has `role="dialog"` and `aria-modal="true"`, and the `✕` button is labelled "Close".

- When a dialog opens, focus moves into it: to an element with the `autofocus` attribute, else the first focusable element in the dialog's content, else the panel itself.
- Tab and Shift+Tab cycle through the topmost dialog's controls and do not leave it.
- Escape closes the topmost dialog if it is dismissible.
- When a dialog closes, focus returns to the element that had it before the dialog opened.

#### Non-dismissible dialogs

Pass `dismissible: false` when the player must act inside the dialog before continuing (a required choice, character creation, a confirmation). Clicking the backdrop and pressing Escape do nothing, and the `✕` button is hidden. The dialog stays open until your code closes it with `Story.closeDialog()` or `Story.closeAllDialogs()` (restarting the story also closes it).

```
:: Choose Path
Which way?
{button "Left"}{do}$path = "left"; Story.closeDialog(){/do}{/button}
{button "Right"}{do}$path = "right"; Story.closeDialog(){/do}{/button}

:: Crossroads
{do}Story.openDialog("Choose Path", { dismissible: false }){/do}
```

To keep the `✕` button but still ignore backdrop clicks, pass `showCloseButton: true` as well.

If the destination passage is missing, the error dialog names the passage and allows dismissal.

### `Story.closeDialog()`

Close the topmost dialog. If its panel has yet to render, cancel the open request. If other dialogs are stacked beneath it, the next one is revealed.

```
{button "Done"}
  {do}Story.closeDialog(){/do}
{/button}
```

### `Story.closeAllDialogs()`

Close all open dialogs at once, clearing the entire stack.

```
{do}Story.closeAllDialogs(){/do}
```

### `Story.isDialogOpen()`

Returns `true` if any dialog is currently displayed.

```
{do}
  if (Story.isDialogOpen()) {
    Story.closeDialog();
  }
{/do}
```

### `Story.setNobr(enabled)`

Turn off `<p>` wrapping for content _nested_ inside macros, HTML elements and included passages, while keeping inline markdown (bold, italic, etc.). Useful for layout markup — `<div>`s, `{for}` loops, widgets, `{if}` blocks — where stray paragraphs break the layout.

A passage's own top-level text keeps its paragraphs, so prose still reads as prose. To remove those too, tag the passage `[nobr]` or wrap the text in `{nobr}...{/nobr}`.

| Content                                                                   | `setNobr(false)` (default) | `setNobr(true)` | `[nobr]` passage tag |
| ------------------------------------------------------------------------- | -------------------------- | --------------- | -------------------- |
| Top-level text of a passage, dialog, `PassageHeader` / `PassageFooter`    | `<p>`                      | `<p>`           | no `<p>`             |
| Text inside macros (`{if}`, `{for}`, widgets, …), HTML elements, includes | `<p>`                      | no `<p>`        | no `<p>`             |

```
{do}
  Story.setNobr(true);  // no <p> inside macros, elements and includes
  Story.setNobr(false); // re-enable (default)
{/do}
```

### `Story.setCSS(enabled)`

Enable or disable all built-in Spindle styles. Useful when you want full control over styling without needing to override every default rule.

```
{do}
  Story.setCSS(false); // disable all built-in styles
  Story.setCSS(true);  // re-enable (default)
{/do}
```

### `Story.setTransition(config)`

Set the default transition used for all passage navigations. Pass `null` to revert to the built-in default (`fade-through`, 300ms, 50ms pause).

| Property   | Type      | Default | Description                                             |
| ---------- | --------- | ------- | ------------------------------------------------------- |
| `type`     | `string`  | —       | `'none'`, `'fade'`, `'fade-through'`, `'crossfade'`     |
| `duration` | `number?` | `300`   | Animation duration in milliseconds                      |
| `pause`    | `number?` | `50`    | Pause between outgoing and incoming (fade-through only) |

```
{do}
  Story.setTransition({ type: 'crossfade', duration: 600 });
  Story.setTransition({ type: 'none' }); // disable transitions
  Story.setTransition(null); // revert to default
{/do}
```

### `Story.setNextTransition(config)`

Set a one-shot transition for the next navigation only. The navigation claims the override before its `afternavigate` handlers run, even if passage tags override the visual result. An override set in `afternavigate` applies to the following navigation.

```
{do}
  Story.setNextTransition({ type: 'none' }); // next navigation is instant
  Story.goto("DroneAttack");
{/do}
```

### `Story.save(slot?, custom?)`

Perform a save. When `slot` is provided, saves to a named slot instead of the default autosave slot. Pass `custom` to attach metadata that can be retrieved later via `getSaveInfo()`. The save snapshots the metadata after synchronous `beforesave` handlers run. Metadata must contain JSON-compatible values so that it can round-trip through a save export. The save rejects before replacing the slot if its metadata cannot round-trip.

A save queued behind a pending slot load copies its metadata when `Story.save()` is called. When the queued save runs `beforesave`, the handlers receive that save's copy and can update it before it is stored.

```javascript
Story.save(); // default slot
Story.save('my-slot'); // named slot
Story.save('day-3', { day: 3, phase: 'morning' }); // with custom metadata
```

Returns a `Promise<void>` that resolves once the save is persisted: `aftersave` handlers have run, `hasSave(slot)` is `true` and `listSaves()` includes it. It rejects if storage fails, or if the state holds a value a save cannot hold, with an error naming the variable (`spindle: Cannot save a function (at $player.onHit)`; see [What Cannot Be Saved](saves.md#what-cannot-be-saved)). The error is also logged. Ignoring the promise is fine — a failure then only shows up in the console.

```javascript
await Story.save('slot-2');
renderSlots(await Story.listSaves()); // includes slot-2
```

Save operations (`save`, `load`, `deleteSave`, `getSaveInfo`, `listSaves`, `exportSave`, `importSave` and `Story.storage`'s) take effect in the order they are called, whether or not their promises are awaited: `Story.save('a'); Story.deleteSave('a');` leaves slot `a` empty, and a `load()` called after a `save()` loads that save.

### `Story.load(slot?)`

Load a saved game. When `slot` is provided, loads from the named slot. A load restores the state at the start of the saved passage (or the state [`Story.recordMoment()`](#story-recordmoment) recorded there since), plus the variables a `beforesave` handler changed. Other variables changed on that passage after entering it are not restored, and the passage runs again (see [What a Load Restores](saves.md#what-a-load-restores)).

```javascript
Story.load(); // load from default slot
Story.load('my-slot'); // load from named slot
```

Loading moves the game to the playthrough of the loaded save, so saves made afterwards are grouped with it (no change if the save belongs to the current playthrough). The switch takes effect in call order. In `Story.load('a'); Story.save('b');`, the save runs `beforesave` and captures the game after the load has applied. If a subsequent restart or direct load supersedes the slot load before it applies, the queued save captures what the load would restore. If the slot has no usable save and the game has since moved on, the queued save keeps its call-time snapshot. Both fallbacks skip `beforesave` so the hooks do not run in a different game state. See [Playthroughs](saves.md#playthroughs).

Returns a `Promise<void>` that resolves once the loaded state is applied (immediately, with nothing changed, if the slot is empty) and rejects if loading fails: for example if the save holds an instance of a class that is not registered, or was made by an incompatible version of Spindle (see [Save Format](saves.md#save-format)). A restart called after `load()` (before the save has been read) wins over it: the promise then resolves without loading, and no `beforeload`/`afterload` events fire.

If a `beforeload` handler throws, loading rejects before replacing gameplay or adopting the saved playthrough. Saves made by the handler or after the rejected load stay in the playthrough being played.

Inside running code, `Story.load()` takes its place among the save operations at the call, like `Story.save()` (the code's writes so far are applied first), but the loaded state replaces the game once the save has been read, after the code has finished.

### `Story.hasSave(slot?)`

Returns `true` if a save exists for the given slot. Checks actual storage (persists across page reloads).

```javascript
Story.hasSave(); // check default slot
Story.hasSave('my-slot'); // check named slot
```

### `Story.getSaveInfo(slot?)`

Returns a `Promise<SaveInfo | null>` with metadata for the given save slot.

```javascript
const info = await Story.getSaveInfo('my-slot');
if (info) {
  console.log(info.title); // "Room - 3:42 PM"
  console.log(info.passage); // "Room"
  console.log(info.updatedAt); // "2026-03-22T15:42:00.000Z"
  console.log(info.custom); // { day: 3, phase: "morning" }
}
```

The `SaveInfo` object contains: `slot`, `title`, `passage`, `createdAt`, `updatedAt`, `custom`.

The default save reports `slot` as `''`. Every slot method accepts `''` for the default slot as well, so you can pass `slot` from `getSaveInfo()` or `listSaves()` straight to `load()`, `deleteSave()`, `exportSave()` and `importSave()`.

### `Story.listSaves()`

Returns a `Promise<SaveInfo[]>` listing all known saves (default + named slots).

```javascript
const saves = await Story.listSaves();
for (const save of saves) {
  console.log(`${save.slot || 'autosave'}: ${save.title}`);
}
```

### `Story.deleteSave(slot?)`

Delete a save by slot name. Omit `slot` to delete the default autosave.

```javascript
Story.deleteSave(); // delete default save
Story.deleteSave('my-slot'); // delete named slot
```

Returns a `Promise<void>` that resolves once the save is removed (`hasSave(slot)` is `false`, `listSaves()` no longer lists it) and rejects if deleting fails.

### `Story.exportSave(slot?)`

Returns a `Promise<SaveExport | null>` with the save in the given slot as a portable plain object, or `null` if the slot is empty. It is the same format as the Export button in the `{saves}` dialog. Use `JSON.stringify` to write it to a file.

```javascript
const data = await Story.exportSave('slot-1');
if (data) {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'slot-1.json';
  a.click();
  URL.revokeObjectURL(a.href);
}
```

The `SaveExport` object contains `formatVersion`, `ifid`, `exportedAt` and `save` (`{ meta, payload }`). `save.payload` is the stored form of the game (`{ formatVersion, data }`, see [Save Format](saves.md#save-format)); treat it as opaque. Use `save.meta.title` and `save.meta.custom` to preview a file before importing it.

### `Story.importSave(data, slot?)`

Imports a save export into a slot and replaces any save already in that slot. Omit `slot` to import into the default autosave slot. Returns a `Promise<SaveInfo>` with the slot's new metadata. Afterwards `Story.hasSave(slot)` is `true` and `Story.load(slot)` loads the imported save.

```javascript
const text = await file.text();
try {
  const info = await Story.importSave(JSON.parse(text), 'slot-2');
  console.log('Imported ' + info.title);
} catch (err) {
  console.error(err.message); // invalid file, or a save from another story
}
```

The promise rejects, and the slot is left unchanged, if `data` is not a valid save export, if it was made by an incompatible version of Spindle (including exports from before save format versions, which have `version: 1` instead of `formatVersion`), or if it comes from a different story (its IFID does not match). The imported save keeps its title and `custom` metadata. If its playthrough doesn't exist in this browser, it is grouped under an "Imported" playthrough. Importing does not load the save.

### `Story.defineMacro(config)`

Register a custom macro. See [Custom Macros](custom-macros.md) for full details.

| Property      | Type        | Description                                                                                     |
| ------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `name`        | `string`    | Macro name (case-insensitive)                                                                   |
| `block`       | `boolean?`  | Declare as block macro (`{macro}...{/macro}`). Auto-set when `subMacros` given                  |
| `interpolate` | `boolean?`  | Resolve variable interpolations in className/id                                                 |
| `merged`      | `boolean?`  | Provide `ctx.merged` 4-tuple: variables, temporaries, locals, transients; plus `ctx.evaluate()` |
| `storeVar`    | `boolean?`  | Bind to a `$variable`: `ctx.varName`, `ctx.value`, `ctx.setValue()`                             |
| `subMacros`   | `string[]?` | Register sub-macro names for branching                                                          |
| `description` | `string?`   | Optional description for tooling (LSP hover, doc generation)                                    |
| `parameters`  | `array?`    | Optional parameter definitions for tooling (see below)                                          |
| `render`      | `function`  | `(props, ctx) => VNode \| null` — the render function                                           |

```
{do}
  Story.defineMacro({
    name: "shout",
    render: function(props, ctx) {
      return ctx.h("span", null, props.rawArgs.toUpperCase());
    }
  });
{/do}
```

The `ctx` object provides `h`, `renderNodes`, `renderInlineNodes`, `collectText`, `sourceLocation`, `hooks`, and any values from the enabled feature flags. The `render` function runs inside a Preact component and can call hooks via `ctx.hooks`.

### `Story.getMacroRegistry()`

Returns an array of metadata objects describing all registered macros (built-in and user-defined). Useful for tooling, debugging, and introspection.

```javascript
var macros = Story.getMacroRegistry();
macros.forEach(function (m) {
  console.log(m.name, m.block ? 'block' : 'inline', m.source);
});
```

Each metadata object has these properties:

| Property      | Type                          | Description                                               |
| ------------- | ----------------------------- | --------------------------------------------------------- |
| `name`        | `string`                      | Macro name                                                |
| `block`       | `boolean`                     | Whether the macro accepts children (`{macro}...{/macro}`) |
| `subMacros`   | `string[]`                    | Registered sub-macro names (e.g. `['case', 'default']`)   |
| `storeVar`    | `boolean \| undefined`        | Whether the macro binds to a `$variable`                  |
| `interpolate` | `boolean \| undefined`        | Whether variable interpolation is enabled                 |
| `merged`      | `boolean \| undefined`        | Whether `ctx.evaluate()` is available                     |
| `source`      | `'builtin' \| 'user'`         | Whether the macro is built-in or user-defined             |
| `description` | `string \| undefined`         | Optional description (set by macro author for tooling)    |
| `parameters`  | `ParameterDef[] \| undefined` | Optional parameter definitions for tooling                |

### `Story.registerClass(name, constructor)`

Register a class so its instances can be cloned, saved, and restored with their prototype intact. A save refuses instances of classes that are not registered, and loading a save fails if a class it holds is no longer registered. A class may extend `Array`, `Map`, `Set`, `Date`, `RegExp` or `Error`; registering one that extends another built-in whose value a save cannot hold (a typed array, `URL`, `Promise`, ...) throws.

| Parameter     | Type       | Description                                   |
| ------------- | ---------- | --------------------------------------------- |
| `name`        | `string`   | Unique name for the class (used in save data) |
| `constructor` | `Function` | The class constructor                         |

```
{do}
  class Player {
    constructor(data) { Object.assign(this, data); }
    damage(amount) { this.hp = Math.max(0, this.hp - amount); }
    get isDead() { return this.hp <= 0; }
  }
  Story.registerClass('Player', Player);
  $player = new Player($player);
{/do}
```

See [Using Classes](variables.md#using-classes) for full details.

### `Story.deferRender()` and `Story.ready()`

`Story.deferRender()` pauses the main passage display, showing the optional [`StoryLoading`](special-passages.md#storyloading) passage instead. Call it from story JavaScript or `StoryInit` before starting asynchronous setup. `Story.ready()` resumes the current passage display once that work finishes. Both return `void`.

```
:: StoryInit
{do}
  Story.deferRender();
  fetch("data.json")
    .then(response => response.json())
    .then(data => Story.set("data", data))
    .finally(() => Story.ready());
{/do}
```

Declare `$data` in `StoryVariables`, for example with a `null` default. Always call `ready()`, including on failure, to release the loading display. Repeated `deferRender()` calls while already waiting share one pending wait; a single `ready()` releases it. Calling `ready()` without a pending wait does nothing.

## Passage Lookup

### `Story.currentPassage()`

Returns the full passage object for the current passage, or `undefined` if not found.

```js
var p = Story.currentPassage();
console.log(p.name); // "Forest"
console.log(p.tags); // ["dark", "outdoor"]
console.log(p.metadata); // { position: "600,400" }
```

### `Story.previousPassage()`

Returns the full passage object for the previous passage in history, or `undefined` if there is no previous passage (e.g. on the start passage).

```js
var prev = Story.previousPassage();
if (prev) {
  console.log('Came from: ' + prev.name);
}
```

### Passage object

Both methods return a passage object with these properties:

| Property   | Type                     | Description                                                                       |
| ---------- | ------------------------ | --------------------------------------------------------------------------------- |
| `pid`      | `number`                 | Passage ID from the story data                                                    |
| `name`     | `string`                 | Passage name                                                                      |
| `tags`     | `string[]`               | Tags from the passage header                                                      |
| `metadata` | `Record<string, string>` | Metadata from the Twee 3 passage header (e.g. `position`, `size`, or custom keys) |
| `content`  | `string`                 | Raw passage content                                                               |

The `metadata` field contains all attributes from the passage header's JSON metadata block. In Twee 3 format, this is the JSON object at the end of the header line:

```
:: Forest [dark outdoor] {"position":"600,400","size":"100,200","difficulty":"hard"}
```

Standard keys like `position` and `size` are included alongside any custom keys the author adds.

## Passage Tracking

Spindle tracks how many times each passage has been **visited** (navigated to) and **rendered** (visited or included). Back/forward navigation does not increment counts — only new visits and `{include}` calls do.

### `Story.visited(name?)`

Returns the number of times the player has visited the named passage. If `name` is omitted, uses the current passage.

```
{do}
  var count = Story.visited("Dark Cave");
  var thisCount = Story.visited(); // current passage
{/do}
```

### `Story.hasVisited(name?)`

Returns `true` if the player has visited the named passage at least once. If `name` is omitted, uses the current passage.

### `Story.hasVisitedAny(...names)`

Returns `true` if the player has visited **any** of the named passages.

```
{do}
  if (Story.hasVisitedAny("Cave", "Forest", "Mountain")) { ... }
{/do}
```

### `Story.hasVisitedAll(...names)`

Returns `true` if the player has visited **all** of the named passages.

### `Story.rendered(name?)`

Returns the number of times the named passage has been rendered — this includes both visits and `{include}` calls. If `name` is omitted, uses the current passage.

### `Story.hasRendered(name?)`

Returns `true` if the named passage has been rendered at least once. If `name` is omitted, uses the current passage.

### `Story.hasRenderedAny(...names)`

Returns `true` if **any** of the named passages have been rendered at least once.

### `Story.hasRenderedAll(...names)`

Returns `true` if **all** of the named passages have been rendered at least once.

## History

Every navigation records a **moment**: the passage entered, and the story variables as they were on entering it. `Story.back()` and `Story.forward()` move through the moments and restore those variables. [`Story.config.maxHistory`](#story-config-maxhistory) limits how many moments are kept.

### `Story.history`

The moments kept, oldest first (read-only).

| Member              | Type     | Description                                                                                                |
| ------------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `length`            | `number` | The number of moments kept                                                                                 |
| `index`             | `number` | The index of the current moment; `0` is the oldest moment kept                                             |
| `passage(index?)`   | `string` | The passage name of the moment at `index`, or of the current moment when `index` is left out               |
| `variables(index?)` | `object` | The story variables recorded for the moment at `index`, or for the current moment when `index` is left out |

```js
var h = Story.history;
console.log(h.length); // 3
console.log(h.index); // 2: the newest moment
console.log(h.passage()); // "Forest"
console.log(h.passage(0)); // "Start"
console.log(h.variables(1).gold); // $gold on entering the second moment

// What Back and Forward buttons of your own can do
var canGoBack = h.index > 0;
var canGoForward = h.index < h.length - 1;
```

`variables()` returns the state **on entering** the moment, which is what Back and Forward restore. Changes made since in the passage (a button, an input) are not in it; read those with `Story.get()`. The result is a frozen copy, keyed by variable name without the `$`: writing to it throws in strict mode and never changes the history. Temporary and transient variables are not recorded.

`passage()` and `variables()` throw a `RangeError` that names the valid range when the history has no moment at `index`:

```js
Story.history.passage(7);
// RangeError: spindle: History index 7 is out of range: the history holds moments 0 to 2.
```

Indexes count from the oldest moment **kept**. Once the history has reached `Story.config.maxHistory`, each new moment drops the oldest one, so index `0` is no longer the start passage and a moment's index goes down as older ones are dropped.

In a `beforenavigate` handler the values are those before the move, in an `afternavigate` handler those after it (see [Navigation events](#navigation-events)). A new step taken after going back drops the moments after the current one, so after a `'navigate'` the current moment is always the newest:

```js
// Tell the player what a new step changed
Story.on('afternavigate', function (to, from, kind) {
  var h = Story.history;
  if (kind !== 'navigate' || h.index === 0) return;
  var before = h.variables(h.index - 1).gold;
  var now = h.variables().gold;
  if (now !== before) console.log('Gold: ' + before + ' → ' + now);
});
```

After `Story.load()`, and after a page refresh restores the [session](saves.md#session-persistence), `Story.history` is the loaded game's history (trimmed to `Story.config.maxHistory`). After `Story.restart()` it holds the start moment only.

While the story JavaScript first runs, the story has not started: `length` is `0`, `index` is `-1`, and `passage()` and `variables()` throw. From the first `storyinit` event on there is always a current moment.

## Actions

Interactive components (links, buttons, inputs, menubar buttons) automatically register themselves as **actions** — discoverable, programmatically executable units. This enables automated testing, AI agent integration, and story coverage analysis without DOM interaction.

### `Story.passage`

The current passage name (read-only).

```js
console.log(Story.passage); // "Start"
```

### `Story.getActions()`

Returns an array of all currently registered actions.

```js
var actions = Story.getActions();
actions.forEach(function (a) {
  console.log(a.id, a.type, a.label);
});
```

Each action object has these properties:

| Property   | Type        | Description                                                                   |
| ---------- | ----------- | ----------------------------------------------------------------------------- |
| `id`       | `string`    | Unique identifier (e.g. `link:Forest`)                                        |
| `type`     | `string`    | Action type (see below)                                                       |
| `label`    | `string`    | Display text                                                                  |
| `target`   | `string?`   | Destination passage (links, dialogs)                                          |
| `variable` | `string?`   | Bound variable name (inputs only)                                             |
| `options`  | `string[]?` | Available options (cycle/listbox)                                             |
| `value`    | `unknown?`  | Current value (inputs)                                                        |
| `disabled` | `boolean?`  | Whether the action is currently disabled, including native fieldset disabling |

Action types: `link`, `button`, `cycle`, `textbox`, `numberbox`, `textarea`, `checkbox`, `radiobutton`, `listbox`, `back`, `forward`, `restart`, `save`, `load`, `dialog`, `open-dialog`, `close-dialog`.

- `dialog` is a menubar button that opens a built-in dialog (`{saves}`, `{settings}`).
- `open-dialog` is a [`{dialog}`](macros.md#dialog) button; its `target` is the passage it shows.
- `close-dialog` is the `✕` button of an open dialog, however it was opened (`{dialog}`, `Story.openDialog()`, a `{watch}` with `dialog`, the menubar). It is listed while the dialog is shown, and not at all for a dialog without the button (`noclose`, or `dismissible: false`); its `target` is the dialog's passage.

#### Action IDs

IDs are generated automatically from the action type and a content-based key:

- Links: `link:PassageName`
- Buttons: `button:"Take damage"`
- Inputs: `textbox:$name`, `cycle:$weapon`
- Menubar: `back:back`, `forward:forward`, `restart:restart`, `save:quicksave`, `load:quickload`, `dialog:saves`, `dialog:settings`
- Dialogs: `open-dialog:"View Inventory"` (the `{dialog}` arguments as written), `close-dialog:Inventory` (the passage shown)

When multiple actions share the same base ID (e.g. two links to the same passage), a suffix is added: `link:Forest`, `link:Forest:2`, `link:Forest:3`.

Suffixes are counted afresh on every navigation, so a passage's actions get the same IDs each time it is shown. Controls that stay mounted across navigations, such as those in `StoryInterface`, keep their IDs, and the passage's actions skip them: with `[[Forest]]` in both `StoryInterface` and the passage, the interface link is `link:Forest` and the passage link `link:Forest:2`. A generated ID is never one another control has, so a link to a passage named `Forest:2` is `link:Forest:2:2` when two links to `Forest` come first.

Authors can override the generated ID using the `#id` syntax: `[[#my-link Go|Forest]]`. Author IDs should be unique among the controls on screen: when two mounted controls share one, a warning is logged and `Story.getActions()` lists only the newer.

### `Story.performAction(id, value?)`

Execute an action by its ID. Throws if the action is not found or is disabled.
An action associated with a control inside authored `inert` content is disabled.

```js
Story.performAction('link:Forest'); // click a link
Story.performAction('textbox:$name', 'Alice'); // fill a textbox
Story.performAction('cycle:$weapon'); // cycle to next option
```

When called via `performAction`, `{restart}` and `{quickload}` skip their confirmation dialogs.

An action that finishes later, such as `{quicksave}` and `{quickload}` (they wait for storage), makes `performAction` return a `Promise` that settles when it has finished (and rejects if it fails). `await` it, or call [`Story.waitForActions()`](#storywaitforactions), which also waits for every action performed this way that is still running:

```js
Story.performAction('load:quickload');
await Story.waitForActions();
console.log(Story.passage); // the loaded passage
```

A custom action registered with `ctx.useAction()` takes part the same way when its `perform` returns a promise. Inside its callback, use `await Story.waitForActions({ includeRunningActions: false })` to wait for rendered controls without waiting for the callback itself. The default wait includes running actions and would wait for itself.

### `Story.on(event, callback)`

Subscribe to story events. Returns an unsubscribe function.

```js
// Navigation events (see "Navigation events" below)
var unsub = Story.on('afternavigate', function (to, from, kind) {
  console.log('Navigated from ' + from + ' to ' + to + ' (' + kind + ')');
});

// The passage's DOM is in the document (see "Render events" below)
Story.on('passagerender', function (passage, el) {
  initPager(el);
});

// Action registry changes (components mount/unmount)
Story.on('actionsChanged', function () {
  console.log('Actions:', Story.getActions().length);
});

// Story initialization (fires on boot and after every restart)
Story.on('storyinit', function () {
  console.log('Story initialized — re-sync external state here');
});

// Variable changes
Story.on('variableChanged', function (changed) {
  // changed = { health: { from: 100, to: 90 }, ... }
  for (var key in changed) {
    console.log(key + ': ' + changed[key].from + ' → ' + changed[key].to);
  }
});

// A setting changed in the settings dialog or by Story.settings.set()
// (see settings.md#reacting-to-changes)
Story.on('settingchanged', function (name, value) {
  if (name === 'theme') document.body.dataset.theme = value;
});

// Loading a game: `slot` is the named slot passed to Story.load(slot),
// or undefined for the default slot, the saves dialog, and session
// restore after a page refresh. A save made in `beforeload` belongs to
// the playthrough being left; when `afterload` fires, the game is in the
// loaded save's playthrough
Story.on('beforeload', function (slot) {
  console.log('Loading ' + (slot || 'game'));
});
Story.on('afterload', function (slot) {
  console.log('Loaded', Story.get('health'));
});

// Later: stop listening
unsub();
```

#### Navigation events

| Event            | Arguments                                          | Fires when                                                                                                                                           |
| ---------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `beforenavigate` | `(passageName: string, kind: NavigationKind)`      | The story is about to move to `passageName`. `Story.passage`, the variables and [`Story.history`](#story-history) are those of the moment it leaves. |
| `afternavigate`  | `(to: string, from: string, kind: NavigationKind)` | The story has moved from passage `from` to passage `to`. `Story.passage`, the variables and `Story.history` are those of the moment it arrived at.   |

`kind` says how the story moved:

| `kind`       | The move                                                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'navigate'` | A navigation that records a new [history](#history) moment: a link, `{goto}`, `Story.goto()`, a `goto` fired by a [watcher](#story-watch-condition-callbackoroptions). |
| `'back'`     | `Story.back()` or the `{back}` button: the story moved to the moment before the current one. No moment is recorded.                                                    |
| `'forward'`  | `Story.forward()` or the `{forward}` button: the story moved to the moment after the current one. No moment is recorded.                                               |

A handler that takes fewer arguments works as before. A restart or a load fires neither event: a restart fires `beforerestart` and `storyinit`, a load `beforeload` and `afterload`.

```js
// Autosave when the player takes a new step, not when they move back or
// forward through steps already taken
Story.on('afternavigate', function (to, from, kind) {
  if (kind === 'navigate') Story.save('auto');
});
```

A `beforenavigate` handler that itself navigates, goes back or forward, restarts or loads takes the story where it says: the move it was called for is dropped, and no `afternavigate` fires for that move. The handler's own move fires its events, with its own `kind`.

#### Render events

`afternavigate` fires as soon as the story state changes, before the new passage is rendered (with a `fade-through` transition the new passage mounts only after the outgoing fade). Code that needs the rendered DOM — pagers, drag-and-drop, focus, third-party widgets — listens for the render events instead:

| Event           | Arguments                            | Fires when                                                                                                                                                                               |
| --------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `passagerender` | `(passage: string, el: HTMLElement)` | A passage's `.passage` element has been committed to the DOM: first render, navigation, back/forward, restart, load. `el` is the live element, never the outgoing transition snapshot.   |
| `dialogrender`  | `(passage: string, el: HTMLElement)` | A dialog has opened and rendered (`Story.openDialog()`, `{dialog}`, `watch` dialogs, menubar dialogs). `el` is its `.dialog-panel`.                                                      |
| `dialogclose`   | `(passage: string)`                  | A dialog has closed, whichever way: the `✕` button, Escape, a backdrop click, `Story.closeDialog()`, `Story.closeAllDialogs()`, a restart, or leaving the passage of an open `{dialog}`. |

`passagerender` and `dialogrender` fire once per mount, after the DOM commit and before the browser paints. An exception in a handler is logged to the console and does not break rendering.

```js
Story.on('dialogrender', function (passage, panel) {
  if (passage === 'Inventory') initDragAndDrop(panel);
});
Story.openDialog('Inventory');
```

`dialogclose` fires once for each `dialogrender`, with the same `passage` (`''` for a dialog without one). By then the dialog is out of the DOM (when it closed because the story left its passage, a transition may still show an inert copy of the outgoing passage, dialog included, until the transition ends), focus is back on the element that had it before the dialog opened (if that element is still there), and `Story.isDialogOpen()` is `true` only if other dialogs are still open. A handler can release what it set up in `dialogrender`, and can move focus itself:

```js
Story.on('dialogclose', function (passage) {
  if (passage === 'Inventory') stopDragAndDrop();
  // The control that opened the dialog may be gone by now
  if (document.activeElement === document.body) {
    document.querySelector('.passage a, .passage button')?.focus();
  }
});
```

Dialogs that close together (`Story.closeAllDialogs()`, a restart) each fire their own `dialogclose`, the innermost first. Those a restart closes fire after `storyinit`. A dialog still open when the page is closed or reloaded fires nothing. As with the render events, an exception in a handler is logged to the console and the other handlers still run.

Content that re-renders _inside_ a passage or dialog because a variable changed does not fire these events. For DOM work tied to such content, use a [custom macro](custom-macros.md#stateful-macros-with-hooks) with `ctx.hooks.useEffect`, which runs after the macro's own content is committed.

### `Story.waitForActions()`

Returns a `Promise` that resolves with the current actions after the UI has settled: every action performed with `performAction` that is still running (such as a `{quickload}`) has finished, then two animation frames, and, if a navigation is still being rendered (for example during a `fade-through` transition), until the current passage has been mounted. This includes a navigation to the passage already shown, which mounts it anew. Useful in scripts that navigate and then need to inspect the new passage's actions.

```js
Story.goto('Forest');
Story.waitForActions().then(function (actions) {
  console.log('Forest has ' + actions.length + ' actions');
});
```

The optional `includeRunningActions` flag defaults to `true`. Set it to `false` inside an asynchronous action callback when you need the destination's rendered controls before finishing:

```js
const perform = async () => {
  await fetchGameData();
  Story.goto('Forest');
  const actions = await Story.waitForActions({ includeRunningActions: false });
  // Inspect the rendered Forest controls here.
};
```

This option waits for rendering and transitions, while skipping the running-action completion barrier. External callers can continue to use the default wait, or `await Story.step(id)`, to await the callback and its effects.

### `Story.observe()`

Returns what a reader sees and can do right now, as plain data that can be cloned or serialized. It is meant for dev tooling such as an agent or a test that plays the story:

```js
const o = Story.observe();
// {
//   passage: 'Start',
//   text: 'You have 3 gold. Shop View Inventory Earn',
//   context: 'Gold: 3',
//   dialogs: [],
//   actions: [
//     { id: 'link:Shop', type: 'link', label: 'Shop', target: 'Shop' },
//     { id: 'open-dialog:"View Inventory"', type: 'open-dialog', label: 'View Inventory', target: 'Inv' },
//     { id: 'button:"Earn"', type: 'button', label: 'Earn' },
//   ],
//   errors: [],
//   turn: 1,
// }
```

- `passage`: the current passage's name.
- `text`: the text of the passage area, including its header and footer but not the `StoryInterface` chrome (menubars, sidebars). Controls show as markers such as `[textbox $name: "Alice"]`; hidden elements are left out.
- `context`: the rendered [`StoryContext`](special-passages.md#storycontext) passage, or `null` if the story has none. The first `observe()` mounts it.
- `dialogs`: the open dialogs, `{ passage, text }` each, in the order they were opened (innermost last). `passage` is `''` for a dialog that shows no passage, such as the menubar's Saves dialog. A dialog's text appears only here, not in `text` or in the dialog it was opened from.
- `actions`: the actions of [`getActions()`](#storygetactions) without `perform`, filtered by [`setObservedActions()`](#storysetobservedactionsrules). Controls hidden by markup, CSS, or collapsed details are omitted; hidden initialization and click-body trees publish no actions. A dialog is modal: while one is open, only the actions of the controls in the innermost open dialog are offered, its `close-dialog` included, not those of the passage, the story interface or the dialogs beneath it. `step()` still takes any action ID.
- `errors`: the messages of the macro errors on screen in the passage, the dialogs and `StoryContext` (not those in hidden elements), then the runtime errors (such as a failed save or a `Story.goto()` to a missing passage) as `<what failed>: <message>`. A runtime error stays listed, in every observation, until the reader dismisses its banner or the story clears it.

- `turn`: the navigation count. A link moves it forward; an input or a button that only sets variables leaves it as it is.

Observation text keeps table cells separated by tabs and rows by newlines. A closed `<details>` contributes only its first `<summary>`; errors in its collapsed body are omitted until it opens. Stylesheet rules such as `display: none` and `visibility: hidden` hide text and errors too, including in dialogs and `StoryContext`. A later observation reflects visibility changes. `StoryContext` accepts inline styles and uses the page's stylesheets. A `<style>` element or stylesheet link in its markup, including in an included passage, reports an error in the observation. Variable and inline expression failures are reported as local errors.

CSS block boxes start and end observation lines, including spans and custom elements styled as blocks. Inline boxes and `display: contents` remain contiguous. Text with `white-space: pre`, `pre-wrap` or `break-spaces` keeps spaces and newlines within the text and at the end of the observation. Text with `pre-line` keeps newlines while collapsing spaces. These rules follow inherited styles and explicit overrides. Normal-mode source newlines collapse to spaces, including beside preformatted text. The observation trims ordinary trailing whitespace and generated block breaks.

`content-visibility: hidden` omits an element's contents and descendant actions while preserving its own box, where CSS layout containment applies. Ordinary inline elements and `display: contents` keep their visible contents. Author CSS can override the `hidden` attribute; observations follow the resulting visibility, including `hidden="until-found"` until its contents are revealed. During `{type}`, text and errors contain only the revealed prefix. A control is offered after its full text label is revealed, including typewriters nested inside a custom control's label; controls without DOM text wait until typing finishes. These reveal rules also apply headlessly, without layout measurements.

Native HTML controls also show their current state without an action registration. Text fields use their live values and report any displayed placeholder separately, as in `[input: "", placeholder: "Access code"]`. Nonempty password fields use a fixed mask. Checkboxes and radios show checkedness. Selects show the selected option labels as an array when multiple selections are allowed. Hidden inputs are omitted. SVG text and HTML inside `foreignObject` contribute text. SVG titles, descriptions, metadata, and definition subtrees are omitted.

Local SVG `<use>` references contribute text at each instance position, with visibility inherited from that instance's `<use>` host. Unused definitions and external references remain excluded; cyclic or excessively expanding references are bounded.

Action `value` fields are detached snapshots: JSON trees keep their strings, numbers, booleans, nulls, arrays and objects. Other values use Spindle's stable text description: for example, `1n` becomes `"1n"`, `Symbol('key')` becomes `'Symbol("key")'`, and a cyclic object can become `'{"self":<ref 0>}'`. Unreadable values become `"<unkeyable>"`. These descriptions are for inspection; pass a new input value to `step()` to edit a control. `getActions()` continues to expose the original values.

Before the story interface or its first passage mounts, `observe()` throws `spindle: Story.observe() needs a mounted story`. If the mounted interface has no passage display, `text` is empty and `actions` can still include interface controls.

### `Story.step(id, value?)`

Performs an action as [`performAction()`](#storyperformactionid-value) does, waits as [`waitForActions()`](#storywaitforactions) does, and resolves with `Story.observe()`. It takes any action ID, also one `observe()` doesn't offer, and rejects when the action is unknown or disabled or its promise rejects. It doesn't wait for `{timed}` content or other timers.

```js
let o = Story.observe();
o = await Story.step('link:Shop');
o = await Story.step('textbox:$name', 'Alice');
```

### `Story.setObservedActions(rules)`

Sets which actions `observe()` offers. By default it leaves out `back`, `forward`, `restart`, `save`, `load` and the menubar's Saves and Settings dialogs (`dialog`), which aren't moves in the story. `exclude` removes the actions that match any of its matchers; `include` puts back default-excluded actions that match. `exclude` wins over `include`. A matcher has the fields of an automation [action matcher](automation.md#assert): `id`, `type`, `target`, `variable`, `label` and `disabled`.

```js
Story.setObservedActions({
  exclude: [{ type: 'open-dialog', label: 'Stats' }],
  include: [{ type: 'restart' }], // a roguelike where restarting is a real choice
});
```

A second call replaces the rules; they stay in force across `Story.restart()`. Call it from story JavaScript or a `StoryInit` `{do}`. A rule that isn't a valid matcher (an unknown field, a value of the wrong type) throws, naming the rule. `getActions()`, `performAction()` and `step()` still see every action.

## Random Numbers

Spindle includes a seedable pseudo-random number generator (PRNG) for reproducible randomness across save/load cycles. Initialize it in `StoryInit`, then use `random()` and `randomInt()` in expressions or via the Story API.

### `Story.prng.init(seed?, useEntropy?)`

Initialize the PRNG. Call this in `StoryInit` to enable seeded randomness.

| Parameter    | Type      | Default | Description                                                                                                        |
| ------------ | --------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `seed`       | `string?` | —       | Seed string. If omitted, a random seed is generated.                                                               |
| `useEntropy` | `boolean` | `true`  | Mix in `Date.now()` and `Math.random()` for unique playthroughs. Set to `false` for fully deterministic sequences. |

```
:: StoryInit
{do}
  Story.prng.init("my-seed");
{/do}
```

### `Story.prng.isEnabled()`

Returns `true` if the PRNG has been initialized.

### `Story.prng.seed`

The current seed string (read-only).

### `Story.prng.pull`

The number of times `random()` has been called since initialization (read-only).

### `Story.random()`

Returns a seeded random number in `[0, 1)`. Falls back to `Math.random()` if the PRNG is not initialized.

```
{do}
  var roll = Story.random();
{/do}
```

### `Story.randomInt(min, max)`

Returns a random integer between `min` and `max` (inclusive).

```
{do}
  var damage = Story.randomInt(1, 6);
{/do}
```

### Using in expressions

`random()` and `randomInt(min, max)` are available directly in expressions:

```
{set $damage = randomInt(1, 6)}
{if random() > 0.5}
  Critical hit!
{/if}
{print randomInt(1, 20)} on your perception check.
```

### Save/load behavior

PRNG state is automatically saved and restored. After loading a save, the random sequence continues from exactly where it was when the save was made. History navigation (back/forward) also restores the PRNG state from that point in the story.

Random numbers drawn in `beforesave`, `aftersave` and `afterload` handlers do not advance the sequence: the story draws the same values again afterwards. Saving therefore never changes the rolls that follow, and the game goes on after a load exactly as it would have after the save. Use `Math.random()` in these handlers for values that must not repeat the story's next rolls.

## Events

### `:storystartup`

A DOM event dispatched on `document` after the Story API is installed and author JavaScript has executed, but **before** passages are parsed or rendered. This is the right place for external scripts to register custom macros (including block macros) so they are available at parse time.

```js
document.addEventListener(':storystartup', function () {
  Story.defineMacro({
    name: 'choices',
    block: true,
    subMacros: ['choice'],
    render: function (props, ctx) {
      /* ... */
    },
  });
});
```

::: tip
You don't need `:storystartup` for macros defined in the story JavaScript (the `:: StoryScript` passage) — those run synchronously before `:storystartup` fires and before passages are parsed. The event is for **external scripts** loaded independently from the story format.
:::

### `:storyready`

A DOM event dispatched on `document` after Spindle has finished loading and rendering the first passage. Listen for it in your story JavaScript to run code once the story is fully ready.

```
{do}
  document.addEventListener(':storyready', function() {
    console.log('Story is ready!');
  });
{/do}
```

::: tip
Register your listener in the story JavaScript (the `:: StoryScript` passage or a `<script>` tag) rather than in `StoryInit`, since `StoryInit` runs before the DOM is rendered.
:::

## Properties

### `Story.title`

The story's title (read-only). Returns the name from the story data.

## Sub-objects

### `Story.settings`

The settings API. See [Settings](settings.md) for full details.

- `Story.settings.addToggle(name, options)` — define a toggle setting
- `Story.settings.addList(name, options)` — define a list setting
- `Story.settings.addRange(name, options)` — define a range setting
- `Story.settings.get(name)` — get a setting's current value
- `Story.settings.set(name, value)` — change a setting's value (emits `settingchanged` when the value differs)
- `Story.settings.getAll()` — get all settings as an object
- `Story.settings.hasAny()` — returns `true` if any settings are defined

### `Story.config`

Configuration options for the story engine.

#### `Story.config.maxHistory`

Get or set the maximum number of history moments to keep. Oldest entries are discarded when the limit is exceeded. Default: `40`. Assigning `NaN` throws a `RangeError` and preserves the current limit and history. [`Story.history`](#story-history) reads the moments kept.

Lowering the limit takes effect at once: history keeps the newest moments that include the current one, so `Story.back()` can't go further back than the new limit allows (if the player had gone back further than that, the moments after the newest kept one are dropped too). The session autosave is updated with the trimmed history, and a save made under a higher limit is trimmed when loaded. Raising the limit doesn't change history.

```
{do}
  Story.config.maxHistory = 20;  // keep fewer moments (less memory)
  Story.config.maxHistory = 100; // keep more moments (more undo range)
{/do}
```

Visit and render counts are unaffected by history trimming — they are tracked independently.

#### `Story.config.quickSaveKey` / `Story.config.quickLoadKey`

Get or set the keyboard shortcuts for quick save and quick load. Values are [`KeyboardEvent.key`](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/key) names. Defaults: `'F6'` and `'F9'`. Set a shortcut to `null` to disable it. The key then reaches the page as usual. The tooltips of the `{quicksave}` and `{quickload}` buttons follow the setting.

```js
// In the story JavaScript
Story.config.quickSaveKey = null; // disable F6 quick save
Story.config.quickLoadKey = null; // disable F9 quick load

Story.config.quickSaveKey = 'F5'; // or rebind
```

Text fields and editable page content receive their keystrokes without triggering either shortcut. Focused controls keep the keys that operate them, such as select type-ahead, arrow keys on sliders, and Space on checkboxes. Combinations using Ctrl, Meta, or Alt remain available to the browser. Like `maxHistory`, these settings survive `Story.restart()`.

### `Story.saves`

The saves API.

- `Story.saves.setTitleGenerator(fn)` — set a custom function to generate save titles. The function receives a payload object with `passage` and `variables` properties and must return a string.

```
{do}
  Story.saves.setTitleGenerator(function(payload) {
    return payload.passage + " (" + payload.variables.name + ")";
  });
{/do}
```
