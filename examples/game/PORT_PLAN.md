# Port Plan: Fennel world.fnl → LittleJS Box2D (JavaScript)

## Integration with the running game (index.html)

The Eval World is **scene 11**. Open `index.html` in a browser, then use **Arrow Up** until the scene name is **Eval World** (or press Arrow Up from scene 10).

**Wiring:**

- **game.js**  
  - Imports: `EvalWorld`, `mouseRecorderSystem`, `musicTiming`.  
  - `maxScenes = 12` (scenes 0–10 unchanged, 11 = Eval World).  
  - In **gameUpdate()**: if `EvalWorld.isEvalWorldScene(Scenes.scene)` then call `EvalWorld.updateEvalWorld()`, then record mouse (press/release/move) via `mouseRecorderSystem.recordMouseEvent(...)` with `LJS.mousePos` and `musicTiming.getCurrentBarTime()`.  
  - In **gameRenderPost()**: if Eval World scene, call `EvalWorld.renderEvalWorldPost()` (recorder UI, replay trails, replay cursors).

- **scenes.js**  
  - Imports `EvalWorld`.  
  - In **loadScene(11)**: set `sceneName = 'Eval World'`, call `EvalWorld.initEvalWorldScene()`.

- **evalWorld.js**  
  - **initEvalWorldScene()**: create `gameWorld` + `gameArea`, `objectRegistry.ensureCommonFields`, `collisionSystem.setGameContext(w)`, `collisionSystem.setRemoveObjectFn(...)`, `collisionSystem.setBarNumberFn(...)`, `musicTiming.reset()`, `mouseRecorderSystem.resetState()`, then spawn a few `LogicalValueObject` and add them via `objectRegistry.addObjectToAppropriateCollection`.  
  - **updateEvalWorld()**: `musicTiming.update(dt)`, advance bar and call `mouseRecorderSystem.startNewBar()` when bar changes, set `mouseRecorderSystem.state.currentBarTime`, call `mouseRecorderSystem.updateReplayPositions(...)`.  
  - **renderEvalWorldPost()**: draw recorder text, replay trail segments, replay cursor markers (world-space).

- **logicalObjects.js**  
  - `LogicalValueObject` extends `LJS.Box2dObject`, sets `this.type = 'value'`, implements `beginContact(other)` → `collisionSystem.handleContact(collisionSystem.getGameContext(), this, other)`.

Left mouse **grab** in scene 11 is still the default Box2D mouse joint (grab/release physics objects). Recording runs in parallel so replay trails and replay cursors appear after the first bar completes (4 s).

---

This document outlines how to port the Fennel “world” and its systems into the LittleJS Box2D JavaScript example, with focus on:

1. **Eval-based collision handling** – collisions between logical values in the Box2D world (with optional JS eval).
2. **Mouse recording and replay** – record mouse path and replay it; replays interact with physics; re-rendered cursors and cursor trails.

---

## 1. Source overview (Fennel)

| Concern | Fennel module | Role |
|--------|----------------|------|
| World / game loop | `world.fnl` | `make-lovedict`, game area, fonts, update/draw/mouse/key, physics step, damping, teleports |
| Collisions | `collision.fnl` | `setup-collision-callbacks`, dispatch by type pairs (value/function/eval/stack/match/wall), bounce, remove, eval |
| Mouse record/replay | `mouse-recorder-system.fnl` | Record events per bar, replay positions, live + replay cursors, drag, velocity on release, cursor trails |
| State / snapshots | `state-system.fnl` | Snapshots, reset, restore (incl. mouse state) |
| Objects | `object-registry.fnl` | Collections (anchored, physics, ghost, walls), add/remove, get renderable/interactive |
| Physical | `physical.fnl` | Create bodies, stack value copy, object copy, null value |
| Render | `render.fnl` | Draw objects, cursor, trails, recorder UI |
| Music / timing | `music.fnl` | Bar number, bar time, sync (used for replay timing) |

**Eval behavior (Fennel):**

