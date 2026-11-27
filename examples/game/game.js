/*
    Little JS Box2d Demo
    - Demonstrates how to use Box2D with LittleJS
    - Several scenes to demonstrate Box2D features
    - Every type of shape and joint
    - Contact begin and end callbacks
    - Raycasting and querying
    - Collision filtering
    - User Interaction
*/

'use strict';

// import LittleJS module
import * as LJS from '../../dist/littlejs.esm.js';
import * as GameObjects from './gameObjects.js';
import * as Scenes from './scenes.js';
import * as EvalWorld from './evalWorld.js';
import * as shapeMelody from './shapeMelody.js';
import { mouseRecorderSystem } from './mouseRecorderSystem.js';
import { musicTiming } from './musicTiming.js';
import * as whistlePitch from './whistlePitch.js';
import * as playheadGranular from './playheadGranular.js';
import * as CommandPalette from './commandPalette.js';
const {vec2, hsl} = LJS;

// use HD textures
LJS.setCanvasPixelated(false);
LJS.setTilesPixelated(false);

// fixed aspect ratio 1 : sqrt(2) (e.g. A-series paper)
const INV_SQRT2 = 1 / Math.SQRT2;
LJS.setCanvasMinAspect(INV_SQRT2);
LJS.setCanvasMaxAspect(INV_SQRT2);

///////////////////////////////////////////////////////////////////////////////
// game variables

const maxScenes = 12; // 0..10 = original scenes, 11 = Eval World
const startScene = 11; // Eval World first for full interactivity
const doubleTapSpaceWindowMs = 400;
let lastSpacePressTime = 0;

// Eval World camera zoom: 1 = default; scroll and pinch adjust this
const EVAL_WORLD_ZOOM_MIN = 0.25;
const EVAL_WORLD_ZOOM_MAX = 4;
let evalWorldCameraZoom = 1;

export function getEvalWorldCameraZoom() { return evalWorldCameraZoom; }
export function setEvalWorldCameraZoom(z) {
    evalWorldCameraZoom = LJS.clamp(z, EVAL_WORLD_ZOOM_MIN, EVAL_WORLD_ZOOM_MAX);
}
let lastPinchDistance = null;
let lastPinchMidpoint = null;  // {x, y} in client coords — for two-finger pan
let middleMousePanLast = null; // LJS.vec2 screen pos — for middle-mouse pan
let panToolDragLast = null;    // LJS.vec2 screen pos — for the 'pan' tool's left-click-drag pan
export let spriteAtlas, groundObject, mouseJoint, repeatSpawnTimer = new LJS.Timer;
const sound_click = new LJS.Sound([.2,.1,,,,.01,,,,,,,,,,,,,,,-500]);

// Looper pedal hold detection: track which pedal was pressed and when.
const PEDAL_HOLD_MS = 500;
let _pedalPressId = null;
let _pedalPressTime = 0;
let _pedalDeleteFired = false;

// When true, verifies replay cursor Box2D joint targets match replayPositions.
// This catches coordinate-space/time drift bugs where trails still look correct.
const DEBUG_REPLAY_CURSOR_JOINT_TARGET = false;

// Track which objects are currently being dragged (mouse joint / replay joints).
// Use a small ref-count so multiple cursors can drag the same object safely.
function addDragHold(object)
{
    if (!object) return;
    object._dragJointCount = (object._dragJointCount | 0) + 1;
    object.isDragged = object._dragJointCount > 0;
}
function removeDragHold(object)
{
    if (!object) return;
    object._dragJointCount = Math.max(0, (object._dragJointCount | 0) - 1);
    object.isDragged = object._dragJointCount > 0;
}
function replaceDragHold(prevObject, nextObject)
{
    if (prevObject && prevObject !== nextObject) removeDragHold(prevObject);
    if (nextObject) addDragHold(nextObject);
    return nextObject || 0;
}
let mouseDraggedObject = 0;

/** Create a target joint from groundObject to object at pos, applying EvalWorld poke/damping settings.
 *  `atBody`: attach on the object's center then pull toward `pos` (fresh module-out spawn). */
function createDragJoint(object, pos, atBody = false) {
    const anchor = (atBody && object?.pos) ? vec2(object.pos.x, object.pos.y) : pos;
    const joint = new LJS.Box2dTargetJoint(object, groundObject, anchor);
    const isEW = EvalWorld.isEvalWorldScene(Scenes.scene);
    joint.setMaxForce(joint.getMaxForce() * (isEW ? (EvalWorld.getMouseJointStrength?.() ?? 1) : 1));
    if (isEW) {
        joint.setDampingRatio(EvalWorld.getMouseJointDampingRatio?.() ?? 0.9);
        if (typeof object.setLinearDamping === 'function' && typeof object.body?.GetLinearDamping === 'function') {
            object._preDragLinearDamping = object.body.GetLinearDamping();
            object.setLinearDamping(EvalWorld.getDragLinearDamping?.() ?? 6);
        }
    }
    if (atBody) {
        try { joint.setTarget(pos); } catch (_) {}
    }
    return joint;
}

/** Restore pre-drag linear damping on the body and destroy the joint. */
function releaseDragJoint(joint, draggedObject) {
    if (draggedObject && typeof draggedObject.setLinearDamping === 'function' && draggedObject._preDragLinearDamping != null) {
        draggedObject.setLinearDamping(draggedObject._preDragLinearDamping);
        draggedObject._preDragLinearDamping = null;
    }
    try { joint.destroy(); } catch (_) {}
}

// Mouse position history for launch velocity "smearing" (average over recent path, like Fennel version).
const MOUSE_HISTORY_MAX = 10;
let mousePositionHistory = [];

// Double-click detection (used to open module editor)
const DBLCLICK_MS = 300;
let _lastClickMs  = 0;
let _lastClickObj = null;

/** Calculate average velocity from mouse history; returns vec2 or null. Matches Fennel idea; units = world per second for Box2D. */
function calculateVelocityFromHistory(history)
{
    if (!history || history.length < 2) return null;
    let totalDx = 0, totalDy = 0, count = 0;
    for (let i = 1; i < history.length; i++) {
        const prev = history[i - 1];
        const curr = history[i];
        totalDx += curr.x - prev.x;
        totalDy += curr.y - prev.y;
        count++;
    }
    if (count === 0) return null;
    const dt = LJS.timeDelta ?? 1 / 60;
    const scale = 10;
    // History is per-frame displacement; Box2D wants units per second
    const perSecond = 1 / dt;
    return vec2((totalDx / count) * scale * perSecond, (totalDy / count) * scale * perSecond);
}

///////////////////////////////////////////////////////////////////////////////
function setScene(scene)
{
    // setup
    LJS.setCameraPos(vec2(20,10));
    LJS.setGravity(vec2(0,-20));

    // destroy old scene
    LJS.engineObjectsDestroy();
    mouseJoint = 0;
    
    // create walls
    groundObject = GameObjects.spawnBox(vec2(0,-4), vec2(1e3,8), hsl(0.6,0.25,0.08), LJS.box2d.bodyTypeStatic);
    GameObjects.spawnBox(vec2(-4, 0), vec2(8,1e3), hsl(0.6,0.25,0.06), LJS.box2d.bodyTypeStatic);
    GameObjects.spawnBox(vec2(44, 0), vec2(8,1e3), hsl(0.6,0.25,0.06), LJS.box2d.bodyTypeStatic);
    GameObjects.spawnBox(vec2(0,100), vec2(1e3,8), hsl(0.6,0.25,0.06), LJS.box2d.bodyTypeStatic);

    // load the scene
    Scenes.loadScene(scene);
}