- Objects have types: `value`, `function`, `eval`, `stack`, `match` (and in JS port: `prism`, `copy`, `drawn-wall`). Not ported: `right-wall`, `directional-wall`, `spawner`.
- On **function + value** collision: push value into `func.applied`; remove value.
- On **function + eval** (when `func.applied` is full): build string `(funcName arg1 arg2 ...)`, call `fennel.eval(evalStr)`, turn eval object into result value; remove both.
- Stacks push values; match teleports value to the right of match with velocity bump.
- Other pairs: bounce (and set `lastTouchedBar`).
- Optional “switch to JS eval”: same idea but call `Function(...)` or a safe `eval()` for JS instead of Fennel.

**Mouse recorder (Fennel):**

- Events: `{ x, y, dt, isPressed, isReleased, timestamp (relative to bar), mouseHeld }`.
- Recorded per bar; at bar end, current events become a new “recording” and replay starts for all recordings.
- Replay positions computed from `currentBarTime` and event timestamps (no interpolation in Fennel).
- Live cursor + one “replay cursor” per recording; each can drag objects; on release, velocity from recent history.
- Cursor trails: segments of each recording drawn with different colors; replay cursors drawn when `mouseHeld`.

---

## 2. Target layout (LittleJS box2d example)

Keep the existing demo structure and add the ported systems alongside it:

```
LittleJS/examples/box2d/
  game.js           # existing; add init of world systems + optional “Eval World” scene
  gameObjects.js    # existing; add LogicalValueObject, LogicalFunctionObject, etc.
  scenes.js         # existing; add scene for “Eval World”
  collisionSystem.js   # NEW – collision dispatch (value/function/eval/stack/match/wall)
  mouseRecorderSystem.js  # NEW – record, replay, cursors, trails
  objectRegistry.js      # NEW – game world collections, add/remove, get renderable/interactive
  logicalObjects.js      # NEW – Box2dObject subclasses with .type and beginContact → collisionSystem
  musicTiming.js        # NEW – bar number, bar time (simple timer or external sync)
  renderEvalWorld.js     # NEW – draw logical objects, cursors, trails, recorder UI
  PORT_PLAN.md           # this file
  tests/                 # NEW – unit tests for ported modules
    collisionSystem.test.js
    mouseRecorderSystem.test.js
    objectRegistry.test.js
```

---

## 3. Collision system (eval-based)

**3.1 LittleJS contact model**

- One global `JSContactListener`; `BeginContact(contact)` gets fixtures → bodies → `body.object` (the `Box2dObject`).
- Each object can implement `beginContact(other)`; the plugin calls both `objectA.beginContact(objectB)` and `objectB.beginContact(objectA)`.

**3.2 Design choice**

- **Option A:** Central handler: replace or wrap the plugin’s listener so one function receives `(objA, objB)` and runs the same dispatch as in Fennel. (Requires changing or extending the plugin’s listener creation.)
- **Option B:** Per-object dispatch: every “logical” object (value, function, eval, stack, match, wall) is a `Box2dObject` subclass that implements `beginContact(other)` and calls a shared `collisionSystem.handleContact(this, other)`. No plugin change.

**Recommendation:** **Option B** – implement `LogicalValueObject`, `LogicalFunctionObject`, etc. in `logicalObjects.js`, each with `beginContact(other) { collisionSystem.handleContact(this, other); }`. Implement `collisionSystem.handleContact(objA, objB)` in `collisionSystem.js` with the same type-pair logic as in `collision.fnl`.

**3.3 collisionSystem.js API**

- `handleContact(objA, objB)` – main entry; skip if either `obj.ghost`; then match `[objA.type, objB.type]`:
    - `function`+`value` → apply value to function, remove value.
    - `function`+`eval` (when applied full) → eval (Fennel or JS), turn eval into result value, remove both.
    - `stack`+`value` / `stack`+`function` → push to stack, remove other.
    - `match`+`value` → queue teleport + velocity bump for value.
    - Default → bounce and set `lastTouchedBar`.
- `removeObject(w, obj, remainingObj)` – destroy body/fixture, transfer drag if any, remove from `objectRegistry`.
- Optional: `setEvalMode('fennel' | 'js')` and inside `handleFunctionEvalCollision` call either Fennel (if bundled) or `new Function('return (' + expr + ')')()` / safe eval.

**3.4 Logical object types**

- Attach `type` and game data to each Box2dObject:
  - `value`: `value`, `toStringCached`.
  - `function`: `fennelFuncName` (or `jsFuncName`), `params`, `applied[]`.
  - `eval`: placeholder that becomes result after eval.
  - `stack`: `storedValues[]`, `toStringCached`.
  - `match`: no extra fields for collision.

All of these should be subclasses (or wrappers) that set `this.body.object = this` and implement `beginContact(other) { collisionSystem.handleContact(this, other); }`.

---

## 4. Mouse recorder and replay

**4.1 Data structures**

- **Event:** `{ x, y, dt, isPressed, isReleased, timestamp, mouseHeld }` (timestamp relative to bar).
- **Recording:** array of events for one bar.
- **State:** `currentEvents`, `allRecordings`, `replayPositions`, `replayIndices`, `replayMouseHeldStates`, `replayCursors`, `isReplaying`, `lastMousePos`, `isMouseHeld`, etc.

**4.2 Cursors**

- **Mouse control system:** list of cursors; each cursor: `{ type: 'live' | 'replay', id, x, y, isHeld, dragged: { object, ghost, offset }, isCollidingWith, lastInteractionTime }`.
- Live cursor: id `'live'`, position from `LJS.mousePos`, isHeld from `LJS.mouseIsDown(0)`.
- Replay cursors: one per recording; id = recording index; position and isHeld from `replayPositions[i]`.

**4.3 Flow**

- **Record:** on mousedown/mousemove/mouseup, push event with `timestamp = currentBarTime`.
- **Bar advance:** when bar number increments, push `currentEvents` to `allRecordings`, reset `currentEvents`, recompute `replayPositions`/`replayIndices`/`replayMouseHeldStates`/`replayCursors`, set `isReplaying = true`.
- **Replay update:** each frame, for each recording, advance replay index for events with `event.timestamp <= currentBarTime`; for “released” events call `handleCursorRelease(replayCursor, w)`; update `replayPositions` from events.
- **Replay cursor interaction:** when `replayPositions[i].mouseHeld` turns true, call `handleCursorPress(replayCursor, x, y, w)`; when it turns false, call `handleCursorRelease(replayCursor, w)`. Replay cursors use the same point-vs-shape hit test and drag as live cursor (using `objectRegistry.getAllInteractiveObjects` and a shared `isCursorColliding(cursor, obj)`).

**4.4 Physics interaction**

- Dragging: set body position or use a target joint (e.g. `Box2dTargetJoint`) so replay and live cursors move bodies the same way.
- On release: set velocity from history (e.g. average of last N segments) or from current body velocity scaled.

**4.5 Rendering**

- **Trails:** for each recording, draw line segments between consecutive events; color by recording index; opacity by whether mouse was held on that segment.
- **Cursors:** draw a small shape (e.g. triangle) at each replay position when `mouseHeld`, and for live cursor; distinct color per replay.

**4.6 musicTiming.js**

- Minimal implementation: `getCurrentBarNumber()`, `getCurrentBarTime()`, `getExpectedBarStartTime(barNumber)`, `getPreciseTime()`, `syncWithMetronome()` (optional). Can be driven by a simple timer or by an external beat source.

---

## 5. Object registry

- **Game world:** `{ anchoredObjects, physicsObjects, ghostObjects, walls, gameArea, barSeconds, … }`.
- **objectRegistry.js:**
  - `ensureCommonFields(gameWorld, gameArea)`
  - `addObjectToAppropriateCollection(obj, gameWorld)` (by `ghost`, `anchored`, wall types `prism`/`copy`/`drawn-wall`, else physics)
  - `removeObjectFromCollections(obj, gameWorld)`
  - `getAllRenderableObjects(gameWorld)` – concat anchored, physics, ghost, walls
  - `getAllInteractiveObjects(gameWorld)` – anchored + physics
  - Optional: `isColliding(cursorX, cursorY, obj, getObjPosition, getPhysicsDimensions)` for hit test.