///////////////////////////////////////////////////////////////////////////////
async function gameInit()
{
    // start up LittleJS Box2D plugin
    await LJS.box2dInit();
    //LJS.box2dSetDebug(true); // enable box2d debug draw

    // Allow native HTML controls (Tweakpane <select> dropdowns, etc.) to receive clicks
    LJS.setInputPreventDefault(false);

    // Prevent the browser from claiming pinch-zoom and scroll gestures.
    // Apply to body so it covers both the WebGL canvas and LittleJS's 2D overlay canvas.
    document.body.style.touchAction = 'none';
    document.body.style.overscrollBehavior = 'none';

    // Handwrite: sample on pointermove like Calibrate (not once per animation frame).
    const hwCanvas = LJS.mainCanvas;
    if (hwCanvas && !hwCanvas.dataset.hwPointer) {
        hwCanvas.dataset.hwPointer = '1';
        const toCanvas = (e) => {
            const r = hwCanvas.getBoundingClientRect();
            return {
                x: ((e.clientX - r.left) / Math.max(r.width, 1)) * hwCanvas.width,
                y: ((e.clientY - r.top) / Math.max(r.height, 1)) * hwCanvas.height,
            };
        };
        hwCanvas.addEventListener('pointermove', (e) => {
            if (EvalWorld.getCursorTool() !== 'handwrite') return;
            if (!EvalWorld.hwIsDrawingStroke()) return;
            const p = toCanvas(e);
            EvalWorld.hwExtendStroke(p.x, p.y);
        }, { passive: true });
        hwCanvas.addEventListener('pointerup', (e) => {
            if (EvalWorld.getCursorTool() !== 'handwrite') return;
            if (!EvalWorld.hwIsDrawingStroke()) return;
            const p = toCanvas(e);
            EvalWorld.hwExtendStroke(p.x, p.y);
            EvalWorld.hwEndStroke(p.x, p.y);
        });
    }

    // Eval World: "drag-through wall" behavior (disable wall collisions for dragged objects).
    // Implemented via Box2D PreSolve collision filtering.
    const preSolveDragThroughWalls = (contact, fixtureA, fixtureB, objectA, objectB)=>
    {
        if (!EvalWorld.isEvalWorldScene(Scenes.scene))
            return;
        const wall = (objectA && objectA.isDragThroughWall) ? objectA : (objectB && objectB.isDragThroughWall) ? objectB : 0;
        if (!wall)
            return;
        const other = wall === objectA ? objectB : objectA;
        if (other && other.isDragged)
        {
            try { contact && contact.SetEnabled && contact.SetEnabled(false); } catch (_) {}
        }
    };
    if (LJS.box2d && typeof LJS.box2d.setPreSolveCallback == 'function')
        LJS.box2d.setPreSolveCallback(preSolveDragThroughWalls);
    else if (LJS.box2d)
        LJS.box2d.preSolveCallback = preSolveDragThroughWalls;

    // create a table of all sprites
    const gameTile = (i)=> LJS.tile(i, 124, 0, 2);
    spriteAtlas =
    {
        circle:         gameTile(0),
        dot:            gameTile(1),
        circleOutline:  gameTile(2),
        squareOutline:  gameTile(3),
        wheel:          gameTile(4),
        gear:           gameTile(5),
        squareOutline2: gameTile(6),
    };

    // startup the demo
    LJS.setCanvasClearColor(hsl(0.62,0.2,0.04));
    // When a removed object was being dragged: transfer joint to merged object, or release if no survivor.
    EvalWorld.setBeforeClearAllCallback(() => {
        if (mouseJoint) {
            try { mouseJoint.destroy(); } catch (_) {}
            mouseJoint = 0;
        }
        const state = mouseRecorderSystem.getState();
        if (state.replayCursors) {
            state.replayCursors.forEach((c) => {
                if (c.joint) {
                    try { c.joint.destroy(); } catch (_) {}
                    c.joint = null;
                }
            });
        }
        for (const c of EvalWorld.getOneShotCursors?.() ?? []) {
            if (c.cursorState?.joint) { try { c.cursorState.joint.destroy(); } catch (_) {} c.cursorState.joint = null; }
        }
        const w = EvalWorld.getEvalWorldContext();
        if (w?.gameWorld) EvalWorld.destroyAllSprings(w.gameWorld);
    });
    EvalWorld.setBeforeRemoveObjectCallback((obj, remainingObj) => {
        if (mouseJoint && mouseJoint.getObjectB && mouseJoint.getObjectB() === obj) {
            try { mouseJoint.destroy(); } catch (_) {}
            mouseJoint = 0;
            mouseDraggedObject = replaceDragHold(mouseDraggedObject, 0);
            if (remainingObj && remainingObj.body) {
                mouseJoint = new LJS.Box2dTargetJoint(remainingObj, groundObject, LJS.mousePos);
                mouseDraggedObject = replaceDragHold(mouseDraggedObject, remainingObj);
            }
        }
        const state = mouseRecorderSystem.getState();
        if (state.replayCursors && state.replayPositions) {
            state.replayCursors.forEach((c, i) => {
                if (!c.joint || !c.joint.getObjectB || c.joint.getObjectB() !== obj) return;
                const rp = state.replayPositions[i];
                const target = rp
                    ? vec2(rp.x, rp.y)
                    : (typeof c.joint.getTarget === 'function' ? c.joint.getTarget() : LJS.mousePos);
                try { c.joint.destroy(); } catch (_) {}
                c.joint = null;
                c.draggedObject = replaceDragHold(c.draggedObject, 0);
                if (remainingObj && remainingObj.body) {
                    c.joint = new LJS.Box2dTargetJoint(remainingObj, groundObject, target);
                    c.draggedObject = replaceDragHold(c.draggedObject, remainingObj);
                }
            });
        }
        // One-shot cursor cleanup on object removal
        for (const c of EvalWorld.getOneShotCursors?.() ?? []) {
            if (!c.cursorState?.joint || !c.cursorState.joint.getObjectB || c.cursorState.joint.getObjectB() !== obj) continue;
            const target = typeof c.cursorState.joint.getTarget === 'function' ? c.cursorState.joint.getTarget() : vec2(c.x, c.y);
            try { c.cursorState.joint.destroy(); } catch (_) {}
            c.cursorState.joint = null;
            c.cursorState.draggedObject = replaceDragHold(c.cursorState.draggedObject, 0);
            if (remainingObj && remainingObj.body) {
                c.cursorState.joint = new LJS.Box2dTargetJoint(remainingObj, groundObject, target);
                c.cursorState.draggedObject = replaceDragHold(c.cursorState.draggedObject, remainingObj);
            }
        }
    });
    setScene(startScene);

    // Command palette (SPC): register all commands for fuzzy search
    CommandPalette.registerCommand('msg', 'Message / type value at cursor', 'M', () => EvalWorld.enterTypingMode());
    CommandPalette.registerCommand('repeat', 'Repeat / play last recording', 'P', () => whistlePitch.playLastRecording());
    CommandPalette.registerCommand('clear-all-objects', 'Clear all objects', null, () => EvalWorld.clearAllEvalWorldObjects());
    CommandPalette.registerCommand('save-snapshot', 'Save snapshot (download JSON)', null, () => {
        const s = EvalWorld.saveSnapshot();
        if (s) {
            const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `eval-world-${Date.now()}.json`;
            a.click();
            URL.revokeObjectURL(a.href);
        }
    });
    CommandPalette.registerCommand('quick-save-snapshot', 'Quick save snapshot (browser storage)', null, () => {
        EvalWorld.quickSaveToStorage().catch((e) => {
            console.warn('Quick save failed:', e?.message ?? e);
            EvalWorld.reportEvalWorldError(e);
        });
    });
    CommandPalette.registerCommand('quick-load-snapshot', 'Quick load snapshot (from browser storage)', null, () => {
        EvalWorld.quickLoadFromStorage().catch(() => {});
    });
    CommandPalette.registerCommand('save-new', 'Save as new level (snapshot to level manager)', null, (arg) => {
        EvalWorld.saveAsNewLevel(arg);
    });
    CommandPalette.registerCommand('export-world', 'Export whole world (all Places) as JSON', null, () => {
        EvalWorld.downloadWorldToFile();
    });
    CommandPalette.registerCommand('import-world', 'Import world JSON or Place snapshot', null, () => {
        EvalWorld.importWorldOrSnapshotFromFile().catch((e) => {
            EvalWorld.reportEvalWorldError(e);
        });
    });
    CommandPalette.registerCommand('sqlite-push', 'Push world to local SQLite (rolling auto)', null, () => {
        EvalWorld.syncWorldToBackup({ milestone: false }).catch((e) => EvalWorld.reportEvalWorldError(e));
    });
    CommandPalette.registerCommand('sqlite-milestone', 'Push world to SQLite as a kept milestone', null, () => {
        EvalWorld.syncWorldToBackup({ milestone: true }).catch((e) => EvalWorld.reportEvalWorldError(e));
    });
    CommandPalette.registerCommand('sqlite-restore', 'Restore whole world from SQLite auto', null, () => {
        EvalWorld.restoreWorldFromBackup({ milestone: false }).catch((e) => EvalWorld.reportEvalWorldError(e));
    });
    CommandPalette.registerCommand('sqlite-restore-milestone', 'Restore whole world from SQLite milestones', null, () => {
        EvalWorld.restoreWorldFromBackup({ milestone: true }).catch((e) => EvalWorld.reportEvalWorldError(e));
    });
    CommandPalette.registerCommand('world', 'World — browse all places', null, () => EvalWorld.toggleWorldView());
    CommandPalette.registerCommand('map', 'Open Map', null, () => EvalWorld.openMap());
    CommandPalette.registerCommand('reset', 'Reset scene', 'R', () => setScene(Scenes.scene));
    CommandPalette.registerCommand('seek', 'Restart bar + playhead (same as S)', 'S', () => {
        EvalWorld.restartPlayheadAtBarStart();
    });
    CommandPalette.registerCommand('checkpoint', 'Set bar checkpoint (same as C)', 'C', () => {
        EvalWorld.setEvalWorldCheckpoint();
    });
    CommandPalette.registerCommand('clear-checkpoint', 'Clear bar checkpoint', null, () => {
        EvalWorld.clearEvalWorldCheckpoint();
    });
    CommandPalette.registerCommand('pass', 'Pass: checkpoint + 4s bar from now (P or 🏈)', null, () => {
        EvalWorld.passEvalWorldBar();
    });
    CommandPalette.registerCommand('explosion', 'Explosion at cursor', 'X', () => GameObjects.explosion(LJS.mousePos));
    CommandPalette.registerCommand('spawn-random', 'Spawn random object at cursor', 'Z', () => GameObjects.spawnRandomObject(LJS.mousePos));
    CommandPalette.registerCommand('spawn', 'Spawn at cursor (spawn <true|eval|prism|gate|…>)', null, (arg) => {
        const pos = LJS.mousePos;
        const w = EvalWorld.getEvalWorldContext();
        if (w?.gameWorld && EvalWorld.isEvalWorldScene(Scenes.scene)) {
            EvalWorld.spawnFromPaletteArgAt(pos, arg, w.gameWorld);
        } else {
            GameObjects.spawnRandomObject(pos);
        }
    });
    CommandPalette.registerCommand('nand-demo', 'Enter Project 01 NAND-gate demo Place', null, () => {
        EvalWorld.enterNand2TetrisDemo();
    });
    CommandPalette.registerCommand('nand-slides', 'Open NAND to Tetris Places slideshow (↓ live clip per chip)', null, async () => {
        const { openNand2TetrisSlideshow } = await import('./presentationPC.js');
        await openNand2TetrisSlideshow();
    });
    CommandPalette.registerCommand('nand-scan', 'Scan Project 01 Places (tracking clips, ←/→ Place)', null, async () => {
        const { openNandPlaceScanSlideshow } = await import('./nandPlaceScan.js');
        await openNandPlaceScanSlideshow();
    });
    CommandPalette.registerCommand('nand-clip', 'Drop the last camera clip at the cursor', null, () => {
        EvalWorld.spawnLastClipAtCursor();
    });
    CommandPalette.registerCommand('add-image', 'Add image (upload at cursor)', null, (arg, isRepeat) => {
        if (isRepeat && EvalWorld.hasLastImage()) EvalWorld.spawnLastImageAtCursor(Scenes.scene);
        else EvalWorld.requestImageSpawnAtCursor(Scenes.scene);
    });
    CommandPalette.registerCommand('scene-next', 'Next scene', '↑', () => setScene(LJS.mod(Scenes.scene + 1, maxScenes)));
    CommandPalette.registerCommand('scene-prev', 'Previous scene', '↓', () => setScene(LJS.mod(Scenes.scene - 1 + maxScenes, maxScenes)));
    // Symbol system commands
    CommandPalette.registerCommand('symbol-start', 'Symbol: Start capture (then draw objects)', null, () => {
        EvalWorld.startCaptureMode();
    });
    CommandPalette.registerCommand('symbol-save', 'Symbol: Save capture as symbol [name]', null, (arg) => {
        const def = EvalWorld.finishCaptureMode(arg || '');
        if (def) {
            EvalWorld.setCursorTool('symbol-spawn');
        }
    });
    CommandPalette.registerCommand('symbol-cancel', 'Symbol: Cancel capture', null, () => {
        EvalWorld.cancelCaptureMode();
    });
    CommandPalette.registerCommand('symbols', 'Symbol: Open/close symbols panel', null, () => {
        EvalWorld.toggleSymbolsPanel();
    });
    CommandPalette.registerCommand('arrangement', 'Arrangement: Show/hide timeline', null, () => {
        EvalWorld.toggleArrangementPanel();
    });

    // Two-finger pan + pinch-zoom on touch devices (Eval World)
    function handleTwoFingerGesture(e) {
        if (!EvalWorld.isEvalWorldScene(Scenes.scene)) return;
        if (e.touches.length < 2) {
            lastPinchDistance = null;
            lastPinchMidpoint = null;
            return;
        }
        e.preventDefault();
        const a = e.touches[0], b = e.touches[1];
        const midX = (a.clientX + b.clientX) / 2;
        const midY = (a.clientY + b.clientY) / 2;
        const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
        if (dist <= 0) return;

        if (lastPinchDistance !== null && lastPinchMidpoint !== null) {
            if (EvalWorld.isSpectrogramOpen()) {
                EvalWorld.spectrogramHandlePinch(dist, lastPinchDistance, midX);
            } else if (!EvalWorld.isPointerOverEvalWorldUI(midX, midY)) {
                const currentScale = LJS.cameraScale;

                // Pan: translate camera by midpoint delta (screen → world)
                const dmx = midX - lastPinchMidpoint.x;
                const dmy = midY - lastPinchMidpoint.y;
                LJS.setCameraPos(LJS.cameraPos.add(LJS.vec2(-dmx / currentScale, dmy / currentScale)));

                // Zoom centered on pinch midpoint
                const ratio = 1 + (dist / lastPinchDistance - 1) * 0.6;
                const oldZoom = evalWorldCameraZoom;
                evalWorldCameraZoom = LJS.clamp(evalWorldCameraZoom * ratio, EVAL_WORLD_ZOOM_MIN, EVAL_WORLD_ZOOM_MAX);
                const baseCameraScale = LJS.mainCanvasSize.y * 48 / 1080;
                const oldScale = baseCameraScale * oldZoom;
                const newScale = baseCameraScale * evalWorldCameraZoom;
                const sx = midX - LJS.mainCanvasSize.x / 2 + 0.5;
                const sy = midY - LJS.mainCanvasSize.y / 2 + 0.5;
                const d = 1 / oldScale - 1 / newScale;
                LJS.setCameraPos(LJS.cameraPos.add(LJS.vec2(sx * d, -sy * d)));
            }
        }
        lastPinchDistance = dist;
        lastPinchMidpoint = { x: midX, y: midY };
    }
    document.addEventListener('touchstart', handleTwoFingerGesture, { passive: false });
    document.addEventListener('touchmove', handleTwoFingerGesture, { passive: false });
    document.addEventListener('touchend', handleTwoFingerGesture, { passive: false });
}

///////////////////////////////////////////////////////////////////////////////
function gameUpdate()
{
    let keySWasPressed = false;
    // Eval World: apply game speed to physics; other scenes run at 1x
    LJS.setTimeScale(EvalWorld.isEvalWorldScene(Scenes.scene) ? EvalWorld.getGameSpeed() : 1);

    // scale canvas to fit based on 1080p; Eval World applies user zoom (scroll/pinch)
    const baseCameraScale = LJS.mainCanvasSize.y * 48 / 1080;
    if (EvalWorld.isEvalWorldScene(Scenes.scene))
    {
        const scale = baseCameraScale * evalWorldCameraZoom;
        // scroll up/down (e.g. laptop touchpad) to zoom in/out when pointer is over game area
        if (LJS.mouseWheel && !EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
            const oldScale = scale;
            evalWorldCameraZoom *= (1 - LJS.mouseWheel * 0.12);
            evalWorldCameraZoom = LJS.clamp(evalWorldCameraZoom, EVAL_WORLD_ZOOM_MIN, EVAL_WORLD_ZOOM_MAX);
            const newScale = baseCameraScale * evalWorldCameraZoom;
            // Shift cameraPos so the world point under the cursor stays fixed
            const mp = LJS.mousePosScreen;
            const sx = mp.x - LJS.mainCanvasSize.x / 2 + 0.5;
            const sy = mp.y - LJS.mainCanvasSize.y / 2 + 0.5;
            const d = 1 / oldScale - 1 / newScale;
            LJS.setCameraPos(LJS.cameraPos.add(LJS.vec2(sx * d, -sy * d)));
        }
        // Middle-mouse-button drag to pan
        if (LJS.mouseIsDown(1)) {
            const mp = LJS.mousePosScreen;
            if (middleMousePanLast) {
                const dx = mp.x - middleMousePanLast.x;
                const dy = mp.y - middleMousePanLast.y;
                LJS.setCameraPos(LJS.cameraPos.add(LJS.vec2(-dx / scale, dy / scale)));
            }
            middleMousePanLast = mp.copy();
        } else {
            middleMousePanLast = null;
        }
        // 'pan' tool: left-click-drag to pan (same math as the middle-mouse pan above), so
        // panning is discoverable/usable without a middle mouse button (trackpads, touch-less
        // single-button setups). Doesn't engage while the press is over a toolbar/panel, same
        // guard the scroll-zoom above uses.
        const panToolActive = EvalWorld.getCursorTool() === 'pan';
        if (panToolActive && LJS.mouseIsDown(0) && !EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
            const mp = LJS.mousePosScreen;
            if (panToolDragLast) {
                const dx = mp.x - panToolDragLast.x;
                const dy = mp.y - panToolDragLast.y;
                LJS.setCameraPos(LJS.cameraPos.add(LJS.vec2(-dx / scale, dy / scale)));
            }
            panToolDragLast = mp.copy();
        } else {
            panToolDragLast = null;
        }
        LJS.mainCanvas.style.cursor = panToolActive ? (LJS.mouseIsDown(0) ? 'grabbing' : 'grab') : '';
        LJS.setCameraScale(scale);
    }
    else
    {
        LJS.setCameraScale(baseCameraScale);
    }

    // Eval World scene (11): timing, recorder, replay positions
    if (EvalWorld.isEvalWorldScene(Scenes.scene))
    {
        const _fmActive = EvalWorld.getCursorTool() === 'fm-note';
        // S must run before updateEvalWorld so bar time / spawn replay / ghosts reset before this frame's timing step
        if (!_fmActive && !EvalWorld.isTypingMode() && !CommandPalette.isOpen() && LJS.keyWasPressed('KeyS')) {
            keySWasPressed = true;
            EvalWorld.restartPlayheadAtBarStart();
        }
        if (!_fmActive && !EvalWorld.isTypingMode() && !CommandPalette.isOpen() && LJS.keyWasPressed('KeyC')) {
            EvalWorld.setEvalWorldCheckpoint();
        }
        if (!_fmActive && !EvalWorld.isTypingMode() && !CommandPalette.isOpen() && LJS.keyWasPressed('KeyP')) {
            const shift = LJS.keyIsDown('ShiftLeft') || LJS.keyIsDown('ShiftRight');
            if (shift) whistlePitch.playLastRecording();
            else EvalWorld.passEvalWorldBar();
        }
        if (!_fmActive && !EvalWorld.isTypingMode() && !CommandPalette.isOpen() && LJS.keyWasPressed('KeyF')) {
            EvalWorld.togglePause();
        }
        EvalWorld.updateEvalWorld();
        whistlePitch.updatePitchInput();
        const mp = LJS.mousePos;
        const w = EvalWorld.getEvalWorldContext();
        if (w?.gameWorld)
        {
            EvalWorld.tickBrushSizeScreenDrag(LJS.mousePosScreen.x, LJS.mouseIsDown(0), LJS.mouseWasReleased(0));
            const state = mouseRecorderSystem.getState();
            // Only record mouse when recording is enabled and Poke tool is selected (and pointer is not on UI)
            if (EvalWorld.isRecordingEnabled() && EvalWorld.isPokeLikeGrabTool()) {
                const recT = musicTiming.getTotalTime() - EvalWorld.getLooperRecordingStartTotalTime();
                if (LJS.mouseWasPressed(0) && !EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y))
                {
                    state.isMouseHeld = true;
                    mouseRecorderSystem.recordMouseEvent(mp.x, mp.y, 0, true, false, recT, EvalWorld.getCursorTool());
                }
                if (LJS.mouseWasReleased(0))
                {
                    // Only record release if we started a stroke on the game (not on UI)
                    if (state.isMouseHeld) {
                        mouseRecorderSystem.recordMouseEvent(mp.x, mp.y, 0, false, true, recT);
                    }
                    state.isMouseHeld = false;
                }
                if (!EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                    mouseRecorderSystem.recordMouseEvent(mp.x, mp.y, 0, false, false, recT);
                }
            }
            // Shape-Your-Music melody: capture poke strokes (no recording required).
            if (shapeMelody.isEnabled() && EvalWorld.isPokeLikeGrabTool()) {
                const pointerOverUI = EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                if (LJS.mouseWasPressed(0) && !pointerOverUI) {
                    shapeMelody.strokeBegin(mp.x, mp.y);
                } else if (LJS.mouseWasReleased(0) && shapeMelody.isCapturing()) {
                    // Always end an active capture, even if release occurs over UI.
                    shapeMelody.strokeEnd(mp.x, mp.y);
                } else if (LJS.mouseIsDown(0) && shapeMelody.isCapturing() && !pointerOverUI) {
                    shapeMelody.strokeMove(mp.x, mp.y);
                }
            }
            // NOT puzzle panel: handle Run tests button click (non-interactive test run)
            if (LJS.mouseWasPressed(0) && EvalWorld.getCurrentLevelTag && EvalWorld.getCurrentLevelTag() === 'NOT') {
                const sx = LJS.mousePosScreen.x;
                const sy = LJS.mousePosScreen.y;
                if (EvalWorld.isNotPanelRunButton && EvalWorld.isNotPanelRunButton(sx, sy)) {
                    if (EvalWorld.runNotPuzzleTests) {
                        EvalWorld.runNotPuzzleTests();
                    }
                }
            }
            // Draw-wall tool: on release, create wall segment from drag start to current pos
            if (LJS.mouseWasReleased(0) && EvalWorld.getCursorTool() === 'draw-wall' && EvalWorld.getDrawWallStart()) {
                EvalWorld.createWallSegment(EvalWorld.getDrawWallStart(), LJS.mousePos, w.gameWorld);
                EvalWorld.setDrawWallStart(null);
            }
            // Draw-tunnel tool: on release, create two parallel wall segments
            if (LJS.mouseWasReleased(0) && EvalWorld.getCursorTool() === 'draw-tunnel' && EvalWorld.getDrawWallStart()) {
                EvalWorld.createTunnelSegment(EvalWorld.getDrawWallStart(), LJS.mousePos, w.gameWorld);
                EvalWorld.setDrawWallStart(null);
            }
            // Draw-lava tool: on release, create lava segment
            if (LJS.mouseWasReleased(0) && EvalWorld.getCursorTool() === 'draw-lava' && EvalWorld.getDrawLavaStart()) {
                EvalWorld.createLavaSegment(EvalWorld.getDrawLavaStart(), LJS.mousePos, w.gameWorld);
                EvalWorld.setDrawLavaStart(null);
            }
            // Draw-spring tool: on release, create spring OR commit tension drag
            if (LJS.mouseWasReleased(0) && EvalWorld.getCursorTool() === 'draw-spring') {
                if (EvalWorld.getSpringTensionDrag()) {
                    EvalWorld.endSpringTensionDrag();
                } else if (EvalWorld.getDrawSpringStart()) {
                    const startObj = EvalWorld.getDrawSpringStartObject();
                    const endObj = LJS.box2d.pointCast(LJS.mousePos);
                    if (startObj !== endObj) {
                        EvalWorld.createSpringConstraint(w.gameWorld, startObj, endObj, EvalWorld.getDrawSpringStart(), LJS.mousePos);
                    }
                    EvalWorld.setDrawSpringStart(null);
                    EvalWorld.setDrawSpringStartObject(null);
                }
            }
            // Update spring tension drag each frame while held
            if (LJS.mouseIsDown(0) && EvalWorld.getCursorTool() === 'draw-spring' && EvalWorld.getSpringTensionDrag()) {
                EvalWorld.updateSpringTensionDrag(LJS.mousePos.y);
            }
            // Draw-water-wheel: center on press, radius on release
            if (LJS.mouseWasReleased(0) && EvalWorld.getCursorTool() === 'draw-water-wheel' && EvalWorld.getWaterWheelDragStart()) {
                EvalWorld.createWaterWheel(EvalWorld.getWaterWheelDragStart(), LJS.mousePos, w.gameWorld);
                EvalWorld.setWaterWheelDragStart(null);
            }
            // Symbol-spawn: drag to define rect, release spawns symbol; or drag slice handles
            if (EvalWorld.getCursorTool() === 'symbol-spawn') {
                if (LJS.mouseIsDown(0) && EvalWorld.getSliceEditDrag()) {
                    EvalWorld.updateSliceEditDrag(LJS.mousePos);
                }
                if (LJS.mouseWasReleased(0)) {
                    if (EvalWorld.getSliceEditDrag()) {
                        EvalWorld.endSliceEditDrag();
                    } else if (EvalWorld.getSymbolSpawnDragStart()) {
                        EvalWorld.spawnActiveSymbolAt(EvalWorld.getSymbolSpawnDragStart(), LJS.mousePos, w.gameWorld);
                        EvalWorld.setSymbolSpawnDragStart(null);
                    }
                }
            }
            // FM-note tool: hold to sustain note, release to stop
            if (EvalWorld.getCursorTool() === 'fm-note' && LJS.mouseWasReleased(0)) {
                EvalWorld.endFmNote();
            }
            // Draw-slide tool: sample path while held; on release, spawn a chain of short wall segments
            if (EvalWorld.getCursorTool() === 'draw-slide') {
                const slideUi = EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                if (LJS.mouseWasReleased(0) && EvalWorld.isSlideWallStrokeActive()) {
                    EvalWorld.finishSlideWallStroke(w.gameWorld, LJS.mousePos);
                } else if (LJS.mouseIsDown(0) && EvalWorld.isSlideWallStrokeActive() && !slideUi) {
                    EvalWorld.extendSlideWallStroke(LJS.mousePos);
                }
            }
            // Handwrite tool: extend stroke each frame, end on release, trigger recognition after 1s idle
            if (EvalWorld.getCursorTool() === 'handwrite') {
                if (LJS.mouseWasReleased(0)) {
                    EvalWorld.hwEndStroke(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                } else if (LJS.mouseIsDown(0) && EvalWorld.hwIsDrawingStroke()) {
                    EvalWorld.hwExtendStroke(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                }
                if (EvalWorld.hwHasStrokes() && !LJS.mouseIsDown(0)) {
                    if (performance.now() - EvalWorld.hwGetLastEndMs() >= 1000) {
                        EvalWorld.hwRecognizeAndSpawn(LJS.mousePos, w.gameWorld);
                    }
                }
            }
            if (EvalWorld.getCursorTool() === 'brush') {
                const brushUi = EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                if (LJS.mouseWasReleased(0) && EvalWorld.isBrushStrokeActive()) {
                    EvalWorld.finishBrushStroke(LJS.mousePos);
                } else if (LJS.mouseIsDown(0) && EvalWorld.isBrushStrokeActive() && !brushUi && !EvalWorld.isBrushSizeScreenDragActive()) {
                    EvalWorld.extendBrushStroke(LJS.mousePos);
                }
            }
            if (EvalWorld.getCursorTool() === 'paint-erase') {
                const erUi = EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                if (LJS.mouseWasReleased(0) && EvalWorld.isPaintEraseStrokeActive()) {
                    EvalWorld.finishPaintEraseStroke(LJS.mousePos);
                } else if (LJS.mouseIsDown(0) && EvalWorld.isPaintEraseStrokeActive() && !erUi && !EvalWorld.isBrushSizeScreenDragActive()) {
                    EvalWorld.extendPaintEraseStroke(LJS.mousePos);
                }
            }

            // SPC = open command palette; double-tap SPC = repeat last command from palette
            // Only open palette / double-tap repeat when palette is closed (so Space can be typed in the input)
            if (LJS.keyWasPressed('Space') && !EvalWorld.isTypingMode() && !CommandPalette.isOpen()) {
                if (CommandPalette.consumeSpaceOpenIfRerun()) {
                    lastSpacePressTime = 0; // palette already closed via SPC rerun; don't re-open
                } else {
                    const now = performance.now();
                    if (lastSpacePressTime > 0 && (now - lastSpacePressTime) < doubleTapSpaceWindowMs && CommandPalette.runLastCommandAndCloseWithFlash()) {
                        lastSpacePressTime = 0;
                    } else {
                        CommandPalette.openPalette();
                        lastSpacePressTime = now;
                    }
                }
            }
            if (!CommandPalette.isOpen() && !_fmActive) {
                // G = toggle gravity (only when not typing)
                if (LJS.keyWasPressed('KeyG') && !EvalWorld.isTypingMode()) {
                    EvalWorld.toggleGravity();
                }
                // M = enter typing mode; in typing mode buffer letters/digits, Tab = spawn value at cursor and exit
                if (LJS.keyWasPressed('KeyM') && !EvalWorld.isTypingMode()) {
                    EvalWorld.enterTypingMode();
                }
                if (EvalWorld.isTypingMode()) {
                // When using native typing input, Tab/Enter/Escape are handled there; only handle keys if not using input
                if (!EvalWorld.isUsingNativeTypingInput()) {
                    if (LJS.keyWasPressed('Tab') || LJS.keyWasPressed('Enter')) {
                        EvalWorld.flushTypingBufferAt(LJS.mousePos, w.gameWorld);
                    } else if (LJS.keyWasPressed('Backspace')) {
                        EvalWorld.removeLastFromTypingBuffer();
                    } else {
                        if (LJS.keyWasPressed('Space')) {
                            EvalWorld.appendToTypingBuffer(' ');
                        }
                        const shift = LJS.keyIsDown('ShiftLeft') || LJS.keyIsDown('ShiftRight');
                        for (let i = 0; i < 26; i++) {
                            const code = 'Key' + String.fromCharCode(65 + i);
                            if (LJS.keyWasPressed(code)) {
                                if (code === 'KeyM' && EvalWorld.consumedEnterKeyM()) break;
                                const char = String.fromCharCode(shift ? 65 + i : 97 + i);
                                EvalWorld.appendToTypingBuffer(char);
                                break;
                            }
                        }
                        for (let d = 0; d <= 9; d++) {
                            if (LJS.keyWasPressed('Digit' + d)) {
                                EvalWorld.appendToTypingBuffer(String(d));
                                break;
                            }
                        }
                    }
                }
            }
            // Whistle pitch: L/U calibrate (high was H; H is reserved for hold-to-show help in Eval World UI)
            if (!EvalWorld.isTypingMode()) {
                const onMicError = (err) => { console.warn('[whistlePitch] init/open failed:', err?.message ?? err); };
                if (LJS.keyWasPressed('KeyL')) {
                    whistlePitch.initPitchInput().then(() => whistlePitch.startListening()).catch(onMicError);
                }
                if (LJS.keyWasReleased('KeyL')) {
                    whistlePitch.setCalibrationLow();
                    whistlePitch.stopListeningAndGetValue();
                }
                if (LJS.keyWasPressed('KeyU')) {
                    whistlePitch.initPitchInput().then(() => whistlePitch.startListening()).catch(onMicError);
                }
                if (LJS.keyWasReleased('KeyU')) {
                    whistlePitch.setCalibrationHigh();
                    whistlePitch.stopListeningAndGetValue();
                }
                if (LJS.keyWasPressed('KeyN')) {
                    whistlePitch.initPitchInput().then(() => whistlePitch.startListening()).catch(onMicError);
                }
                if (LJS.keyWasReleased('KeyN')) {
                    const value = whistlePitch.stopListeningAndGetValue();
                    if (value !== null) {
                        const spawnValue = EvalWorld.getWhistleSpawnValue(value);
                        EvalWorld.spawnValueBoxAtCursor(LJS.mousePos, spawnValue, w.gameWorld);
                    }
                }
                // P = Pass (handled before updateEvalWorld); Shift+P = play last mic clip
                // 1–9: trigger that pedal as a one-shot (composition) if it has a recording; else spawn note at cursor
                for (let d = 0; d <= 9; d++) {
                    if (LJS.keyWasPressed('Digit' + d)) {
                        // Try pedal one-shot first (1-based: digit 1 → pedal at visual slot 0)
                        let handledByPedal = false;
                        if (d >= 1 && d <= 9) {
                            const pedals = EvalWorld.getLooperPedals();
                            const occupied = pedals.filter(p => p.state !== 'empty');
                            const pedal = occupied[d - 1];
                            if (pedal) {
                                EvalWorld.triggerPedalOneShot(pedal.id);
                                handledByPedal = true;
                            }
                        }
                        if (!handledByPedal) {
                            const spawnValue = EvalWorld.getWhistleSpawnValue(d);
                            EvalWorld.spawnValueBoxAtCursor(LJS.mousePos, spawnValue, w.gameWorld);
                            if (d >= 1 && d <= 9 && typeof spawnValue === 'string') {
                                playheadGranular.triggerNoteAttack(spawnValue);
                            }
                        }
                        break;
                    }
                }
                for (let d = 1; d <= 9; d++) {
                    if (LJS.keyWasReleased('Digit' + d)) {
                        // Only release the piano note if we didn't handle it as a pedal one-shot
                        const pedals = EvalWorld.getLooperPedals();
                        const occupied = pedals.filter(p => p.state !== 'empty');
                        if (!occupied[d - 1]) {
                            const noteName = EvalWorld.getWhistleSpawnValue(d);
                            if (typeof noteName === 'string') playheadGranular.triggerNoteRelease(noteName);
                        }
                        break;
                    }
                }
            }
            }
            // FM-note keyboard piano (only when fm-note tool active and not typing/palette)
            if (EvalWorld.getCursorTool() === 'fm-note' && !EvalWorld.isTypingMode() && !CommandPalette.isOpen()) {
                for (const keyCode of Object.keys(EvalWorld.getFmKeyMap())) {
                    if (LJS.keyWasPressed(keyCode)) EvalWorld.beginFmNoteKey(keyCode);
                    if (LJS.keyWasReleased(keyCode)) EvalWorld.endFmNoteKey(keyCode);
                }
                // Octave shift: -/= always; Z/X only when not note keys in current layout
                const _fmMap = EvalWorld.getFmKeyMap();
                if (LJS.keyWasPressed('Minus')) EvalWorld.setFmOctave(EvalWorld.getFmOctave() - 1);
                if (LJS.keyWasPressed('Equal')) EvalWorld.setFmOctave(EvalWorld.getFmOctave() + 1);
                if (!_fmMap['KeyZ'] && LJS.keyWasPressed('KeyZ')) EvalWorld.setFmOctave(EvalWorld.getFmOctave() - 1);
                if (!_fmMap['KeyX'] && LJS.keyWasPressed('KeyX')) EvalWorld.setFmOctave(EvalWorld.getFmOctave() + 1);
            }
        }
    }

    // mouse controls (grab with left mouse - works in all scenes including Eval World)
    if (mouseJoint)
    {
        // update mouse joint
        mouseJoint.setTarget(LJS.mousePos);
        // Accumulate mouse position history for launch velocity smearing (like Fennel version)
        mousePositionHistory.push(vec2(LJS.mousePos.x, LJS.mousePos.y));
        if (mousePositionHistory.length > MOUSE_HISTORY_MAX)
            mousePositionHistory.shift();
        if (LJS.mouseWasReleased(0))
        {
            // Optionally apply smeared launch velocity from recent mouse path before releasing
            const useLaunch = EvalWorld.isEvalWorldScene(Scenes.scene) && EvalWorld.getUseLaunchVelocityFromHistory();
            const obj = mouseDraggedObject;
            if (useLaunch && obj && typeof obj.setLinearVelocity === 'function') {
                const vel = calculateVelocityFromHistory(mousePositionHistory);
                if (vel) {
                    const mult = EvalWorld.getLaunchVelocityMultiplier();
                    obj.setLinearVelocity(vec2(vel.x * mult, vel.y * mult));
                }
            }
            mousePositionHistory = [];
            // If dropping a value in Eval World, queue one copy spawn if it is over a copy block (we ignore copy while dragging)
            if (EvalWorld.isEvalWorldScene(Scenes.scene) && obj?.type === 'value') {
                EvalWorld.queueCopySpawnIfReleasedOverCopy(obj);
            }
            // release object
            sound_click.play(LJS.mousePos, 1, .5);
            releaseDragJoint(mouseJoint, obj);
            mouseJoint = 0;
            mouseDraggedObject = replaceDragHold(mouseDraggedObject, 0);
        }
    }
    else if (LJS.mouseWasPressed(0))
    {
        let doGrab = true;
        if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
            // Appearance editor consumes all left-click input while active
            if (EvalWorld.isAppearanceEditActive()) doGrab = false;
            const w = EvalWorld.getEvalWorldContext();
            // Check looper pedal hit first (pedals can overlap the UI area)
            const hitPedalId = EvalWorld.looperPedalAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
            if (hitPedalId != null) {
                _pedalPressId = hitPedalId;
                _pedalPressTime = performance.now();
                _pedalDeleteFired = false;
                doGrab = false;
                // Tap fires on mousedown for tighter timing; mouseup only handles hold-to-delete cleanup
                EvalWorld.tapLooperPedal(hitPedalId);
            } else if (EvalWorld.isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
                // Spectrogram editor takes full priority when open
                if (EvalWorld.trySpectrogramEditorDown(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                    // consumed
                } else if (EvalWorld.tryFmPresetBarPress(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                    // FM preset bar consumed — don't fall through to buttons behind it
                } else {
                // Still run button handlers so Undo and tool buttons activate
                EvalWorld.tryUndoAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryToggleRecordAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryRecordingsMenuAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.trySymbolsPanelAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryArrangementPanelDown(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryEvalPaintBarPress(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryPaintLayersMenuAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryTrailColorPaletteAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryActivateToolAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryOpenIntroGuideAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryOpenCalibrateAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryWorldEmbedButtonAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                EvalWorld.tryWorldMapButtonAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                } // end spectrogram/fm-preset else
            } else if (EvalWorld.tryEvalPaintBarPress(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
            } else if (EvalWorld.tryPaintLayersMenuAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
            } else if (EvalWorld.tryTrailColorPaletteAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
            } else if (EvalWorld.tryActivateToolAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
            } else if (EvalWorld.tryOpenCalibrateAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'erase') {
                EvalWorld.eraseAtCursor(LJS.mousePos.x, LJS.mousePos.y);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'pin') {
                EvalWorld.togglePinAtCursor(LJS.mousePos.x, LJS.mousePos.y);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'home') {
                EvalWorld.setHomeAtCursor(LJS.mousePos.x, LJS.mousePos.y);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'no-poke') {
                EvalWorld.toggleNoPokeAtCursor(LJS.mousePos.x, LJS.mousePos.y);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'in-port' && w?.gameWorld) {
                const portObj = EvalWorld.spawnInPortAtCursor(LJS.mousePos, w.gameWorld);
                if (portObj) EvalWorld.openPortRenameInput(portObj);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'out-port' && w?.gameWorld) {
                const portObj = EvalWorld.spawnOutPortAtCursor(LJS.mousePos, w.gameWorld);
                if (portObj) EvalWorld.openPortRenameInput(portObj);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'table-factory' && w?.gameWorld) {
                EvalWorld.spawnTableFactoryAtCursor(LJS.mousePos, w.gameWorld);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'pyret-code' && w?.gameWorld) {
                EvalWorld.spawnPyretCodeAtCursor(LJS.mousePos, w.gameWorld);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'draw-wall' || EvalWorld.getCursorTool() === 'draw-tunnel') {
                EvalWorld.setDrawWallStart(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'draw-lava') {
                EvalWorld.setDrawLavaStart(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'draw-spring') {
                const existingSpring = EvalWorld.findSpringAtCursor(LJS.mousePos.x, LJS.mousePos.y);
                if (existingSpring) {
                    EvalWorld.startSpringTensionDrag(existingSpring.entry, LJS.mousePos.y, existingSpring.gameWorld);
                } else {
                    EvalWorld.setDrawSpringStart(LJS.mousePos);
                    EvalWorld.setDrawSpringStartObject(LJS.box2d.pointCast(LJS.mousePos));
                }
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'draw-slide') {
                EvalWorld.beginSlideWallStroke(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'brush' && !EvalWorld.isBrushSizeScreenDragActive()) {
                EvalWorld.beginBrushStroke(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'paint-erase' && !EvalWorld.isBrushSizeScreenDragActive()) {
                EvalWorld.beginPaintEraseStroke(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'draw-water-wheel') {
                EvalWorld.setWaterWheelDragStart(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'symbol-spawn') {
                if (!EvalWorld.tryBeginSliceEditDrag(LJS.mousePos)) {
                    EvalWorld.setSymbolSpawnDragStart(LJS.mousePos);
                }
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'fm-note') {
                EvalWorld.beginFmNote(LJS.mousePos);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'handwrite') {
                EvalWorld.hwBeginStroke(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
                doGrab = false;
            } else if (EvalWorld.getCursorTool() === 'adjust') {
                if (w?.gameWorld && EvalWorld.handleAdjustToolPress(LJS.mousePosScreen.x, LJS.mousePosScreen.y, LJS.mousePos, w.gameWorld)) {
                    doGrab = false;
                }
            } else if (EvalWorld.getCursorTool() === 'move') {
                if (w?.gameWorld && EvalWorld.handleMoveToolPress(LJS.mousePosScreen.x, LJS.mousePosScreen.y, LJS.mousePos, w.gameWorld)) {
                    doGrab = false;
                }
            } else if (EvalWorld.getCursorTool() === 'pan') {
                // Actual pan-dragging happens per-frame above (mirrors the middle-mouse pan) —
                // this just stops the default poke/grab fallback from also firing on the click.
                doGrab = false;
            }
        }
        if (doGrab) {
            // grab object, or spawn small empty value in Eval World when clicking empty space
            sound_click.play(LJS.mousePos);
            let object = LJS.box2d.pointCast(LJS.mousePos);
            let grabbedSpawnFresh = false;
            if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
                const w = EvalWorld.getEvalWorldContext();
                const copyGrab = EvalWorld.getCursorTool() === 'copy-grab';
                // Special-case: poking an in-port pulls out its plugged inValue as a new value box.
                // Unset in-ports grab nothing (same as an empty list slot).
                // Also detect copy nodes (static sensor) to "wet" the poke tool for the next value grab.
                // pointCast by default only hits dynamic bodies; in-port/copy are pinned (static), so fall back to a static-inclusive cast.
                let wettedThisPress = false;
                if (!object || object.type !== 'in') {
                    const staticHit = LJS.box2d.pointCast(LJS.mousePos, false);
                    if (staticHit && staticHit.type === 'in') {
                        object = staticHit;
                    } else if (!object && staticHit?.type === 'copy' && EvalWorld.getCursorTool() === 'poke') {
                        EvalWorld.setPokeWetted(true);
                        wettedThisPress = true;
                    }
                }
                if (object && object.cantBePoked) {
                    object = null;
                }
                if (object && object.type === 'in' && w?.gameWorld) {
                    const spawned = EvalWorld.spawnInValueBoxAtCursor(LJS.mousePos, object, w.gameWorld);
                    if (spawned) {
                        object = spawned;
                        grabbedSpawnFresh = true;
                    } else {
                        object = null; // empty in-port — poke grabs nothing
                    }
                }
                // List: find pinned (static) lists that pointCast misses, then check slot hit.
                // Poke pops a slot; copy-grab (〃) dittos it without consuming the list.
                // Any other click on the body moves the list.
                if (!object) {
                    const sh = LJS.box2d.pointCast(LJS.mousePos, false);
                    if (sh?.type === 'list') object = sh;
                }
                if (object?.type === 'list' && w?.gameWorld &&
                    (copyGrab || EvalWorld.getCursorTool() === 'poke')) {
                    const { hitSlot, spawned } = EvalWorld.interactListAtCursor(object, LJS.mousePos, w.gameWorld, {
                        copyGrab, cursorPos: LJS.mousePos,
                    });
                    if (hitSlot) {
                        if (spawned) { object = spawned; grabbedSpawnFresh = true; }
                        else object = null; // empty slot clicked — consume without grabbing anything
                    }
                    // slot === null → click was on the body → fall through to normal grab (moves list)
                }
                // Double-click on a module → open the module editor.
                // Double-click on an in/out port object → rename it (works anywhere, not just
                // inside a module editor — a port's name is the interface entry it represents).
                // Double-click on a TableFactory → grab a table value from it (async — a real
                // Pyret round trip, not instant like every other grab here). Double-click on a
                // Pyret-code object → edit its param name/expression.
                {
                    const nowMs = performance.now();
                    let hitModule = object?.type === 'module' ? object : null;
                    let hitPort = (object?.type === 'in' || object?.type === 'out') ? object : null;
                    let hitTableFactory = object?.type === 'table-factory' ? object : null;
                    let hitPyretCode = object?.type === 'pyret-code' ? object : null;
                    if (!hitModule && !hitPort && !hitTableFactory && !hitPyretCode) {
                        const sh = LJS.box2d.pointCast(LJS.mousePos, false);
                        if (sh?.type === 'module') hitModule = sh;
                        else if (sh?.type === 'in' || sh?.type === 'out') hitPort = sh;
                        else if (sh?.type === 'table-factory') hitTableFactory = sh;
                        else if (sh?.type === 'pyret-code') hitPyretCode = sh;
                    }
                    const hitTarget = hitModule || hitPort || hitTableFactory || hitPyretCode;
                    if (hitTarget) {
                        const isDbl = hitTarget === _lastClickObj && (nowMs - _lastClickMs) < DBLCLICK_MS;
                        _lastClickMs  = nowMs;
                        _lastClickObj = isDbl ? null : hitTarget; // reset counter after double-click
                        if (isDbl) {
                            if (hitModule) EvalWorld.openModuleEditor(hitModule);
                            else if (hitPort) EvalWorld.openPortRenameInput(hitPort);
                            else if (hitTableFactory) EvalWorld.grabFromTableFactory(hitTableFactory, w?.gameWorld, LJS.mousePos);
                            else if (hitPyretCode) EvalWorld.openPyretCodeConfig(hitPyretCode);
                            mouseJoint = null;
                            return;
                        }
                    } else {
                        _lastClickMs  = nowMs;
                        _lastClickObj = object;
                    }
                }

                // Module / operator / pyret-code: find by body hit OR port proximity (ports extend outside the physics circle).
                // Out-port click → pop value (any tool); in-port click is a no-op; body click moves the object.
                if (!object) {
                    const sh = LJS.box2d.pointCast(LJS.mousePos, false);
                    if (sh?.type === 'module' || sh?.type === 'function' || sh?.type === 'pyret-code') object = sh;
                }
                if (!object && w?.gameWorld) {
                    // Ports are rendered outside the physics body — scan all modules/operators by port proximity.
                    object = EvalWorld.findModuleAtPortPos(LJS.mousePos, w.gameWorld);
                }
                if ((object?.type === 'module' || object?.type === 'function' || object?.type === 'pyret-code') && w?.gameWorld) {
                    const port = EvalWorld.getModulePortAtPos(object, LJS.mousePos);
                    if (port?.kind === 'out') {
                        const popped = EvalWorld.pokeModuleOutAtPos(object, port.name, w.gameWorld, LJS.mousePos);
                        if (popped) { object = popped; grabbedSpawnFresh = true; }
                        else object = null; // empty out-port — consume click
                    } else if (port?.kind === 'in') {
                        object = null; // in-port click is a no-op; values enter by collision
                    }
                    // port === null → body click → fall through to normal grab (moves object)
                }
                if (object && object.cantBePoked) {
                    object = null;
                }
                if (!object && EvalWorld.getGrabNull() && !wettedThisPress) {
                    if (w?.gameWorld) {
                        object = EvalWorld.spawnSmallEmptyValue(LJS.mousePos, w.gameWorld);
                        if (object) grabbedSpawnFresh = true;
                    }
                }
                const isWettedPoke = EvalWorld.getCursorTool() === 'poke' && EvalWorld.getPokeWetted() && !grabbedSpawnFresh;
                if ((copyGrab || isWettedPoke) && object && object.type === 'value' && w?.gameWorld) {
                    if (grabbedSpawnFresh) {
                        EvalWorld.applyCopyToolDeferredSolidPhysics(object);
                    } else {
                        const clone = EvalWorld.spawnGrabbableValueCloneFromSource(object, LJS.mousePos, w.gameWorld);
                        if (clone) {
                            object = clone;
                            if (isWettedPoke) EvalWorld.setPokeWetted(false);
                        }
                    }
                }
            }
            if (object && object.cantBePoked) {
                object = null;
            }
            if (object)
            {
                mouseJoint = createDragJoint(object, LJS.mousePos, grabbedSpawnFresh);
                mouseDraggedObject = replaceDragHold(mouseDraggedObject, object);
                // Steal from any replay cursor dragging this object, and unpause
                if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
                    EvalWorld.stealGrabFromReplayCursors(object);
                    EvalWorld.unpause();
                }
            }
        }
    }

    // Eval World recordings timeline drag (nonlinear editor-style clip move along bar)
    if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
        if (LJS.mouseIsDown(0)) {
            EvalWorld.updateSpectrogramEditorDrag(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
            EvalWorld.updateRecordingsTimelineDrag(LJS.mousePosScreen.x);
            EvalWorld.updateArrangementDrag(LJS.mousePosScreen.x);
            EvalWorld.updateFxKnobDrag(LJS.mousePosScreen.y);
            EvalWorld.updateAdjustToolDrag(LJS.mousePos);
            EvalWorld.updateMoveToolDrag(LJS.mousePos);
            // Looper pedal hold-to-delete
            if (_pedalPressId != null && !_pedalDeleteFired) {
                if (performance.now() - _pedalPressTime >= PEDAL_HOLD_MS) {
                    EvalWorld.deleteLooperPedal(_pedalPressId);
                    _pedalDeleteFired = true;
                }
            }
        }
        if (LJS.mouseWasReleased(0)) {
            EvalWorld.endSpectrogramEditorDrag();
            EvalWorld.endRecordingsTimelineDrag();
            EvalWorld.endArrangementDrag();
            EvalWorld.endFxKnobDrag();
            EvalWorld.endAdjustToolDrag();
            EvalWorld.endMoveToolDrag();
            // Tap already fired on mousedown; just clean up state here
            _pedalPressId = null;
            _pedalDeleteFired = false;
        }
        // Arrangement panel right-click: remove schedule from a recording (return to always-looping)
        if (LJS.mouseWasReleased(2) && EvalWorld.isArrangementPanelOpen()) {
            EvalWorld.tryArrangementPanelRightClick(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
        }
    }

    // Replay cursor physics (Eval World): same grab/release as real cursor.
    // Skip while paused — scan recording steps via stepEvalWorldSim; a live
    // grab here would double-drive the same joints on waitFrames blits.
    if (EvalWorld.isEvalWorldScene(Scenes.scene) && EvalWorld.getGameSpeed() > 0)
    {
        const state = mouseRecorderSystem.getState();
        const prevHeld = state.previousReplayMouseHeldStates || [];
        state.replayCursors.forEach((cursor, i) => {
            const rp = state.replayPositions[i];
            if (!rp) return;
            const pos = vec2(rp.x, rp.y);
            const held = state.replayMouseHeldStates[i];
            const wasReleased = prevHeld[i] && !held;
            const wasPressed = !prevHeld[i] && held;
            if (wasReleased && cursor.joint) {
                sound_click.play(pos, 1, .5);
                releaseDragJoint(cursor.joint, cursor.draggedObject);
                cursor.joint = null;
                cursor.draggedObject = replaceDragHold(cursor.draggedObject, 0);
            }
            if (wasPressed && !cursor.joint) {
                const w = EvalWorld.getEvalWorldContext();
                const replayTool = state.replayPressTools?.[i] ?? EvalWorld.getCursorTool();
                const object = EvalWorld.resolveReplayCursorGrab(pos, replayTool, w?.gameWorld);
                if (object)
                {
                    const atBody = !!(object.replaySpawned || object._modulePopImmunity);
                    cursor.joint = createDragJoint(object, pos, atBody);
                    cursor.draggedObject = replaceDragHold(cursor.draggedObject, object);
                }
            }
            if (held && cursor.joint) {
                try {
                    cursor.joint.setTarget(pos);
                    if (DEBUG_REPLAY_CURSOR_JOINT_TARGET && typeof cursor.joint.getTarget === 'function') {
                        const jt = cursor.joint.getTarget();
                        const dx = (jt?.x ?? 0) - pos.x;
                        const dy = (jt?.y ?? 0) - pos.y;
                        if (Math.hypot(dx, dy) > 0.05) {
                            console.warn('[replay cursor] joint target drift', { expected: pos, actual: jt, replayIndex: i });
                        }
                    }
                } catch (_) {
                    cursor.joint = null;
                    cursor.draggedObject = replaceDragHold(cursor.draggedObject, 0);
                }
            }
        });

        // One-shot composition cursors (triggered pedals playing during a recording)
        const oneShotCursors = EvalWorld.getOneShotCursors?.() ?? [];
        for (const cursor of oneShotCursors) {
            const pos = vec2(cursor.x, cursor.y);
            const held = cursor.mouseHeld;
            const wasReleased = cursor.prevMouseHeld && !held;
            const wasPressed = !cursor.prevMouseHeld && held;
            if (wasReleased && cursor.cursorState.joint) {
                sound_click.play(pos, 1, .5);
                releaseDragJoint(cursor.cursorState.joint, cursor.cursorState.draggedObject);
                cursor.cursorState.joint = null;
                cursor.cursorState.draggedObject = replaceDragHold(cursor.cursorState.draggedObject, 0);
            }
            if (wasPressed && !cursor.cursorState.joint) {
                let object = LJS.box2d.pointCast(pos);
                if (!object && EvalWorld.getGrabNull?.() && w?.gameWorld) {
                    object = EvalWorld.spawnSmallEmptyValue(pos, w.gameWorld, true);
                }
                if (object && object.cantBePoked) object = null;
                if (!object && EvalWorld.getReplayGrabNearby?.()) {
                    object = EvalWorld.getNearestInteractiveInRadius(w, pos, EvalWorld.REPLAY_GRAB_RADIUS);
                }
                if (object) {
                    cursor.cursorState.joint = createDragJoint(object, pos);
                    cursor.cursorState.draggedObject = replaceDragHold(cursor.cursorState.draggedObject, object);
                }
            }
            if (held && cursor.cursorState.joint) {
                try { cursor.cursorState.joint.setTarget(pos); }
                catch (_) { cursor.cursorState.joint = null; cursor.cursorState.draggedObject = replaceDragHold(cursor.cursorState.draggedObject, 0); }
            }
        }
    }

    // controls (disabled while Eval World typing mode or command palette is active)
    if (!EvalWorld.isTypingMode() && !CommandPalette.isOpen())
    {
        if (LJS.mouseIsDown(1) || (LJS.keyIsDown('KeyZ') && EvalWorld.getCursorTool() !== 'fm-note'))
        {
            const isSet = repeatSpawnTimer.isSet();
            if (!isSet || repeatSpawnTimer.elapsed())
            {
                // spawn continuously after a delay; scale delay by 1/gameSpeed in Eval World so low speed doesn't flood spawns
                const baseDelay = 0.5;
                const delay = EvalWorld.isEvalWorldScene(Scenes.scene)
                    ? Math.max(baseDelay, baseDelay / EvalWorld.getGameSpeed())
                    : baseDelay;
                isSet || repeatSpawnTimer.set(delay);
                GameObjects.spawnRandomObject(LJS.mousePos);
            }
        }
        else
            repeatSpawnTimer.unset();
        if (LJS.mouseWasPressed(2) && EvalWorld.isEvalWorldScene(Scenes.scene) && !EvalWorld.isEditingModule() && !EvalWorld.isAppearanceEditActive()) {
            // Right-click on a looper pedal → fire it as a one-shot (mouse equivalent of the 1-9 keys)
            const hitPedalId = EvalWorld.looperPedalAtScreenPos(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
            if (hitPedalId != null) {
                EvalWorld.triggerPedalOneShot(hitPedalId);
            } else {
                // Right-click on a module → open appearance editor instead of explosion.
                // Right-click on a TableFactory → configure its Google Sheet link.
                const w = EvalWorld.getEvalWorldContext();
                let hitModule = LJS.box2d.pointCast(LJS.mousePos, false);
                if (hitModule?.type !== 'module') hitModule = null;
                if (!hitModule) hitModule = EvalWorld.findModuleAtPortPos(LJS.mousePos, w?.gameWorld);
                let hitTableFactory = LJS.box2d.pointCast(LJS.mousePos, false);
                if (hitTableFactory?.type !== 'table-factory') hitTableFactory = null;
                if (hitModule?.type === 'module') {
                    EvalWorld.openModuleAppearanceEditor(hitModule);
                } else if (hitTableFactory) {
                    EvalWorld.openTableFactoryConfig(hitTableFactory);
                } else {
                    GameObjects.explosion(LJS.mousePos);
                }
            }
        } else if (LJS.mouseWasPressed(2) || (LJS.keyWasPressed('KeyX') && EvalWorld.getCursorTool() !== 'fm-note')) {
            GameObjects.explosion(LJS.mousePos);
        }

        if (LJS.keyWasPressed('KeyR'))
            setScene(Scenes.scene); // reset scene
        // Arrows change scene; skip when KeyS was pressed (engine remaps S to ArrowDown so S wouldn't change scene)
        // Also skip when fm-note piano is active (engine remaps W→ArrowUp, S→ArrowDown, etc.)
        // Also skip entirely when in EvalWorld — W/S are used for other things there.
        if ((LJS.keyWasPressed('ArrowUp') || LJS.keyWasPressed('ArrowDown')) && !keySWasPressed
            && EvalWorld.getCursorTool() !== 'fm-note'
            && !EvalWorld.isEditingModule()
            && !EvalWorld.isEvalWorldScene(Scenes.scene))
        {
            const upPressed = LJS.keyWasPressed('ArrowUp');
            setScene(LJS.mod(Scenes.scene + (upPressed?1:-1), maxScenes));
        }
    }

    if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
        EvalWorld.tickPaintLayersPanelInput(
            LJS.mousePosScreen.x,
            LJS.mousePosScreen.y,
            LJS.mouseWasPressed(0),
            LJS.mouseWasReleased(0),
            LJS.mouseIsDown(0)
        );
    }
}

///////////////////////////////////////////////////////////////////////////////
function gameUpdatePost()
{

}

///////////////////////////////////////////////////////////////////////////////
function gameRender()
{
    // Eval World: dark background + grid, then EM field, force vectors, paint layers
    if (EvalWorld.isEvalWorldScene(Scenes.scene)) {
        EvalWorld.renderEvalWorldBackground();
        const w = EvalWorld.getEvalWorldContext();
        if (w?.gameWorld) {
            EvalWorld.renderElectromagneticField(w.gameWorld);
            EvalWorld.renderForceVectors(w.gameWorld);
            EvalWorld.renderEvalWorldPaintBehindPhysics();
        }
    }
    if (Scenes.scene == 5)
    {
        // raycast test
        const count = 100;
        const distance = 10;
        for (let i=count;i--;)
        {
            const start = LJS.mousePos;
            const end = start.add(vec2(distance,0).rotate(i/count*LJS.PI*2));
            const result = LJS.box2d.raycast(start, end);
            const color = result ? hsl(0,1,.5,.5) : hsl(.5,1,.5,.5);
            LJS.drawLine(start, result ? result.point : end, .1, color);
        }
    }
}

///////////////////////////////////////////////////////////////////////////////
function gameRenderPost()
{
    if (mouseJoint)
    {
        // draw mouse joint (joint may be invalid if attached body was removed this frame)
        try {
            const ab = mouseJoint.getAnchorB();
            LJS.drawTile(ab, vec2(.28), spriteAtlas.circle, LJS.hsl(0.54,1,0.7));
            LJS.drawLine(LJS.mousePos, ab, .06, LJS.hsl(0.54,1,0.75,0.9));
        } catch (_) {
            mouseJoint = 0;
            mouseDraggedObject = replaceDragHold(mouseDraggedObject, 0);
        }
    }
    // draw replay cursor joints (Eval World) same as real cursor
    if (EvalWorld.isEvalWorldScene(Scenes.scene))
    {
        const state = mouseRecorderSystem.getState();
        if (state.replayCursors && state.replayPositions) {
            state.replayCursors.forEach((cursor, i) => {
                if (!cursor.joint) return;
                try {
                    const ab = cursor.joint.getAnchorB();
                    const rp = state.replayPositions[i];
                    const tip = rp ? vec2(rp.x, rp.y) : ab;
                    const hue = i / Math.max(1, state.replayCursors.length);
                    const lineColor = LJS.hsl(hue, 1, 0.68);
                    LJS.drawTile(ab, vec2(.22), spriteAtlas.circle, lineColor);
                    LJS.drawLine(tip, ab, .06, LJS.hsl(hue, 1, 0.72, 0.9));
                } catch (_) {
                    cursor.joint = null;
                    cursor.draggedObject = replaceDragHold(cursor.draggedObject, 0);
                }
            });
        }
        // One-shot composition cursors
        for (const cursor of EvalWorld.getOneShotCursors?.() ?? []) {
            if (!cursor.cursorState?.joint) continue;
            try {
                const ab = cursor.cursorState.joint.getAnchorB();
                const tip = vec2(cursor.x, cursor.y);
                LJS.drawTile(ab, vec2(.22), spriteAtlas.circle, LJS.hsl(0.15, 1, 0.7));
                LJS.drawLine(tip, ab, .06, LJS.hsl(0.15, 1, 0.75, 0.9));
            } catch (_) { cursor.cursorState.joint = null; }
        }
    }

    // draw demo info (hidden on Eval World for a cleaner playfield)
    const pos = vec2(LJS.mainCanvasSize.x/2, 50);
    if (!EvalWorld.isEvalWorldScene(Scenes.scene)) {
        drawText('LittleJS Box2D Demo', 65, 70);
        drawText(Scenes.sceneName, 50, 100);
    }
    if (Scenes.scene == 0)
    {
        drawText('Mouse Left = Grab');
        drawText('Mouse Middle or Z = Spawn');
        drawText('Mouse Right or X = Explode');
        drawText('Arrows Up/Down = Change Scene');
    }
    if (Scenes.scene == 3)
    {
        drawText('Right = Accelerate');
        drawText('Left = Reverse');
    }
    if (EvalWorld.isEvalWorldScene(Scenes.scene))
        EvalWorld.renderEvalWorldPost();

    function drawText(text, size=40, gap=50)
    { LJS.drawTextScreen(text, pos, size, LJS.WHITE, size*.1); pos.y += gap; }
}

///////////////////////////////////////////////////////////////////////////////
// Startup LittleJS Engine with Box2D

// When embedded (e.g. a Nina js card), the host sets __evalworld_noboot
// and calls bootEngine itself with its own root element.
export function bootEngine(rootElement, imageSources=['tiles.png']) {
    return LJS.engineInit(gameInit, gameUpdate, gameUpdatePost, gameRender, gameRenderPost, imageSources, rootElement);
}

if (!globalThis.__evalworld_noboot)
    bootEngine();