---

## 6. Integration with game.js and scenes.js

- **game.js:**
  - Import `collisionSystem`, `mouseRecorderSystem`, `objectRegistry`, `musicTiming`, and optional `renderEvalWorld`.
  - In `gameUpdate`: run `musicTiming.update()` (or similar), then if in Eval World scene: update bar time, advance replays, `mouseRecorderSystem.updateReplay(dt, w)`, `mouseRecorderSystem.updateReplayPosition(dt)`, `mouseRecorderSystem.updateReplayCursors(dt, w)`, `mouseRecorderSystem.updateAllCursors(dt, w)`; apply damping; sync body positions to objects.
  - In mouse handlers: if Eval World, record events and call `mouseRecorderSystem.handleCursorPress` / `handleCursorRelease` for live cursor; else keep existing grab/explode/spawn.
  - In `gameRenderPost` (or a dedicated Eval World render): if Eval World, call `renderEvalWorld.draw(w)` (objects, cursors, trails, recorder UI).

- **scenes.js:**
  - Add a new scene (e.g. index 11) “Eval World” that builds a minimal level: game area, a few anchored stacks/functions, match, walls; create logical objects as Box2dObject subclasses and add to `gameWorld` via objectRegistry.

---

## 7. Testing strategy

- **collisionSystem.test.js**
  - `handleContact` with mocks: value+function applies and removes value; function+eval (when full) calls eval and replaces eval with result; stack+value pushes and removes value; two values bounce.
  - Optionally test `removeObject` (e.g. that it removes from registry and clears body).
- **mouseRecorderSystem.test.js**
  - Record a few events; assert `currentEvents` length and structure.
  - Simulate bar advance; assert `allRecordings` has one recording, `replayPositions` length.
  - Given a recording and a `currentBarTime`, assert `replayPositions[i].x`, `replayPositions[i].y`, `replayPositions[i].mouseHeld`.
  - `pointToLineDistance` and `findReplayLineUnderMouse` (distance and which recording/segment).
- **objectRegistry.test.js**
  - Create a minimal `gameWorld`, add value/stack/wall objects, call `getAllRenderableObjects` / `getAllInteractiveObjects`, assert correct lists and no duplicates after add/remove.

Run tests with Node (e.g. with a small test runner or Jest) so they don’t depend on the canvas/LittleJS engine. Mock `LJS` and `box2d` where needed (e.g. for objects that only need `type`, `body`, `pos`).

---

## 8. Implementation order

1. **objectRegistry.js** + **objectRegistry.test.js** – no dependency on Box2D.
2. **musicTiming.js** – simple timer; no tests required for first pass.
3. **collisionSystem.js** – pure logic; **collisionSystem.test.js** with mock objects.
4. **logicalObjects.js** – thin Box2dObject subclasses that call `collisionSystem.handleContact`; register with objectRegistry.
5. **mouseRecorderSystem.js** – state, record, replay indices/positions, cursors; **mouseRecorderSystem.test.js**.
6. **renderEvalWorld.js** – draw objects, cursor, trails (can stub game area and font).
7. **game.js + scenes.js** – wire Eval World scene, update loop, mouse, render.

Then add optional: JS eval mode, snapshot/restore (state-system), and gesture logic if desired.

---

## 9. Eval mode: Fennel vs JS

- **Fennel:** In browser, bundle Fennel (e.g. fennel.js) and call `fennel.eval(expr)`. Same as current Lua version.
- **JS:** Build expression string like `(funcName arg1 arg2)` and run `new Function('return (' + expr + ')')()` or a restricted eval. Ensure arguments are serialized (e.g. numbers, booleans, quoted strings) so injection is avoided.

Expose a toggle (e.g. key or UI) to switch `collisionSystem.setEvalMode('fennel' | 'js')` and use it in `handleFunctionEvalCollision`.
