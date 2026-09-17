/**
 * Eval World - integration of objectRegistry, collisionSystem, mouseRecorderSystem, musicTiming
 * for the Eval World scene (scene 11) in the Box2D demo.
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { QDollarRecognizer, Point as QDPoint } from './qdollar-recognizer/qdollar.js';
import { TrajectoryRecognizer } from './qdollar-recognizer/trajectoryRecognizer.js';
import { fuseAllowed, glyphChar, isQuoteGlyph, recognizeWordGlyphs, stripNumberSigil } from './hwMatchMode.js';
import { autocorrectReserved, isDittoInk, joinQuotedPhrase, unwrapQuoted } from './hwAutocorrect.js';
import { segmentStrokes as _hwSegmentStrokes, segmentWords as _hwSegmentWords, clusterBBox as _hwClusterBBox, looksLikeTriangle as _hwLooksLikeTriangle, letterSplitGuide as _hwLetterSplitGuide } from './segmentation.js';
import { buildRecognizer as _hwBuildRecognizer } from './gestureStore.js';
import * as Game from './game.js';
import { objectRegistry } from './objectRegistry.js';
import { collisionSystem } from './collisionSystem.js';
import { mouseRecorderSystem } from './mouseRecorderSystem.js';
import { musicTiming } from './musicTiming.js';
import { LogicalValueObject, LogicalFunctionObject, LogicalEvalObject, LogicalMagnetObject, LogicalPrismObject, LogicalGateObject, LogicalCopyObject, LogicalListObject, LogicalImageObject, LogicalInObject, LogicalOutObject, LogicalModuleObject, LogicalPortedObject, LogicalClipObject, PyretValueObject, TableFactoryObject, PyretCodeObject, portedBodyWidth } from './logicalObjects.js';
import {
    ensureNand2TetrisPlaces,
    evalChip,
    getChipSpec,
    registerNand2TetrisGlobals,
    DEMO_PLACE_NAME,
    rebuildChipPlace,
} from './nand2tetris.js';
import {
    ensureMimasChipPlaces,
    evalMimasFn,
    getMimasFn,
    registerMimasChipGlobals,
} from './mimasChips.js';
import { definePyretVariable, freshVarName, serializePyretProgram, restorePyretProgram } from './pyretEnv.js';
import {
    buildSnapshot,
    applySnapshot,
    serializeObject,
    deserializeObject,
    removePersistedDynamicObjectsForBarCheckpoint,
    isPersistedEvalWorldType,
    isCheckpointLevelStaticType
} from './saveLoadSystem.js';
import {
    buildWaterWheelBody,
    attachWaterWheelMotor,
    destroyWaterWheelMotor,
    applyDrawnWallCollisionCategory,
    defaultPaddlePhaseOffsets,
    rezeroPaddlePhaseOffsets,
    WATER_WHEEL_MIN_RADIUS
} from './waterWheel.js';
import * as whistlePitch from './whistlePitch.js';
import { updateMagnetism, renderElectromagneticField, renderForceVectors, magnetismParams } from './magnetism.js';
import * as playheadGranular from './playheadGranular.js';
import * as rvaeDrums from './rvaeDrums.js';
import * as shapeMelody from './shapeMelody.js';
import { symbolSystem, captureSymbol, spawnSymbol, scaleSymbolEntry, apply9piece, apply9pieceScale, _entryBounds } from './symbolSystem.js';
import { looperSystem, LOOPER_HUES } from './looperSystem.js';
import { pedalAudio } from './pedalAudio.js';
import { fmSynth } from './fmSynth.js';
import * as spectrogramEditor from './spectrogramEditor.js';
import { MyPaintBrush } from './myPaintBrush.js';
import { AutosaveThrottle } from './autosaveThrottle.js';
import {
    cloneWorldStrippingThumbnails,
    downloadJson,
    fetchBackupStatus,
    gunzipUtf8,
    gzipUtf8,
    isSnapshotDocument,
    isWorldDocument,
    pickJsonFile,
    pullWorldGzip,
    pushWorldGzip,
    sha256Hex,
} from './worldBackup.js';
import { Pane } from './vendor/tweakpane.min.js';
const { vec2, hsl } = LJS;

// ── IndexedDB persistence (World + symbol library) ──────────────────────────────
// localStorage's ~5-10MB per-origin quota is easy to blow past once a world accumulates
// several levels' worth of snapshots. IndexedDB has no such practical ceiling.
const GAME_DB_NAME = 'evalworld_game_v1';
const GAME_STORE = 'kv';
const WORLD_STORAGE_KEY = 'world';
let _gameDbPromise = null;

function _openGameDB() {
    if (!_gameDbPromise) {
        _gameDbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(GAME_DB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(GAME_STORE)) {
                    req.result.createObjectStore(GAME_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    return _gameDbPromise;
}

async function _idbGet(key) {
    const db = await _openGameDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(GAME_STORE, 'readonly').objectStore(GAME_STORE).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
    });
}

async function _idbPut(key, value) {
    const db = await _openGameDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(GAME_STORE, 'readwrite').objectStore(GAME_STORE).put(value, key);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

// ── World model ───────────────────────────────────────────────────────────────
// A world contains all levels. Levels with an `interface` field are also modules.

let _world = { version: 2, levels: [] };
// Resolves when the world has been loaded from storage (async due to gzip decompression).
let _worldReady = Promise.resolve();
// loadSnapshot decodes WAV async; autosave must not overwrite the Place until that finishes.
let _pendingPedalAudioLoads = 0;

function _newLevelId() {
    return `level-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Save _world to IndexedDB (gzip compressed, async fire-and-forget). */
function _saveWorld() {
    let jsonStr;
    try {
        jsonStr = JSON.stringify(_world);
    } catch (e) {
        reportEvalWorldError(e);
        ewWarn('[World] Save failed:', e?.message);
        return Promise.resolve();
    }
    return compressForStorage(jsonStr)
        .then(stored => _idbPut(WORLD_STORAGE_KEY, stored))
        .then(() => _scheduleCloudSync())
        .catch(e => {
            reportEvalWorldError(e);
            ewWarn('[World] Save failed:', e?.message);
        });
}

/** Load _world from storage, or start empty. */
async function _loadWorld() {
    try {
        const raw = await _idbGet(WORLD_STORAGE_KEY);
        if (raw) {
            const jsonStr = await decompressFromStorage(raw);
            if (typeof jsonStr !== 'string') throw new Error('Stored world is not JSON');
            _world = JSON.parse(jsonStr);
        }
    } catch (e) {
        ewWarn('[World] Load failed, starting empty:', e?.message);
        _world = { version: 2, levels: [] };
    }
    const installed = ensureNand2TetrisPlaces(_world, _newLevelId);
    const mimas = ensureMimasChipPlaces(_world, _newLevelId);
    if (installed.changed || mimas.changed) _saveWorld();
}

// ── World level operations ────────────────────────────────────────────────────

function _findLevel(id) { return _world.levels.find(l => l.id === id) ?? null; }
function _findLevelByName(name) { return _world.levels.find(l => l.name === name) ?? null; }
function _moduleLevels() { return _world.levels.filter(l => l.interface != null); }
function _regularLevels() { return _world.levels.filter(l => l.interface == null); }

/**
 * The level the user is actually looking at, if any. Quick-save/quick-load anchor to this so
 * they always target the loaded level rather than whichever level happens to sit first in the
 * array (which only reflects creation order). Not filtered by interface/module-ness — since a
 * level's interface is just derived from whatever in/out objects it physically contains, "module"
 * isn't a separate category that needs excluding here.
 */
function _resolveActiveLevel() {
    if (_activeLevelId == null) return null;
    return _findLevel(_activeLevelId);
}

/** Upsert a level entry. Saves world after. */
function _upsertLevel(level) {
    const idx = _world.levels.findIndex(l => l.id === level.id);
    if (idx >= 0) _world.levels[idx] = level;
    else _world.levels.unshift(level); // newest first
    _saveWorld();
}

/** Delete a level by id. Saves world after. */
function _deleteLevelById(id) {
    _world.levels = _world.levels.filter(l => l.id !== id);
    _saveWorld();
}

/**
 * Scan a snapshot's objects for named in/out ports and derive {inPorts, outPorts}, deduped, in
 * the order they appear (stable as long as objects aren't reordered). This — not a declared list
 * — is the interface: a Place with no in/out objects derives `null` (not a module); place a
 * LogicalInObject/LogicalOutObject and it's part of the interface on the next save, no separate
 * declaration step. Prunes/preserves `demo` entries by name against the previous interface.
 */
function _deriveInterface(snapshotObjects, previousInterface) {
    const names = (type) => {
        const seen = new Set();
        const out = [];
        for (const o of snapshotObjects || []) {
            if (o.type !== type) continue;
            const n = (o.paramName || '').trim();
            if (n && !seen.has(n)) { seen.add(n); out.push(n); }
        }
        return out;
    };
    const inPorts = names('in');
    const outPorts = names('out');
    if (!inPorts.length && !outPorts.length) return null;
    const prevDemo = previousInterface?.demo || {};
    const demo = {};
    for (const p of inPorts) if (p in prevDemo) demo[p] = prevDemo[p];
    // Keep extra fields (e.g. `chip`). Dropping `chip` makes ensureNand2TetrisPlaces
    // treat the Place as stale and rebuild it from code, wiping a hand-drawn inner world.
    const prev = previousInterface && typeof previousInterface === 'object' ? previousInterface : {};
    const { inPorts: _in, outPorts: _out, demo: _demo, ...rest } = prev;
    return { ...rest, inPorts, outPorts, demo };
}

/** Snapshot the current world and return baseLevel updated with that snapshot and its derived interface.
 *  Place autosave and module-editor save both go through here so extra interface fields
 *  (`chip`, …) cannot diverge between the two paths. */
function _snapshotAndDeriveLevel(baseLevel, previousInterface = baseLevel?.interface) {
    const snapshot = saveSnapshot();
    if (!snapshot) return null;
    return { ...baseLevel, snapshot, interface: _deriveInterface(snapshot.objects, previousInterface) };
}

/** Write the Place now; refresh the thumbnail on the next painted frame (non-blocking). */
function _commitLevelSnapshot(updated, { thumbnailFallback = null, onCommitted } = {}) {
    _upsertLevel({ ...updated, thumbnail: updated.thumbnail ?? thumbnailFallback ?? null });
    onCommitted?.();
    const levelId = updated.id;
    captureEvalWorldThumbnailNextFrame(thumbnail => {
        if (!thumbnail) return;
        const current = _findLevel(levelId);
        if (!current) return;
        _upsertLevel({ ...current, thumbnail });
        onCommitted?.();
    });
}

export function getModuleDef(name) {
    const level = _moduleLevels().find(l => l.name === name);
    if (!level) return null;
    return {
        name: level.name,
        levelId: level.id,
        inPorts: level.interface.inPorts.slice(),
        outPorts: level.interface.outPorts.slice(),
        demo: { ...level.interface.demo },
        chip: level.interface.chip || null,
        tag: level.tag || null,
        nandLayoutVersion: level.nandLayoutVersion ?? null,
        interfaceKeys: Object.keys(level.interface).sort(),
    };
}

/** Re-run the nand Place installer on the live world (tests: editor save must not rebuild). */
export function ensureNand2TetrisPlacesNow() {
    return ensureNand2TetrisPlaces(_world, _newLevelId);
}
export function listModuleDefs() {
    return _moduleLevels().map(l => ({
        name: l.name, levelId: l.id,
        inPorts: l.interface.inPorts.slice(),
        outPorts: l.interface.outPorts.slice(),
        demo: { ...l.interface.demo },
        chip: l.interface.chip || null,
    }));
}

// ── Places (levels reachable from a Map hotspot) ───────────────────────────────

/** All levels a Map hotspot could link to. A Place doesn't need module ports to be enterable. */
export function listPlaces() {
    return _world.levels.map(l => ({ id: l.id, name: l.name, thumbnail: l.thumbnail }));
}

/** Resolves once the world has been loaded from IndexedDB. Call before createPlace in tests. */
export function whenWorldReady() { return _worldReady; }

/**
 * Load a Place into the live eval world and mark it active so later saves write back to it.
 * Unlike enterPlaceFromMap, this does not show a "Back to Map" button.
 */
export function enterPlace(levelId) {
    const level = _findLevel(levelId);
    if (!level) { reportEvalError('That Place no longer exists.'); return null; }
    if (_moduleEditState) { reportEvalError('Close the module editor first.'); return null; }
    loadSnapshot(level.snapshot);
    setCurrentLevelTag(level.tag || '');
    _activeLevelId = level.id;
    _syncModeFrame();
    return { id: level.id, name: level.name };
}

/**
 * Snapshot the live scene into the active Place and derive its interface from in/out objects.
 * Synchronous — tests can call this then immediately embed the Place as a module.
 */
export function saveActivePlaceNow() {
    if (_moduleEditState) {
        _saveModuleInPlace();
        const id = _moduleEditState?.moduleObj?.moduleDef?.levelId;
        const level = id ? _findLevel(id) : null;
        return level ? { id: level.id, name: level.name, interface: level.interface } : null;
    }
    _performAutosave();
    const level = _resolveActiveLevel();
    return level ? { id: level.id, name: level.name, interface: level.interface } : null;
}

/** Create a new empty Place (same shape as "Start Fresh"), without switching into it. */
export function createPlace(name) {
    const now = Date.now();
    const n = _world.levels.length + 1;
    const newLevel = {
        id: _newLevelId(),
        name: (name || '').trim() || `Place ${n}`,
        snapshot: { version: 1, recordings: null, time: {}, objects: [], springs: [] },
        interface: null,
        createdAt: now, updatedAt: now, thumbnail: null, tag: null,
    };
    _upsertLevel(newLevel);
    return { id: newLevel.id, name: newLevel.name };
}

// Globals used by JS eval when operators run; also expose collisionSystem for console (e.g. collisionSystem.setCopySpawnDebug(false))
function registerEvalWorldGlobals() {
    globalThis.__evalWorldEq = (a, b) => a === b;
    globalThis.__evalWorldPlus = (a, b) => (Number(a) || 0) + (Number(b) || 0);
    globalThis.__evalWorldLt = (a, b) => a < b;
    // Basic boolean operators for Lisp-style expressions.
    globalThis.__evalWorldAnd = (a, b) => Boolean(a) && Boolean(b);
    globalThis.__evalWorldOr = (a, b) => Boolean(a) || Boolean(b);
    globalThis.__evalWorldNot = (a) => !Boolean(a);
    registerNand2TetrisGlobals(globalThis);
    registerMimasChipGlobals(globalThis);
    globalThis.collisionSystem = collisionSystem;
    globalThis.moduleRegistry  = { get: getModuleDef, list: listModuleDefs };
    globalThis.__shapeMelodyDiagnostics = () => shapeMelody.getLastDiagnostics();
}

/** Operator name (e.g. "=") -> { params, jsFuncName, label } for spawning via typing `op. */
const OPERATOR_REGISTRY = {
    '=': { params: ['a', 'b'], jsFuncName: '__evalWorldEq', label: '=' },
    '+': { params: ['a', 'b'], jsFuncName: '__evalWorldPlus', label: '+' },
    '<': { params: ['a', 'b'], jsFuncName: '__evalWorldLt', label: '<' },
    '&': { params: ['a', 'b'], jsFuncName: '__evalWorldAnd', label: '&' },
    'or': { params: ['a', 'b'], jsFuncName: '__evalWorldOr', label: 'or' },
    'not': { params: ['a'], jsFuncName: '__evalWorldNot', label: 'not' },
    'nand': { params: ['a', 'b'], jsFuncName: '__evalWorldNand', label: 'nand' },
    'mux': { params: ['sel', 'a', 'b'], jsFuncName: '__evalWorldMux', label: 'mux' },
};
const OPERATOR_SPAWN_SIZE = null; // auto-sized by LogicalFunctionObject constructor

/** Max number of messages to show in the on-screen eval console. */
const EVAL_CONSOLE_MAX = 5;
/** Seconds a message stays fully visible before it starts drifting off. */
const EVAL_CONSOLE_HOLD_SEC = 6;
/** Seconds to drift and fade after the hold. */
const EVAL_CONSOLE_DRIFT_SEC = 4;
/** Pixels to sink while fading offscreen. */
const EVAL_CONSOLE_DRIFT_PX = 110;
/** Left edge of the on-screen console. */
const EVAL_CONSOLE_X = 20;
/** Line height of the on-screen console. */
const EVAL_CONSOLE_LINE_H = 22;
/** Recent error/info messages for on-screen console (newest last). */
let evalConsoleMessages = [];

/** When true, ewWarn() is suppressed (useful in tests or profiling). Toggle with setEvalWorldDebugSilent(). */
let _debugSilent = false;
export function setEvalWorldDebugSilent(v) { _debugSilent = !!v; }
/** Drop-in for console.warn that can be silenced globally. */
function ewWarn(...args) { if (!_debugSilent) console.warn(...args); }

function evalConsoleNow() {
    return LJS.timeReal || 0;
}

function dismissEvalConsole() {
    evalConsoleMessages.length = 0;
}

function evalConsoleDrawState(entry, now) {
    const age = now - (entry.bornAt ?? now);
    const t = Math.max(0, Math.min(1, (age - EVAL_CONSOLE_HOLD_SEC) / EVAL_CONSOLE_DRIFT_SEC));
    return { done: t >= 1, yOffset: t * EVAL_CONSOLE_DRIFT_PX, alpha: 1 - t };
}

/**
 * Report an error to the on-screen console (red) and to the browser console.
 * @param {string} message
 */
function reportEvalError(message) {
    evalConsoleMessages.push({ text: message, isError: true, bornAt: evalConsoleNow() });
    if (evalConsoleMessages.length > EVAL_CONSOLE_MAX) evalConsoleMessages.shift();
    console.error('[Eval World]', message);
}

/** Report a storage error to the user (on-screen + console). Call from save paths when storage fails. @param {string|Error} messageOrError */
export function reportEvalWorldError(messageOrError) {
    const text = (messageOrError && typeof messageOrError === 'object' && messageOrError.message)
        ? storageErrorMessage(messageOrError)
        : String(messageOrError);
    reportEvalError(text);
}

function storageErrorMessage(e) {
    const msg = e?.message ?? String(e);
    if (msg.includes('quota') || msg.includes('exceeded')) {
        return 'Save failed: browser storage is full. Remove some snapshots or use "Save snapshot (download)".';
    }
    return `Save failed: ${msg}`;
}

const EVAL_SCENE_INDEX = 11;

/** Note names for scale degree → note label (equal temperament). */
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Semitone offsets from root for degrees 1–9 (root, 2nd … 7th, 8ve, 9th). */
const SCALE_INTERVALS = {
    major: [0, 2, 4, 5, 7, 9, 11, 12, 14],
    naturalMinor: [0, 2, 3, 5, 7, 8, 10, 12, 14],
    harmonicMinor: [0, 2, 3, 5, 7, 8, 11, 12, 14],
    dorian: [0, 2, 3, 5, 7, 9, 10, 12, 14],
    phrygian: [0, 1, 3, 5, 7, 8, 10, 12, 14],
    lydian: [0, 2, 4, 6, 7, 9, 11, 12, 14],
    mixolydian: [0, 2, 4, 5, 7, 9, 10, 12, 14],
};
/** Root note index 0–11 (C=0). */
const ROOT_INDEX = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
/** Scale definitions: key -> { root, intervals }. Option labels for dropdown. */
const SCALE_DEFINITIONS = {};
const SCALE_OPTION_LABELS = {};
const scaleNameToLabel = { major: 'Major', naturalMinor: 'Natural minor', harmonicMinor: 'Harmonic minor', dorian: 'Dorian', phrygian: 'Phrygian', lydian: 'Lydian', mixolydian: 'Mixolydian' };
for (const [rootName, rootIdx] of Object.entries(ROOT_INDEX)) {
    for (const [scaleName, intervals] of Object.entries(SCALE_INTERVALS)) {
        const key = rootName.replace('#', 's') + scaleName;
        SCALE_DEFINITIONS[key] = { root: rootIdx, intervals };
        SCALE_OPTION_LABELS[key] = rootName + ' ' + scaleNameToLabel[scaleName];
    }
}
/** Base octave for spawned scale notes (e.g. 4 = C4). */
const WHISTLE_SCALE_BASE_OCTAVE = 4;

/** Notes for number keys 1–9, matching Tone.js sampler.html piano (AudioKeys white keys from C4). */
const NUMBER_KEY_NOTES = ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5', 'D5'];

/** Current scale key for whistle 1–9 → note. Used by Tweakpane and getWhistleSpawnValue. */
let whistleScaleKey = 'Cmajor';
/** Tracks whether global Box2D gravity is enabled (Eval World toggle). */
let gravityEnabled = true;
/** Gravity button blade (for updating label when toggled via "g" key). */
let gravityButtonBlade = null;
let currentLevelTag = '';

export function getCurrentLevelTag() {
    return currentLevelTag;
}

export function setCurrentLevelTag(tag) {
    currentLevelTag = (tag == null ? '' : String(tag)).trim();
}

function getGravityButtonTitle() {
    return gravityEnabled ? 'Gravity: on (g)' : 'Gravity: off (g)';
}

function applyGravityState() {
    const g = gravityEnabled ? vec2(0, -20) : vec2(0, 0);
    LJS.setGravity(g);
    if (gravityButtonBlade?.element) {
        const btn = gravityButtonBlade.element.querySelector('button');
        if (btn) btn.textContent = getGravityButtonTitle();
    }
}

/** Toggle gravity on/off (used by UI button and "g" key). Updates world and button label. */
export function toggleGravity() {
    gravityEnabled = !gravityEnabled;
    applyGravityState();
}

let w = null; // { gameWorld, gameArea }
/** When set, each new bar restores objects/springs from this snapshot while keeping live recordings (checkpoint + layers). */
let evalWorldCheckpointSnapshot = null;
/** Tweakpane instance for Eval World settings; disposed when scene re-inits. */
let evalWorldPane = null;
/** `{ barDuration }` from Game → Bar length; kept in sync when doubling bar from the recordings panel. */
let evalWorldBarDurationParamsRef = null;

const NOT_PUZZLE_TESTS = [
    { input: false, expected: true },
    { input: true, expected: false }
];
let notPuzzleResults = [
    { input: false, expected: true, actual: null, passed: false },
    { input: true, expected: false, actual: null, passed: false }
];
let notPuzzlePanelVisible = false;
let notPuzzleIsRunning = false;
let notPuzzleState = null; // { active, inPort, outPort, originalInValue, currentIndex }

/** Game speed multiplier (0.1–1). Applied to dt for music timing, replay, fluid, particles, magnetism. */
let gameSpeed = 1;
/** When true, dt=0 and Box2D timeScale=0; placing walls still works; grabbing any value unpauses. */
let _isPaused = false;
/** When set, updateEvalWorld uses this dt instead of LJS.timeDelta (fast-forward / Place scan). */
let _simDtOverride = null;

/** Multiplier on min(empty value w,h)/2 for tunnel wall offset from centerline. Tweakpane. */
let tunnelHalfGapMultiplier = 1.05;

/** Blue screen-space fluid particles trailing moving physics objects (values, wheels, etc.). Tweakpane. */
const evalVisualParams = {
    valueWaterParticles: false
};

/** Optional callback run before removing an object (e.g. release mouse joint if that object is being dragged). Set by game. */
let beforeRemoveObjectCallback = null;
/** Optional callback run before clearing all objects (e.g. release mouse joint to avoid destroying an already-invalid joint). Set by game. */
let beforeClearAllCallback = null;

// ── Module editor state ───────────────────────────────────────────────────────
let _moduleEditState      = null; // { moduleObj, outerSnapshot } while editing a module's inner level
let _moduleMetaPanelEl    = null;
let _moduleMetaPanelPos   = { left: 10, top: 10 };
let _moduleMetaPanelDragCleanup = null;
// Live (visible) replay of a module eval — set while watching, null otherwise.
// { outerSnapshot, outerTimingState, outerBarDuration, outPortNames, timeoutAt, hudEl }
let _liveReplayState = null;
let _worldViewEl  = null;
let _worldViewKeyHandler = null;
let _activeLevelId = null;
/** Set while inside a Place that was entered from a Map hotspot; calling it redisplays that Map. */
let _returnToMapFn = null;
let _backToMapBtnEl = null;
// Set to true only while openModuleEditor/closeModuleEditor are doing their own loadSnapshot
// calls, so those are not blocked by the module-editor guard in loadSnapshot.
let _moduleEditorTransition = false;

/** True while the user is editing the interior of a module object. */
export function isEditingModule() { return _moduleEditState !== null; }

let _modeFrameEl = null;
let _modeFrameKey = '';
let _evalWorldChromeHidden = false;

/** Viewport frame: amber = module editor, cyan = loaded Place. */
function _syncModeFrame() {
    let kind = null, label = '';
    if (_moduleEditState) {
        kind = 'module';
        label = `Module editor · ${_moduleEditState.moduleObj?.moduleDef?.name ?? '?'}`;
    } else if (_activeLevelId && !_evalWorldChromeHidden && !_worldViewEl) {
        const level = _findLevel(_activeLevelId);
        if (level) {
            kind = 'place';
            label = `Place · ${level.name}`;
        }
    }
    const key = `${kind || ''}:${label}`;
    if (key === _modeFrameKey) return;
    _modeFrameKey = key;
    if (!kind) {
        _modeFrameEl?.remove();
        _modeFrameEl = null;
        return;
    }
    if (!_modeFrameEl) {
        _modeFrameEl = document.createElement('div');
        _modeFrameEl.id = 'evalWorldModeFrame';
        Object.assign(_modeFrameEl.style, {
            position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '19990',
            boxSizing: 'border-box', border: '2px solid',
        });
        const tag = document.createElement('div');
        tag.id = 'evalWorldModeFrameLabel';
        Object.assign(tag.style, {
            position: 'absolute', top: '8px', left: '50%', transform: 'translateX(-50%)',
            fontFamily: 'ui-sans-serif, system-ui, sans-serif',
            fontSize: '12px', fontWeight: '700', letterSpacing: '0.04em',
            padding: '3px 10px', borderRadius: '4px', whiteSpace: 'nowrap',
        });
        _modeFrameEl.appendChild(tag);
        document.body.appendChild(_modeFrameEl);
    }
    const amber = kind === 'module';
    _modeFrameEl.setAttribute('data-mode', kind);
    _modeFrameEl.style.borderColor = amber ? 'rgba(255,180,50,0.95)' : 'rgba(0,200,255,0.75)';
    const tag = _modeFrameEl.firstElementChild;
    tag.textContent = label;
    tag.style.background = amber ? 'rgba(40,24,0,0.9)' : 'rgba(0,20,32,0.88)';
    tag.style.color = amber ? '#ffcc66' : '#8eefff';
    tag.style.border = amber ? '1px solid rgba(255,180,50,0.7)' : '1px solid rgba(0,200,255,0.55)';
}

/** Cursor tool: poke, erase, pin, home, no-poke, draw-*, adjust, move. Affects what left click/drag does. */
let cursorTool = 'poke';
/** When true, poke tool clicking on empty space spawns a small empty value (∅); when false, click does nothing. */
const pokeParams = {
    grabNull: false,
    /** When true, apply velocity-from-history on release (smeared launch); when false, use joint's natural release. */
    useLaunchVelocityFromHistory: false,
    /** Multiplier applied to the calculated launch velocity (only when useLaunchVelocityFromHistory is true). */
    launchVelocityMultiplier: 0.05,
    /** Multiplier for mouse joint max force (1 = default; higher = stiffer drag). */
    mouseJointStrength: 1,
    /** Damping ratio for the mouse-joint spring (0 = undamped/bouncy, 1 = critically damped, >1 = overdamped). */
    mouseJointDampingRatio: 0.9,
    /** Linear damping applied to a body while it is being dragged; kills the pendulum-orbit effect when cursor stops. Restored on release. */
    dragLinearDamping: 6
};
/** When true, poke tool has "wetted" a copy node; next value grab will clone (copy-grab behavior) and clear this flag. */
let _pokeWetted = false;
/** Brush (🖌️): default stroke opacity 0–1; multiplied by pen pressure when pointer is a stylus. */
/** paintFlowTime: 'bar' = loop with musical bar; 'stroke' = loop period = draw duration (stored per stroke); 'world' = legacy engine-time speed. */
const brushParams = { paintOpacity: 0.9, flowEffectStrength: 2, paintFlowTime: 'bar' };
/** When draw-wall or draw-tunnel tool is active, world position where the current segment started (null when not drawing). */
let drawWallStart = null;
/** When draw-lava tool is active, world position where the current segment started (null when not drawing). */
let drawLavaStart = null;
/** When draw-spring tool is active: world position where drag started (null when not drawing). */
let drawSpringStart = null;
/** When draw-spring tool is active: object under cursor at press (null if none). */
let drawSpringStartObject = null;
/** When editing an existing spring's tension: { entry, origLength, startWorldY, currentLength, gameWorld } */
let _springTensionDrag = null;

/** When draw-water-wheel tool is active: world position of wheel center at press (null when not dragging). */
let waterWheelDragStart = null;

/** Adjust tool (🎛️): selected wheel and UI/drag state. */
let adjustWheelTarget = null;
/** @type {{ panelRect: object, starRect: object, lRect: object, resizeRect: object, countRects: Array<{ n: number, left: number, top: number, width: number, height: number }> } | null} */
let adjustWheelPanelLayout = null;
/** @type {{ mode: string, wheel: object, startWorld?: object, startRadius?: number, paddleIndex?: number, startMouseAngle?: number, startPhase?: number } | null} */
let adjustWheelActiveDrag = null;

/** Move tool (↕️): dragging a wall handle, wheel, or recording path. */
/** @type {{ kind: string, wall?: object, handle?: string, p1?: object, p2?: object, wheel?: object, startCenter?: object, recordingIndex?: number, pathStart?: object, offsetStart?: object, layerIndex?: number, startWorld?: object, offsetAtStart?: object } | null} */
let moveToolDrag = null;

/** Paint layers: strokes in layer-local space; whole layer shifted by offset (move tool). */
let paintLayers = [];
let activePaintLayerIndex = 0;
/** Layers with index < this draw before physics (in gameRender); index >= this draw after (in renderEvalWorldPost). Range [0, paintLayers.length]. */
let firstPaintLayerAbovePhysics = 0;
let layersMenuOpen = false;
/** @type {{ panelRect: object, nameRects: (object|undefined)[], layerDeleteRects: (object|undefined)[], dragHandleRects: (object|undefined)[], worldDragHandleRect: object|null, newLayerRect: object, listAreaTop: number, rowHeight: number } | null} */
let layersPanelLayout = null;
/** While dragging a layer row: pending (grab on handle) or dragging. */
/** @type {null | { phase: 'pending', layer: object, sx: number, sy: number } | { phase: 'dragging', layer: object }} */
let paintLayerRowDrag = null;
/** Gap index (0..n) where the dragged layer would be inserted in the display list (layer rows + world row, with dragged row removed). */
let paintLayerDragInsertBefore = null;
/** Dragging the Physical world row: moves the physics divider (symmetric with layer grab handles). */
/** @type {null | { phase: 'pending', sx: number, sy: number } | { phase: 'dragging' }} */
let paintWorldDividerDrag = null;
/** While dragging world: 0..n layer slots above the divider (preview line). k = n - slot. */
let paintWorldDividerSlot = null;
/** Last layer row click for double-click rename: { index, t }. */
let layerRowLastClick = null;
/** DOM input while renaming a layer (fixed position over canvas). */
let layerRenameInputEl = null;
/** DOM input while renaming an in/out port object (fixed position over canvas, anchored to its world pos). */
let portRenameInputEl = null;
/** Active brush drag: { layerIndex, points: { x, y, alpha }[], hue, brushMode, brushSizeMul } or null. */
let brushStrokeActive = null;
/** Paint-only eraser (🥑): same sampling as brush; applies footprint using current brush mode + size. */
let paintEraseStrokeActive = null;
/** Horizontal drag from the size button: { startX, startMul } screen px → paintBrushSizeMul. */
let brushSizeScreenDrag = null;
/** hard = legacy line; soft = feathered width stack; oval = rotated capsule per segment; mypaint-* = real .myb brush dynamics. */
let paintBrushMode = 'hard';
/** pen = crisp/small/opaque; charcoal = soft/grainy/mid-transparent; blur = big/very soft/very translucent wash. Picked for max visual contrast against each other and 'hard'. */
const MYPAINT_PRESETS = {
    'mypaint-pen': { key: 'pen', file: 'classic/pen.myb' },
    'mypaint-charcoal': { key: 'charcoal', file: 'classic/charcoal.myb' },
    'mypaint-blur': { key: 'blur', file: 'classic/blur.myb' }
};
const MYPAINT_MODES = Object.keys(MYPAINT_PRESETS);
const PAINT_BRUSH_MODES = ['hard', 'soft', 'oval', ...MYPAINT_MODES];
function normalizeBrushMode(m) {
    return PAINT_BRUSH_MODES.includes(m) ? m : 'hard';
}
/** Loaded lazily from assets/mypaint-brushes; null entries render as 'hard' until loaded. */
const mypaintBrushes = { pen: null, charcoal: null, blur: null };
let mypaintBrushesLoadStarted = false;
function ensureMypaintBrushesLoading() {
    if (mypaintBrushesLoadStarted) return;
    mypaintBrushesLoadStarted = true;
    for (const { key, file } of Object.values(MYPAINT_PRESETS)) {
        MyPaintBrush.loadFromFile('../../assets/mypaint-brushes/brushes/' + file)
            .then(b => { mypaintBrushes[key] = b; })
            .catch(e => console.warn('Failed to load mypaint brush:', file, e));
    }
}
function getMypaintBrushForMode(mode) {
    const preset = MYPAINT_PRESETS[mode];
    return preset ? mypaintBrushes[preset.key] : null;
}
let paintBrushSizeMul = 1;
/** 1 = mouse / no pressure; pen uses PointerEvent.pressure as multiplier on brushParams.paintOpacity. */
let brushPointerPressureFactor = 1;
let brushPointerListenerInstalled = false;
let paintPulseTime = 0;

/** When draw-slide tool is active: sampled world positions along the current drag (null when not drawing). */
let slideWallPoints = null;
/** Min world distance between slide samples (just above createWallSegment's 0.1 min length). */
const SLIDE_WALL_SAMPLE_DIST = 0.12;

/** R-VAE realtime drums: include live cursor (currently recorded pointer) as an instrument. */
let rvaeIncludeLiveCursor = true;
/** R-VAE realtime drums: max number of concurrently held cursors that produce audio. */
let rvaeMaxCursors = 6;

/** Replay assist: when replay cursor press pointCast misses, grab nearest object in radius. Stay off — empty catcher / in-port pokes must not yoink a nearby value. */
const replayParams = { grabNearby: false };

const TOOL_BAR_LEFT = 20;
const TOOL_BAR_BUTTON_WIDTH = 32;
const TOOL_BAR_BUTTON_HEIGHT = 26;
const TOOL_BAR_GAP = 4;
/** Screen Y of the first toolbar row (tool icons). No title line above it in Eval World. */
const TOOL_BAR_TOP = 60;
const TOOLBAR_SECOND_ROW_GAP = 6;
const RECORD_BUTTON_DIAMETER = 22;
const UNDO_BUTTON_WIDTH = 32;
const UNDO_BUTTON_GAP_FROM_RECORD = 12;
const RECORDINGS_BUTTON_WIDTH = 78;
const RECORDINGS_BUTTON_GAP_FROM_UNDO = 12;
const GUIDE_BUTTON_WIDTH = 60;
const GUIDE_BUTTON_GAP_FROM_RECORDINGS = 12;
const CALIBRATE_BUTTON_WIDTH = 68;
const CALIBRATE_BUTTON_GAP = 10;
const LAYERS_MENU_BUTTON_WIDTH = 44;
const WORLD_EMBED_BUTTON_WIDTH = 32;
const WORLD_MAP_BUTTON_WIDTH = 32;
const WORLD_BUTTON_GAP = 4;
const WORLD_BUTTON_RIGHT_PAD = 8;
/** Pixels of ground left visible below the arrangement panel (so the ground wall is not hidden). */
const ARRANGEMENT_GROUND_MARGIN = 52;
/** Second row: paint brush, brush modes, size drag, paint eraser, layers (below main tools). */
const PAINT_BAR_GAP = 4;
const PAINT_BAR_MODE_BTN = 28;
const PAINT_BAR_BRUSH_W = 32;
const PAINT_BAR_ERASER_W = 32;
const PAINT_BAR_SIZE_BTN_W = 30;
const PAINT_BRUSH_SIZE_MUL_MIN = 0.35;
const PAINT_BRUSH_SIZE_MUL_MAX = 3.6;
const UNDO_STACK_MAX = 60;
/** Undo stack. Entries are either closure commands { undo: fn, redo?: fn } or legacy { type, ... } typed entries. */
let undoStack = [];
/** Redo stack: populated by performUndo so performRedo can re-apply the action. Cleared on any new action. */
let redoStack = [];
/** Recording toggle state for mouse recorder (true = record mouse events when enabled). */
let recordingEnabled = false;
// ── Symbol capture state ─────────────────────────────────────────────────────
/** When true, newly created objects/springs are added to captureGroupObjects/Springs. */
let _captureMode = false;
/** Objects tagged during the current capture session. */
let _captureGroupObjects = [];
/** Spring entries tagged during the current capture session. */
let _captureGroupSprings = [];
// ── Symbol spawn drag state ──────────────────────────────────────────────────
/** World position where the symbol-spawn drag started. */
let _symbolSpawnDragStart = null;
/** ID of the symbol currently selected for spawning. */
let _activeSymbolId = null;

// ── Handwrite tool state ─────────────────────────────────────────────────────
/** Completed strokes: [{pts:[{x,y,t}]}] in screen pixels. */
let _hwStrokes = [];
/** Points in the stroke currently being drawn (null when pen is up). */
let _hwCurrentPts = null;
/** performance.now() timestamp when the last stroke ended. */
let _hwLastEndMs = 0;

// ── FM Note tool state ────────────────────────────────────────────────────────
/** Currently selected FM preset name. */
let _fmPreset = 'electric_piano';
/** Map from key code → active noteId (multiple keys can be held). */
const _fmActiveNotes = new Map(); // keyCode → { noteId, startTime, freq }
/** Current octave offset (0 = base, 1 = one octave up, etc.). */
let _fmOctave = -2;
/** FM notes played during an active recording — baked into the audio buffer at commit time. */
let _fmNotesBuffer = [];
/** Composition: audio buffers triggered during a recording, to be mixed in at commit time. */
let _compositionAudioTriggers = []; // { audioBuffer, offset }
/** Composition: spawn events from triggered pedals waiting to fire live during recording. */
let _pendingOneShotSpawnEvents = []; // { ...event, absoluteTime }
/** Composition: one-shot cursor replays from triggered pedals (for live physics interaction). */
let _oneShotCursors = []; // { mouseEvents, startTotalTime, loopDuration, x, y, mouseHeld, prevMouseHeld, cursorState:{joint,draggedObject} }

// QWERTY piano layout — white keys on home row, black keys on top row
// C  D  E  F  G  A  B  C' D' E'
// a  s  d  f  g  h  j  k  l  ;
// C# D#    F# G# A#    C#'D#'
// w  e     t  y  u     o  p
const _FM_KEY_SEMITONE = {
    'KeyA': 0,  'KeyW': 1,  'KeyS': 2,  'KeyE': 3,  'KeyD': 4,
    'KeyF': 5,  'KeyT': 6,  'KeyG': 7,  'KeyY': 8,  'KeyH': 9,
    'KeyU': 10, 'KeyJ': 11, 'KeyK': 12, 'KeyO': 13, 'KeyL': 14,
    'KeyP': 15, 'Semicolon': 16,
};
// Base MIDI note: C4 = 60
const _FM_BASE_MIDI = 60;

// Striso-style isomorphic layout (Wicki-Hayden orientation):
//   right → +2 semitones (M2), up-right → +7 (P5), up-left → +5 (P4)
// Row ordering in this array: [0]=Q-row (top, highest), [1]=A-row, [2]=Z-row (bottom, lowest)
// KeyA plays C4 so the home row is centred around middle C.
const _FM_STRISO_ROWS = [
    ['KeyQ','KeyW','KeyE','KeyR','KeyT','KeyY','KeyU','KeyI','KeyO','KeyP'],
    ['KeyA','KeyS','KeyD','KeyF','KeyG','KeyH','KeyJ','KeyK','KeyL','Semicolon'],
    ['KeyZ','KeyX','KeyC','KeyV','KeyB','KeyN','KeyM','Comma','Period','Slash'],
];
const _FM_STRISO_KEY_SEMITONE = {};
// Musical rows: Z=0, A=1, Q=2.  Semitone from C4 = (musicalRow-1)*5 + col*2
for (let sr = 0; sr < 3; sr++) {
    const musRow = 2 - sr; // 0=Z,1=A,2=Q
    for (let c = 0; c < 10; c++)
        _FM_STRISO_KEY_SEMITONE[_FM_STRISO_ROWS[sr][c]] = (musRow - 1) * 5 + c * 2;
}
const _FM_STRISO_KEY_DISPLAY = {
    KeyQ:'Q',KeyW:'W',KeyE:'E',KeyR:'R',KeyT:'T',KeyY:'Y',KeyU:'U',KeyI:'I',KeyO:'O',KeyP:'P',
    KeyA:'A',KeyS:'S',KeyD:'D',KeyF:'F',KeyG:'G',KeyH:'H',KeyJ:'J',KeyK:'K',KeyL:'L',Semicolon:';',
    KeyZ:'Z',KeyX:'X',KeyC:'C',KeyV:'V',KeyB:'B',KeyN:'N',KeyM:'M',Comma:',',Period:'.',Slash:'/',
};
/** FM note keyboard settings (layout switch etc.). */
const _fmParams = { strisoLayout: true };
/** Whether the symbols panel (list) is open. */
let _symbolsPanelOpen = false;
/** Layout rects for the symbols panel (computed during render). */
let _symbolsPanelLayout = null;

/**
 * Snap a spawn dimension to a symbol's capture dimension when within threshold.
 * Threshold: 12% of original or 0.25 world units, whichever is larger.
 * Returns { value, snapped } so callers can show a visual indicator.
 */
function _snapSymbolDim(val, orig) {
    const threshold = Math.max(0.25, orig * 0.12);
    const snapped = Math.abs(val - orig) < threshold;
    return { value: snapped ? orig : val, snapped };
}

/** Drag state for editing a single slice line in the symbol editor. */
let _sliceEditDrag = null;
// { axis:'x'|'y', index:0|1, symId:string, startMouseWorld:vec2, startValue:number }

// ── Arrangement timeline panel ─────────────────────────────────────────────────
let _arrangementPanelOpen = true;
let _arrangementPanelLayout = null;
let _arrangementScrollBar = 0;  // leftmost visible bar (auto-tracks playhead)
let _arrangementDrag = null;
// { type:'create'|'move', idx, anchorBar, startBarAtDown, endBarAtDown, clickOffsetBars }

// ── Symbol library persistence (IndexedDB, see _idbGet/_idbPut above) ─────────
const SYMBOL_LIBRARY_KEY = 'symbolLibrary';

function saveSymbolLibrary() {
    _idbPut(SYMBOL_LIBRARY_KEY, symbolSystem.serializeSymbols())
        .catch(e => ewWarn('[EvalWorld] Failed to save symbol library:', e?.message));
}

async function loadSymbolLibrary() {
    try {
        const data = await _idbGet(SYMBOL_LIBRARY_KEY);
        if (data) {
            symbolSystem.deserializeSymbols(data);
            const syms = symbolSystem.getSymbols();
            if (!_activeSymbolId && syms.length) _activeSymbolId = syms[0].id;
        }
    } catch (e) {
        ewWarn('[EvalWorld] Failed to load symbol library:', e?.message);
    }
}
const TOOLS = [
    { id: 'poke', icon: '👆' },
    /** Drag to pan the camera — same math as the existing middle-mouse/two-finger pan, just on a left-click-drag tool so it's discoverable without a middle mouse button. */
    { id: 'pan', icon: '✋' },
    /** Like poke, but grabs a new value box cloned from an existing one; clone stays non-solid until 0.1s without overlaps. */
    { id: 'copy-grab', icon: '〃' },
    { id: 'erase', icon: '␡' },
    { id: 'pin', icon: '📌' },
    { id: 'home', icon: '🏠' },
    { id: 'no-poke', icon: '🚫👆', iconFont: '12px sans-serif' },
    { id: 'draw-wall', icon: '┃' },
    { id: 'draw-tunnel', icon: '┃┃' },
    { id: 'draw-slide', icon: '🛝' },
    { id: 'draw-lava', icon: '🔥' },
    { id: 'draw-spring', icon: '➿' },
    { id: 'draw-water-wheel', icon: '🎡' },
    { id: 'adjust', icon: '🎛️' },
    { id: 'move', icon: '↕️' },
    { id: 'symbol-spawn', icon: '⊞' },
    { id: 'handwrite', icon: '&' },
    { id: 'in-port', icon: '▷' },
    { id: 'out-port', icon: '◁' },
    /** Placed object, configured with a Google Sheet link; double-click to grab a table value from it. */
    { id: 'table-factory', icon: '📊' },
    /** Placed object, configured with real Pyret source; double-click to edit, drop a table-value object on it to run. */
    { id: 'pyret-code', icon: 'λ' },
];

const ADJUST_WHEEL_COUNT_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8, 16];
const MOVE_TOOL_HANDLE_RADIUS_WORLD = 0.22;

/** Hue in [0,1] for the poke trail. Updated automatically when a new recording starts; user can override via the color palette. */
let pokeTrailHue = 0;
/** Opacity for drawn poke / replay trail segments. */
const MOUSE_TRAIL_ALPHA = 0.55;

const TRAIL_PALETTE_COLS = 16;
const TRAIL_PALETTE_GAP = 2;
const TRAIL_PALETTE_HEIGHT = 14;
/** Gap between trail hue row and Pass (🏈) button. */
const PASS_BUTTON_BELOW_PALETTE_GAP = 4;
/** Gap between Pass button and dropdown panels (recordings / layers). */
const FLOATING_PANEL_BELOW_PASS_GAP = 4;

/** Top of the second tool row (pin / home / no-poke / water-wheel / adjust). */
function getRow2ToolbarTop(firstRowTop = TOOL_BAR_TOP) {
    return firstRowTop + TOOL_BAR_BUTTON_HEIGHT + TOOLBAR_SECOND_ROW_GAP;
}

function getPaintToolbarRowTop(firstRowTop = TOOL_BAR_TOP) {
    return getRow2ToolbarTop(firstRowTop) + TOOL_BAR_BUTTON_HEIGHT + TOOLBAR_SECOND_ROW_GAP;
}

function getSecondaryToolbarRowTop(firstRowTop = TOOL_BAR_TOP) {
    return getPaintToolbarRowTop(firstRowTop) + TOOL_BAR_BUTTON_HEIGHT + TOOLBAR_SECOND_ROW_GAP;
}

/**
 * @returns {{ id: string, left: number, top: number, width: number, height: number }[]}
 */
function getPaintBarLayout(firstRowTop = TOOL_BAR_TOP) {
    const top = getPaintToolbarRowTop(firstRowTop);
    const h = TOOL_BAR_BUTTON_HEIGHT;
    let x = TOOL_BAR_LEFT;
    const out = [];
    const add = (id, w) => {
        out.push({ id, left: x, top, width: w, height: h });
        x += w + PAINT_BAR_GAP;
    };
    add('paint-brush', PAINT_BAR_BRUSH_W);
    add('paint-mode-hard', PAINT_BAR_MODE_BTN);
    add('paint-mode-soft', PAINT_BAR_MODE_BTN);
    add('paint-mode-oval', PAINT_BAR_MODE_BTN);
    add('paint-mode-mypaint-pen', PAINT_BAR_MODE_BTN);
    add('paint-mode-mypaint-charcoal', PAINT_BAR_MODE_BTN);
    add('paint-mode-mypaint-blur', PAINT_BAR_MODE_BTN);
    add('paint-size', PAINT_BAR_SIZE_BTN_W);
    add('paint-eraser', PAINT_BAR_ERASER_W);
    add('paint-layers', LAYERS_MENU_BUTTON_WIDTH);
    add('fm-note', TOOL_BAR_BUTTON_WIDTH);
    return out;
}

/** Tools that live on row 2 (below the main row). */
const ROW2_TOOL_IDS = new Set(['pin', 'home', 'no-poke', 'draw-water-wheel', 'adjust', 'table-factory', 'pyret-code']);

function getToolBarRects(originY = TOOL_BAR_TOP) {
    const row2Top = getRow2ToolbarTop(originY);
    let x1 = TOOL_BAR_LEFT, x2 = TOOL_BAR_LEFT;
    return TOOLS.map(t => {
        const onRow2 = ROW2_TOOL_IDS.has(t.id);
        const left = onRow2 ? x2 : x1;
        const top  = onRow2 ? row2Top : originY;
        const rect = { id: t.id, left, top, width: TOOL_BAR_BUTTON_WIDTH, height: TOOL_BAR_BUTTON_HEIGHT };
        if (onRow2) x2 += TOOL_BAR_BUTTON_WIDTH + TOOL_BAR_GAP;
        else        x1 += TOOL_BAR_BUTTON_WIDTH + TOOL_BAR_GAP;
        return rect;
    });
}

function drawHardBrushIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const rad = rect.height * 0.28;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = '#121418';
    ctx.fill();
}

function drawSoftBrushIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = rect.height * 0.36;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(18,18,22,0.96)');
    g.addColorStop(0.38, 'rgba(48,50,58,0.42)');
    g.addColorStop(1, 'rgba(90,92,100,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
}

function drawOvalBrushIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4);
    ctx.beginPath();
    ctx.ellipse(0, 0, rect.height * 0.2, rect.height * 0.36, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#121418';
    ctx.fill();
    ctx.restore();
}

/** Crisp small dot + thin ring: real "pen" .myb brush is high-hardness, near-opaque. */
function drawMypaintPenIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, rect.height * 0.16, 0, Math.PI * 2);
    ctx.fillStyle = '#121418';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, rect.height * 0.3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(18,20,24,0.6)';
    ctx.lineWidth = 1;
    ctx.stroke();
}

/** Grainy scatter of low-alpha dabs: real "charcoal" .myb brush is low-hardness, translucent. */
function drawMypaintCharcoalIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = rect.height * 0.34;
    ctx.fillStyle = 'rgba(30,30,34,0.5)';
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed % 1000) / 1000; };
    for (let i = 0; i < 10; i++) {
        const a = rand() * Math.PI * 2;
        const d = rand() * r;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rect.height * 0.09, 0, Math.PI * 2);
        ctx.fill();
    }
}

/** Big, very soft, faint halo: real "blur" .myb brush is a wide, low-opacity wash — max contrast vs. pen. */
function drawMypaintBlurIcon(ctx, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = rect.height * 0.46;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(30,32,38,0.32)');
    g.addColorStop(0.6, 'rgba(30,32,38,0.18)');
    g.addColorStop(1, 'rgba(30,32,38,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
}

/** Draw a small spring-coil icon (horizontal coil) in the given rect. */
function drawSpringIcon(ctx, left, top, width, height) {
    const cx = left + width / 2;
    const cy = top + height / 2;
    const w = width * 0.7;
    const h = height * 0.22;
    const coils = 4;
    ctx.beginPath();
    ctx.moveTo(cx - w / 2, cy);
    for (let i = 0; i < coils; i++) {
        const x0 = cx - w / 2 + (i / coils) * w;
        const x1 = cx - w / 2 + ((i + 0.5) / coils) * w;
        const x2 = cx - w / 2 + ((i + 1) / coils) * w;
        const sign = i % 2 === 0 ? 1 : -1;
        ctx.quadraticCurveTo(x0 + (x1 - x0) * 0.5, cy + sign * h, x1, cy + sign * h);
        ctx.quadraticCurveTo(x1 + (x2 - x1) * 0.5, cy - sign * h, x2, cy);
    }
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
}

function getRecordButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    const verticalPad = (TOOL_BAR_BUTTON_HEIGHT - RECORD_BUTTON_DIAMETER) / 2;
    return {
        left: TOOL_BAR_LEFT,
        top: rowTop + verticalPad,
        width: RECORD_BUTTON_DIAMETER,
        height: RECORD_BUTTON_DIAMETER
    };
}

function getUndoButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const rec = getRecordButtonRect(firstRowTop);
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    return {
        left: rec.left + rec.width + UNDO_BUTTON_GAP_FROM_RECORD,
        top: rowTop,
        width: UNDO_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getRecordingsButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const undoRect = getUndoButtonRect(firstRowTop);
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    return {
        left: undoRect.left + undoRect.width + RECORDINGS_BUTTON_GAP_FROM_UNDO,
        top: rowTop,
        width: RECORDINGS_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getGuideButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const recordingsRect = getRecordingsButtonRect(firstRowTop);
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    return {
        left: recordingsRect.left + recordingsRect.width + GUIDE_BUTTON_GAP_FROM_RECORDINGS,
        top: rowTop,
        width: GUIDE_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getCalibrateButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const guideRect = getGuideButtonRect(firstRowTop);
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    return {
        left: guideRect.left + guideRect.width + CALIBRATE_BUTTON_GAP,
        top: rowTop,
        width: CALIBRATE_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getWorldEmbedButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const sw = LJS.mainCanvasSize.x;
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    const right = sw - WORLD_BUTTON_RIGHT_PAD;
    return {
        left: right - WORLD_MAP_BUTTON_WIDTH - WORLD_BUTTON_GAP - WORLD_EMBED_BUTTON_WIDTH,
        top: rowTop,
        width: WORLD_EMBED_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getWorldMapButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const sw = LJS.mainCanvasSize.x;
    const rowTop = getSecondaryToolbarRowTop(firstRowTop);
    const right = sw - WORLD_BUTTON_RIGHT_PAD;
    return {
        left: right - WORLD_MAP_BUTTON_WIDTH,
        top: rowTop,
        width: WORLD_MAP_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

function getLayersMenuButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const layout = getPaintBarLayout(firstRowTop);
    const r = layout.find(b => b.id === 'paint-layers');
    if (r) return r;
    return { left: TOOL_BAR_LEFT, top: getPaintToolbarRowTop(firstRowTop), width: LAYERS_MENU_BUTTON_WIDTH, height: TOOL_BAR_BUTTON_HEIGHT };
}

/** Trail color palette: row of hue swatches below the secondary toolbar row (record / undo / …). */
function getTrailColorPaletteRects(firstRowTop = TOOL_BAR_TOP) {
    const rowHeight = TOOL_BAR_BUTTON_HEIGHT;
    const paletteTop = getSecondaryToolbarRowTop(firstRowTop) + rowHeight + 4;
    const paletteWidth = TOOLS.length * (TOOL_BAR_BUTTON_WIDTH + TOOL_BAR_GAP) - TOOL_BAR_GAP;
    const totalGap = (TRAIL_PALETTE_COLS - 1) * TRAIL_PALETTE_GAP;
    const swatchW = (paletteWidth - totalGap) / TRAIL_PALETTE_COLS;
    const rects = [];
    for (let i = 0; i < TRAIL_PALETTE_COLS; i++) {
        rects.push({
            left: TOOL_BAR_LEFT + i * (swatchW + TRAIL_PALETTE_GAP),
            top: paletteTop,
            width: swatchW,
            height: TRAIL_PALETTE_HEIGHT,
            hue: i / Math.max(1, TRAIL_PALETTE_COLS)
        });
    }
    return rects;
}

/** Pass (🏈): below trail palette, left-aligned with tools. */
function getPassButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const pr = getTrailColorPaletteRects(firstRowTop);
    const top = pr[0].top + TRAIL_PALETTE_HEIGHT + PASS_BUTTON_BELOW_PALETTE_GAP;
    return {
        left: TOOL_BAR_LEFT,
        top,
        width: TOOL_BAR_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

const INSTANT_REPLAY_BUTTON_WIDTH = 56;
const INSTANT_REPLAY_BUTTON_GAP = 4;

/** Instant Replay (▶▶): right of Pass button, same row. */
function getInstantReplayButtonRect(firstRowTop = TOOL_BAR_TOP) {
    const p = getPassButtonRect(firstRowTop);
    return {
        left: p.left + p.width + INSTANT_REPLAY_BUTTON_GAP,
        top: p.top,
        width: INSTANT_REPLAY_BUTTON_WIDTH,
        height: TOOL_BAR_BUTTON_HEIGHT
    };
}

/** Top Y for recordings / layers panels so they sit below the Pass button. */
function getFloatingPanelTopBelowPassButton(firstRowTop = TOOL_BAR_TOP) {
    const r = getPassButtonRect(firstRowTop);
    return r.top + r.height + FLOATING_PANEL_BELOW_PASS_GAP;
}

/** Recordings menu open state (list + delete buttons). */
let recordingsMenuOpen = false;

/** Recordings panel layout: { panelRect, deleteRects[], timelineRects[], clipRects[], rowHit?, recordingCount }. Filled when menu is open. */
let recordingsPanelLayout = null;

/**
 * Drag state for Recordings panel (phase scrub, trim, or rescale).
 * mode: 'phase' | 'trimL' | 'trimR' | 'rescaleL' | 'rescaleR'
 * @type {{ mode: string, index: number, grabX: number, timelineWidth: number, barDuration: number, initialPhaseOffset?: number, lastPedalResyncMs?: number, sourceDuration?: number, initialTrimStart?: number, initialTrimEnd?: number, initialLoop?: number, timelineLeft?: number } | null}
 */
let recordingsTimelineDrag = null;
/** Active drag on a recordings-panel knob control: { knob, barRecord, pedalId, grabY, initialNorm } */
let _fxKnobDrag = null;

/** Min interval between pedal buffer restarts while scrubbing phase (avoid 60fps restarts). */
const _RECORDINGS_SCRUB_PEDAL_RESYNC_MS = 72;
const _RECORDINGS_MIN_LOOP_SEC = 0.05;
const _RECORDINGS_MIN_CONTENT_SEC = 0.03;
/** Max bins when downsampling buffer for waveform drawing inside the clip. */
const _RECORDINGS_WAVE_MAX_BINS = 256;

function _pedalIdForRecordingIndex(idx) {
    const p = looperSystem.getPedals().find(pp => pp.recordingIndex === idx && pp.state !== 'empty');
    return p ? p.id : null;
}

// ── Recordings-panel knob definitions and helpers ─────────────────────────────

const RECORDING_KNOB_DEFS = [
    { id: 'vol',      label: 'VOL',  min: 0,    max: 2,     def: 1,     log: false },
    { id: 'rev',      label: 'REV',  toggle: true },
    { id: 'lpf-freq', label: 'FRQ',  min: 80,   max: 20000, def: 800,   log: true,  group: 'lpf' },
    { id: 'lpf-q',    label: 'Q',    min: 0.5,  max: 8,     def: 2.0,   log: false, group: 'lpf' },
    { id: 'dly-wet',  label: 'WET',  min: 0,    max: 1,     def: 0,     log: false, group: 'dly' },
    { id: 'dly-time', label: 'T',    min: 0.05, max: 1.0,   def: 0.375, log: false, group: 'dly' },
    { id: 'rvb-wet',  label: 'RVB',  min: 0,    max: 1,     def: 0,     log: false },
];

function _knobNorm(knob, value) {
    if (knob.log) return Math.log(value / knob.min) / Math.log(knob.max / knob.min);
    return (value - knob.min) / (knob.max - knob.min);
}
function _knobDenorm(knob, norm) {
    const n = Math.max(0, Math.min(1, norm));
    if (knob.log) return knob.min * Math.pow(knob.max / knob.min, n);
    return knob.min + n * (knob.max - knob.min);
}
function _knobGetValue(knob, barRecord, pedalId) {
    if (knob.toggle) {
        if (knob.id === 'rev') return pedalId != null ? pedalAudio.isReversed(pedalId) : false;
        return false;
    }
    if (knob.id === 'vol') return barRecord?.volume ?? 1;
    const fx = pedalId != null ? pedalAudio.getEffects(pedalId) : null;
    if (knob.id === 'lpf-freq') return fx?.filter?.frequency ?? 800;
    if (knob.id === 'lpf-q')    return fx?.filter?.q ?? 2;
    if (knob.id === 'dly-wet')  return fx?.delay?.wet ?? 0;
    if (knob.id === 'dly-time') return fx?.delay?.time ?? 0.375;
    if (knob.id === 'rvb-wet')  return fx?.reverb?.wet ?? 0;
    return knob.def ?? 0;
}
function _knobSetValue(knob, barRecord, pedalId, value) {
    if (knob.toggle) return; // toggles handled on click
    const v = Math.max(knob.min, Math.min(knob.max, value));
    if (knob.id === 'vol') {
        if (barRecord) barRecord.volume = v;
        if (pedalId != null) pedalAudio.setGain(pedalId, v);
    } else if (pedalId != null) {
        if (knob.id === 'lpf-freq') {
            pedalAudio.setEffects(pedalId, { enabled: true, filter: { enabled: true, frequency: v } });
        } else if (knob.id === 'lpf-q') {
            pedalAudio.setEffects(pedalId, { filter: { q: v } });
        } else if (knob.id === 'dly-wet') {
            pedalAudio.setEffects(pedalId, { enabled: v > 0, delay: { enabled: v > 0, wet: v } });
        } else if (knob.id === 'dly-time') {
            pedalAudio.setEffects(pedalId, { delay: { time: v } });
        } else if (knob.id === 'rvb-wet') {
            pedalAudio.setEffects(pedalId, { enabled: v > 0, reverb: { enabled: v > 0, wet: v } });
        }
    }
}
function _knobValueLabel(knob, value) {
    if (knob.id === 'vol')      return `${Math.round(value * 100)}%`;
    if (knob.id === 'lpf-freq') return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : `${Math.round(value)}`;
    if (knob.id === 'lpf-q')    return value.toFixed(1);
    if (knob.id === 'dly-wet' || knob.id === 'rvb-wet') return `${Math.round(value * 100)}%`;
    if (knob.id === 'dly-time') return `${Math.round(value * 1000)}`;
    return value.toFixed(2);
}
/** Pixels to drag for full min→max sweep. */
const _KNOB_DRAG_PX = 120;

export function updateFxKnobDrag(screenY) {
    if (!_fxKnobDrag) return;
    const { knob, barRecord, pedalId, grabY, initialNorm } = _fxKnobDrag;
    if (knob.toggle) return;
    const dnorm = -(screenY - grabY) / _KNOB_DRAG_PX;
    _knobSetValue(knob, barRecord, pedalId, _knobDenorm(knob, initialNorm + dnorm));
}

export function endFxKnobDrag() { _fxKnobDrag = null; }

/** Mix two AudioBuffers together (sum), zero-padding the shorter one. Returns a new buffer. */
function _mixAudioBuffers(a, b, ctx) {
    if (!a) return b;
    if (!b) return a;
    const ch = Math.max(a.numberOfChannels, b.numberOfChannels);
    const len = Math.max(a.length, b.length);
    const sr = a.sampleRate;
    const out = ctx.createBuffer(ch, len, sr);
    for (let c = 0; c < ch; c++) {
        const dest = out.getChannelData(c);
        const srcA = c < a.numberOfChannels ? a.getChannelData(c) : null;
        const srcB = c < b.numberOfChannels ? b.getChannelData(c) : null;
        for (let i = 0; i < len; i++) {
            dest[i] = (srcA && i < srcA.length ? srcA[i] : 0) + (srcB && i < srcB.length ? srcB[i] : 0);
        }
    }
    return out;
}

/** Mix `insert` into `base` starting at `offsetSeconds`, clamped to base length. */
function _mixAudioBufferAtOffset(base, insert, offsetSeconds, ctx) {
    if (!base) return insert;
    if (!insert) return base;
    const sr = base.sampleRate;
    const ch = Math.max(base.numberOfChannels, insert.numberOfChannels);
    const offsetSamples = Math.max(0, Math.floor(offsetSeconds * sr));
    // Output length: keep base length (don't extend — composition must fit in loop)
    const len = base.length;
    const out = ctx.createBuffer(ch, len, sr);
    for (let c = 0; c < ch; c++) {
        const dest = out.getChannelData(c);
        const srcA = c < base.numberOfChannels ? base.getChannelData(c) : null;
        const srcB = c < insert.numberOfChannels ? insert.getChannelData(c) : null;
        for (let i = 0; i < len; i++) {
            const a = srcA ? srcA[i] : 0;
            const bIdx = i - offsetSamples;
            const b = (srcB && bIdx >= 0 && bIdx < srcB.length) ? srcB[bIdx] : 0;
            dest[i] = a + b;
        }
    }
    return out;
}

// ── Module audio pre-render + granular playback ───────────────────────────────

/** Extract fm-note events from a snapshot's recordings with absolute timing applied. */
function _collectSnapshotFmNotes(snapshot) {
    const out = [];
    for (const r of snapshot?.recordings?.allRecordings || []) {
        const ld = (typeof r.loopDuration === 'number' && r.loopDuration > 0) ? r.loopDuration : null;
        let st = typeof r.startTotalTime === 'number' ? r.startTotalTime : 0;
        if (st !== 0 && ld !== null) st = ((st % ld) + ld) % ld; else if (ld === null) st = 0;
        st += (r.phaseOffset || 0);
        for (const e of r.spawnEvents || []) {
            if (e.kind === 'fm-note') out.push({ ...e, t: st + (e.timestamp ?? 0) });
        }
    }
    return out;
}

/** Full simulated duration of a module level (same formula as _startModuleEval). */
function _snapshotMaxDuration(snapshot) {
    return (snapshot?.recordings?.allRecordings || []).reduce((m, r) => {
        const ld = r.loopDuration || 0;
        const ld0 = (typeof r.loopDuration === 'number' && r.loopDuration > 0) ? r.loopDuration : null;
        let st = typeof r.startTotalTime === 'number' ? r.startTotalTime : 0;
        if (st !== 0 && ld0 !== null) st = ((st % ld0) + ld0) % ld0; else if (ld0 === null) st = 0;
        return Math.max(m, st + (r.phaseOffset || 0) + ld);
    }, 0.5);
}

/**
 * Pre-render a module level's inner audio into an AudioBuffer for granular playback.
 * Result is cached on level._evalPedalBuffer / level._evalMaxDuration.
 * Safe to call at any time; updates the cache async.
 */
/**
 * Decode and cache a level's pedal audio into level._evalPedalBuffer.
 * Called once at load/save — pedal audio never changes with inputs so there's no
 * reason to re-decode it on every eval trigger.
 */
async function _buildLevelEvalAudio(level) {
    if (!level?.snapshot) return;
    const allRecs = level.snapshot.recordings?.allRecordings || [];
    if (!allRecs.length) { level._evalPedalBuffer = null; return; }

    const maxDur = _snapshotMaxDuration(level.snapshot);
    level._evalMaxDuration = maxDur;

    const pedalData = level.snapshot.pedalAudioData;
    if (!pedalData || !Object.keys(pedalData).length) { level._evalPedalBuffer = null; return; }

    const ctx = pedalAudio.getAudioContext();
    if (!ctx) return;
    let buf = ctx.createBuffer(2, Math.ceil(maxDur * ctx.sampleRate), ctx.sampleRate);
    for (const [idStr, info] of Object.entries(pedalData)) {
        if (!info.dataUrl) continue;
        try {
            const ab = await (await fetch(info.dataUrl)).arrayBuffer();
            const pedBuf = await ctx.decodeAudioData(ab);
            const pedal = (level.snapshot.looperState?.pedals || []).find(p => p.id === Number(idStr));
            const rec = (typeof pedal?.recordingIndex === 'number') ? allRecs[pedal.recordingIndex] : null;
            let st = typeof rec?.startTotalTime === 'number' ? rec.startTotalTime : 0;
            const ld0 = (rec && typeof rec.loopDuration === 'number' && rec.loopDuration > 0) ? rec.loopDuration : null;
            if (st !== 0 && ld0 !== null) st = ((st % ld0) + ld0) % ld0;
            buf = _mixAudioBufferAtOffset(buf, pedBuf, st + (rec?.phaseOffset || 0), ctx);
        } catch (_) {}
    }
    level._evalPedalBuffer = buf;
}

/**
 * Render FM notes captured during a headless eval, mix with the pre-decoded pedal buffer,
 * and play the result immediately. The sound reflects actual inputs since the FM notes come
 * from what fired during this specific eval run, not a static pre-record.
 */
async function _renderAndPlayEvalAudio(level, fmCaptures, srcDuration) {
    if (!level) return;
    const maxDur = srcDuration || level._evalMaxDuration || _snapshotMaxDuration(level.snapshot);
    const ctx = pedalAudio.getAudioContext();
    if (!ctx) return;

    const fmBuf = fmCaptures.length ? await fmSynth.renderToBuffer(fmCaptures, maxDur, ctx.sampleRate) : null;
    const mixed = _mixAudioBuffers(level._evalPedalBuffer || null, fmBuf, ctx);
    if (mixed) _playGranularCompressed(mixed, maxDur, ctx);
}

/**
 * Play an AudioBuffer time-compressed using granular synthesis (pitch-preserving).
 * Scans through srcDuration worth of audio and plays it in targetDuration seconds.
 */
function _playGranularCompressed(buf, srcDuration, ctx) {
    if (!buf || !ctx || srcDuration <= 0) return;
    const targetDur = Math.min(Math.max(srcDuration * 0.12, 0.4), 1.8);
    const grainDur = 0.04;
    const dstHop = grainDur * 0.5;
    const srcHop = (srcDuration / targetDur) * dstHop;
    const now = ctx.currentTime + 0.015;
    const masterOut = pedalAudio.getMasterOutput(ctx);

    // Single envelope gain node: sustain then fade out at the end
    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.55, now);
    envGain.gain.setValueAtTime(0.55, now + targetDur * 0.82);
    envGain.gain.linearRampToValueAtTime(0, now + targetDur + grainDur);
    envGain.connect(masterOut);

    for (let i = 0; ; i++) {
        const dstTime = now + i * dstHop;
        if (dstTime > now + targetDur + grainDur) break;
        const srcOffset = (i * srcHop) % srcDuration;
        const grainGain = ctx.createGain();
        grainGain.connect(envGain);
        grainGain.gain.setValueAtTime(0, dstTime);
        grainGain.gain.linearRampToValueAtTime(1, dstTime + grainDur * 0.5);
        grainGain.gain.linearRampToValueAtTime(0, dstTime + grainDur);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(grainGain);
        src.start(dstTime, srcOffset, grainDur);
    }
}

function _clampBarRecordTrim(barRecord) {
    const S = (typeof barRecord.sourceDuration === 'number' && barRecord.sourceDuration > 0)
        ? barRecord.sourceDuration
        : Math.max(_RECORDINGS_MIN_CONTENT_SEC, barRecord.loopDuration || 0.1);
    let ts = Math.max(0, barRecord.trimStart ?? 0);
    let te = Math.max(0, barRecord.trimEnd ?? 0);
    const maxPair = Math.max(0, S - _RECORDINGS_MIN_CONTENT_SEC);
    if (ts + te > maxPair) {
        const sum = ts + te;
        const f = sum > 0 ? maxPair / sum : 0;
        ts *= f;
        te *= f;
    }
    barRecord.trimStart = ts;
    barRecord.trimEnd = te;
}

/** Interpolate peak sample at buffer time `tSec` from a uniform peak array covering 0..bufDur. */
function _wavePeakAtBufferTime(peaks, bufDur, tSec) {
    if (!peaks || peaks.length === 0 || !(bufDur > 0)) return 0;
    const t = Math.max(0, Math.min(bufDur, tSec));
    if (peaks.length === 1) return peaks[0];
    const f = (t / bufDur) * (peaks.length - 1);
    const i = Math.floor(f);
    const j = Math.min(peaks.length - 1, i + 1);
    const a = f - i;
    return peaks[i] * (1 - a) + peaks[j] * a;
}

function _recordingLoopDurSec(barRecord) {
    const bd = Math.max(0.01, musicTiming.getBarDuration());
    if (typeof barRecord?.loopDuration === 'number' && barRecord.loopDuration > 0) return Math.max(barRecord.loopDuration, 0.03);
    return bd;
}

function _beginRecordingsTimelinePhaseScrub(barRecord) {
    if ('_savedGetPhaseForTimelineScrub' in barRecord) return;
    barRecord._savedGetPhaseForTimelineScrub = typeof barRecord.getPhase === 'function' ? barRecord.getPhase : null;
    barRecord.getPhase = () => {
        const ld = _recordingLoopDurSec(barRecord);
        const st = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
        const eff = st + (barRecord.phaseOffset || 0);
        const t = musicTiming.getTotalTime() - eff;
        let m = t % ld;
        m += m < 0 ? ld : 0;
        return m;
    };
}

function _restoreRecordingsTimelinePhaseScrub(barRecord) {
    if (!barRecord || !('_savedGetPhaseForTimelineScrub' in barRecord)) return;
    const s = barRecord._savedGetPhaseForTimelineScrub;
    if (typeof s === 'function') barRecord.getPhase = s;
    else delete barRecord.getPhase;
    delete barRecord._savedGetPhaseForTimelineScrub;
}

/**
 * Resync looper audio phase to barRecord.phaseOffset (+ clock). Optionally rebind getPhase.
 * While scrubbing, call with wireGetPhase:false and throttle via force:false.
 */
function _resyncLooperPlaybackForRecordingIndex(idx, barRecord, opts) {
    const force = opts?.force ?? false;
    const wireGetPhase = opts?.wireGetPhase ?? false;
    const drag = recordingsTimelineDrag;
    if (!force && drag?.index === idx) {
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        if (now - (drag.lastPedalResyncMs ?? 0) < _RECORDINGS_SCRUB_PEDAL_RESYNC_MS) return;
        drag.lastPedalResyncMs = now;
    }
    const pedal = looperSystem.getPedals().find(p => p.recordingIndex === idx);
    if (!pedal || (pedal.state !== 'playing' && pedal.state !== 'muted')) return;
    if (!pedalAudio.hasAudio(pedal.id)) return;
    const ld = _recordingLoopDurSec(barRecord);
    const st = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
    const effectiveSt = st + (barRecord.phaseOffset || 0);
    let visualPhase = (musicTiming.getTotalTime() - effectiveSt) % ld;
    visualPhase += visualPhase < 0 ? ld : 0;
    pedalAudio.startPlayback(pedal.id, ld, visualPhase, {
        trimStart: barRecord.trimStart ?? 0,
        trimEnd: barRecord.trimEnd ?? 0,
        gameSpeed
    });
    if (typeof barRecord.volume === 'number') pedalAudio.setGain(pedal.id, barRecord.volume);
    pedalAudio.setMuted(pedal.id, pedal.state === 'muted');
    if (wireGetPhase) barRecord.getPhase = () => pedalAudio.getPhase(pedal.id);
}

/**
 * Split recording at index `idx` at its current playhead phase position.
 * Part 1: [0, splitPhase), Part 2: [splitPhase, loopDuration).
 * Both parts keep the same startTotalTime; Part 2's startTotalTime is offset forward by splitPhase.
 */
function _splitRecordingAtPlayhead(idx) {
    const state = mouseRecorderSystem.getState();
    if (idx < 0 || idx >= state.allRecordings.length) return;
    const rec = state.allRecordings[idx];
    const ld = (typeof rec.loopDuration === 'number' && rec.loopDuration > 0) ? rec.loopDuration : musicTiming.getBarDuration();
    const st = typeof rec.startTotalTime === 'number' ? rec.startTotalTime : 0;
    const effectiveSt = st + (rec.phaseOffset || 0);
    const totalTime = musicTiming.getTotalTime();
    let splitPhase = (totalTime - effectiveSt) % ld;
    splitPhase = ((splitPhase % ld) + ld) % ld;

    if (splitPhase < 0.05 || splitPhase > ld - 0.05) return; // too close to edge — no-op

    const mouseEvents = rec.mouseEvents || [];
    const spawnEvents = rec.spawnEvents || [];

    const part1Mouse = mouseEvents.filter(e => (e.timestamp ?? 0) < splitPhase).map(e => ({ ...e }));
    const part2Mouse = mouseEvents.filter(e => (e.timestamp ?? 0) >= splitPhase).map(e => ({ ...e, timestamp: (e.timestamp ?? 0) - splitPhase }));
    const part1Spawn = spawnEvents.filter(e => (e.timestamp ?? 0) < splitPhase).map(e => ({ ...e }));
    const part2Spawn = spawnEvents.filter(e => (e.timestamp ?? 0) >= splitPhase).map(e => ({ ...e, timestamp: (e.timestamp ?? 0) - splitPhase }));

    // If part2Mouse ends with mouse held down (no isReleased), insert a synthetic release at end
    const part2Held = part2Mouse.some(e => e.isPressed) && !part2Mouse.some(e => e.isReleased);
    if (part2Held && part2Mouse.length > 0) {
        const lastE = part2Mouse[part2Mouse.length - 1];
        part2Mouse.push({ ...lastE, isPressed: false, isReleased: true, timestamp: ld - splitPhase - 0.001 });
    }

    const part1 = {
        ...mouseRecorderSystem.clonePersistedBarRecord(rec),
        mouseEvents: part1Mouse,
        spawnEvents: part1Spawn,
        loopDuration: splitPhase,
        sourceDuration: splitPhase,
        startTotalTime: rec.startTotalTime,
        phaseOffset: rec.phaseOffset || 0,
    };
    const part2 = {
        ...mouseRecorderSystem.clonePersistedBarRecord(rec),
        mouseEvents: part2Mouse,
        spawnEvents: part2Spawn,
        loopDuration: ld - splitPhase,
        sourceDuration: ld - splitPhase,
        startTotalTime: (rec.startTotalTime ?? 0) + splitPhase,
        phaseOffset: 0,
    };

    // Replace the original recording with part1, then insert part2 right after
    state.allRecordings.splice(idx, 1, part1, part2);
    mouseRecorderSystem.rebuildReplayState();
    _normalizeRecordingStartTimes();
    saveSnapshot();
}

function pointInRect(x, y, rect) {
    return x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
}

/** Returns true if (screenX, screenY) is inside the Record button circle. */
function pointInRecordButton(screenX, screenY) {
    const rect = getRecordButtonRect(TOOL_BAR_TOP);
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = RECORD_BUTTON_DIAMETER / 2;
    const dx = screenX - cx;
    const dy = screenY - cy;
    return dx * dx + dy * dy <= r * r;
}

export function getGameSpeed() {
    return _isPaused ? 0 : gameSpeed;
}

export function togglePause() {
    _isPaused = !_isPaused;
}

export function unpause() {
    _isPaused = false;
}

export function setPaused(paused) {
    _isPaused = !!paused;
}

export function isPaused() {
    return _isPaused;
}

export function getGrabNull() {
    return pokeParams.grabNull;
}

export function getUseLaunchVelocityFromHistory() {
    return pokeParams.useLaunchVelocityFromHistory;
}

export function getLaunchVelocityMultiplier() {
    return pokeParams.launchVelocityMultiplier;
}

export function getMouseJointStrength() {
    return pokeParams.mouseJointStrength;
}

export function getMouseJointDampingRatio() {
    return pokeParams.mouseJointDampingRatio;
}

export function getDragLinearDamping() {
    return pokeParams.dragLinearDamping;
}

export function getPokeWetted() { return _pokeWetted; }
export function setPokeWetted(v) { _pokeWetted = !!v; }

export function getReplayGrabNearby() {
    return replayParams.grabNearby;
}

export function setReplayGrabNearby(v) {
    replayParams.grabNearby = !!v;
}

export function getCursorTool() {
    return cursorTool;
}

/** Poke and copy-grab (〃) share grab semantics, recording, and trail capture. */
export function isPokeLikeGrabTool() {
    return cursorTool === 'poke' || cursorTool === 'copy-grab';
}

export function setCursorTool(tool) {
    const mainTool = TOOLS.some(t => t.id === tool);
    const paintTool = tool === 'brush' || tool === 'paint-erase' || tool === 'fm-note';
    if (!mainTool && !paintTool) return;
    if (tool !== 'poke') _pokeWetted = false;
    if (cursorTool === 'fm-note' && tool !== 'fm-note') endAllFmNotes();
    if (tool !== 'draw-spring') { cancelSpringTensionDrag(); drawSpringStart = null; drawSpringStartObject = null; }
    if (tool !== 'draw-slide') slideWallPoints = null;
    if (tool !== 'draw-water-wheel') waterWheelDragStart = null;
    if (tool !== 'brush') {
        teardownBrushStrokeLiveBake(brushStrokeActive);
        brushStrokeActive = null;
    }
    if (tool !== 'paint-erase') paintEraseStrokeActive = null;
    if (tool !== 'adjust') {
        adjustWheelTarget = null;
        adjustWheelPanelLayout = null;
        adjustWheelActiveDrag = null;
    }
    if (tool !== 'move') moveToolDrag = null;
    if (tool !== 'handwrite') { _hwStrokes = []; _hwCurrentPts = null; }
    cursorTool = tool;
}

/** True while a draw-slide drag is in progress (press on world, not yet released). */
export function isSlideWallStrokeActive() {
    return slideWallPoints != null && slideWallPoints.length > 0;
}

/** Start a slide-wall stroke at world position (call on left press with draw-slide tool). */
export function beginSlideWallStroke(worldPos) {
    if (!worldPos) return;
    slideWallPoints = [vec2(worldPos.x, worldPos.y)];
}

/** Add a world point to the slide stroke when the cursor moves far enough from the last sample. */
export function extendSlideWallStroke(worldPos) {
    if (!slideWallPoints || slideWallPoints.length === 0 || !worldPos) return;
    const last = slideWallPoints[slideWallPoints.length - 1];
    if (last.distance(worldPos) < SLIDE_WALL_SAMPLE_DIST) return;
    slideWallPoints.push(vec2(worldPos.x, worldPos.y));
}

/**
 * Finish the slide stroke: build short wall segments along the path, one undo step for the whole stroke.
 * @param {Object} gameWorld
 * @param {Vector2} releasePos - world position at mouse up
 */
export function finishSlideWallStroke(gameWorld, releasePos) {
    if (!slideWallPoints || slideWallPoints.length === 0) {
        slideWallPoints = null;
        return;
    }
    const pts = slideWallPoints.slice();
    slideWallPoints = null;
    if (releasePos && pts.length > 0) {
        const last = pts[pts.length - 1];
        if (last.distance(releasePos) > 0.02) {
            pts.push(vec2(releasePos.x, releasePos.y));
        }
    }
    if (pts.length < 2 || !w?.gameWorld || gameWorld !== w.gameWorld) return;
    const walls = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const seg = createWallSegment(pts[i], pts[i + 1], gameWorld, true);
        if (seg) walls.push(seg);
    }
    if (walls.length > 0) pushUndo({ type: 'slide-walls', walls });
}

export function getDrawSpringStart() {
    return drawSpringStart;
}

export function setDrawSpringStart(worldPos) {
    drawSpringStart = worldPos ? vec2(worldPos.x, worldPos.y) : null;
}

export function getDrawSpringStartObject() {
    return drawSpringStartObject;
}

export function setDrawSpringStartObject(obj) {
    drawSpringStartObject = obj || null;
}

export function isRecordingEnabled() {
    return recordingEnabled;
}

const CLIP_FPS = 8;
const CLIP_MAX_SECONDS = 6;
const CLIP_W = 192;
const CLIP_H = 108;
let clipRecording = false;
let clipFrames = [];
let clipAcc = 0;
let lastClip = null;
let _clipPipImg = null;

export function isClipRecording() { return clipRecording; }
export function getLastClip() { return lastClip ? { frames: lastClip.frames.slice(), fps: lastClip.fps } : null; }

export function captureEvalWorldFrame({ width, height, mime = 'image/jpeg', quality = 0.72 } = {}) {
    try {
        const mainCanvas = LJS.mainCanvas;
        if (!mainCanvas || typeof document === 'undefined') return null;
        const srcW = mainCanvas.width;
        const srcH = mainCanvas.height;
        if (!srcW || !srcH) return null;
        const tmp = document.createElement('canvas');
        tmp.width = srcW;
        tmp.height = srcH;
        const tctx = tmp.getContext('2d');
        if (!tctx) return null;
        try {
            if (LJS.canvasClearColor && typeof LJS.canvasClearColor.toString === 'function') {
                tctx.fillStyle = LJS.canvasClearColor.toString();
                tctx.fillRect(0, 0, srcW, srcH);
            }
        } catch (_) {}
        if (LJS.glEnable && typeof LJS.glCopyToContext === 'function') {
            try { LJS.glCopyToContext(tctx); } catch (_) {}
        }
        try { tctx.drawImage(mainCanvas, 0, 0); } catch (_) {}
        const outW = width || srcW;
        const outH = height || srcH;
        const scale = Math.min(outW / srcW, outH / srcH);
        const dw = Math.max(1, Math.round(srcW * scale));
        const dh = Math.max(1, Math.round(srcH * scale));
        const c = document.createElement('canvas');
        c.width = dw;
        c.height = dh;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#0a0c12';
        ctx.fillRect(0, 0, dw, dh);
        ctx.drawImage(tmp, 0, 0, dw, dh);
        if (mime === 'image/png') return c.toDataURL('image/png');
        try { return c.toDataURL('image/webp', quality); } catch (_) {}
        try { return c.toDataURL('image/jpeg', quality); } catch (_) {}
        return c.toDataURL('image/png');
    } catch (_) {
        return null;
    }
}

function captureClipFrame() {
    return captureEvalWorldFrame({ width: CLIP_W, height: CLIP_H, mime: 'image/webp', quality: 0.5 });
}

export function spawnClipAt(pos, frames, fps, gameWorld) {
    if (!gameWorld || !frames?.length) return null;
    const obj = new LogicalClipObject(pos || vec2(20, 12), vec2(3.2, 1.8), frames, fps || CLIP_FPS);
    return _registerSpawnedObject(obj, gameWorld, 'clip', null);
}

export function spawnLastClipAtCursor() {
    if (!lastClip?.frames?.length || !w?.gameWorld) return null;
    const pos = LJS.mousePos || vec2(20, 12);
    return spawnClipAt(pos, lastClip.frames, lastClip.fps, w.gameWorld);
}

function stopClipRecording() {
    if (!clipRecording && !clipFrames.length) return;
    clipRecording = false;
    const frames = clipFrames.slice();
    clipFrames = [];
    clipAcc = 0;
    if (!frames.length) return;
    lastClip = { frames, fps: CLIP_FPS };
    if (w?.gameWorld) {
        const cam = LJS.cameraPos || vec2(20, 12);
        spawnClipAt(vec2(cam.x + 4, cam.y + 3), frames, CLIP_FPS, w.gameWorld);
    }
}

export function toggleClipRecording() {
    if (clipRecording) {
        stopClipRecording();
        return false;
    }
    clipRecording = true;
    clipFrames = [];
    clipAcc = 0;
    return true;
}

/** Enter the Project 01 demo Place (all gate modules on one floor). */
export function enterNand2TetrisDemo() {
    const level = _findLevelByName(DEMO_PLACE_NAME);
    if (!level) { reportEvalError('Project 01 demo Place is not installed.'); return null; }
    return enterPlace(level.id);
}

export function findPlaceIdByName(name) {
    const level = _findLevelByName(name);
    return level ? level.id : null;
}

export function rebuildNandChipPlace(chipName) {
    return rebuildChipPlace(_world, chipName);
}

export function getLooperRecordingStartTotalTime() {
    return _looperRecordingStartTotalTime;
}

export function toggleRecordingEnabled() {
    recordingEnabled = !recordingEnabled;
}

/** Returns the tool id if the given screen position is over a tool bar button, else null. */
export function getToolAtScreenPos(screenX, screenY) {
    for (const r of getToolBarRects(TOOL_BAR_TOP)) {
        if (pointInRect(screenX, screenY, r))
            return r.id;
    }
    return null;
}

/** Call when pointer is pressed on a tool button; returns true if click was consumed. */
export function tryActivateToolAtScreenPos(screenX, screenY) {
    const tool = getToolAtScreenPos(screenX, screenY);
    if (tool) {
        // Symbol-spawn button toggles the dedicated Symbol Editor panel (like recordings button toggles its panel)
        if (tool === 'symbol-spawn') {
            _symbolsPanelOpen = !_symbolsPanelOpen;
            _symbolsPanelLayout = null;
        }
        setCursorTool(tool);
        return true;
    }
    return false;
}

/** Paint toolbar (row 2): brush, mode, size drag, 🥑 eraser, fm-note — not layers (handled by tryPaintLayersMenuAtScreenPos). */
export function tryEvalPaintBarPress(screenX, screenY) {
    for (const r of getPaintBarLayout(TOOL_BAR_TOP)) {
        if (r.id === 'paint-layers') continue;
        if (!pointInRect(screenX, screenY, r)) continue;
        if (r.id === 'paint-brush') {
            setCursorTool('brush');
            return true;
        }
        if (r.id === 'paint-mode-hard') {
            paintBrushMode = 'hard';
            return true;
        }
        if (r.id === 'paint-mode-soft') {
            paintBrushMode = 'soft';
            return true;
        }
        if (r.id === 'paint-mode-oval') {
            paintBrushMode = 'oval';
            return true;
        }
        if (r.id === 'paint-mode-mypaint-pen') {
            paintBrushMode = 'mypaint-pen';
            return true;
        }
        if (r.id === 'paint-mode-mypaint-charcoal') {
            paintBrushMode = 'mypaint-charcoal';
            return true;
        }
        if (r.id === 'paint-mode-mypaint-blur') {
            paintBrushMode = 'mypaint-blur';
            return true;
        }
        if (r.id === 'paint-size') {
            brushSizeScreenDrag = { startX: screenX, startMul: paintBrushSizeMul };
            return true;
        }
        if (r.id === 'paint-eraser') {
            setCursorTool('paint-erase');
            return true;
        }
        if (r.id === 'fm-note') {
            setCursorTool('fm-note');
            return true;
        }
    }
    return false;
}

export function isBrushSizeScreenDragActive() {
    return brushSizeScreenDrag != null;
}

export function tickBrushSizeScreenDrag(screenX, mouseDown0, mouseReleased0) {
    if (!brushSizeScreenDrag) return;
    if (mouseReleased0) {
        brushSizeScreenDrag = null;
        return;
    }
    if (mouseDown0) {
        const dx = screenX - brushSizeScreenDrag.startX;
        const next = brushSizeScreenDrag.startMul + dx * 0.014;
        paintBrushSizeMul = Math.max(PAINT_BRUSH_SIZE_MUL_MIN, Math.min(PAINT_BRUSH_SIZE_MUL_MAX, next));
    }
}

/** Call when pointer is pressed on the trail color palette; returns true if click was consumed. */
export function tryTrailColorPaletteAtScreenPos(screenX, screenY) {
    const rects = getTrailColorPaletteRects(TOOL_BAR_TOP);
    for (const r of rects) {
        if (pointInRect(screenX, screenY, r)) {
            pokeTrailHue = r.hue;
            return true;
        }
    }
    return false;
}

/** Call when pointer is pressed on the Pass (🏈) button; checkpoint + 4s bar from now. */
/** Returns true if the spectrogram editor consumed the click. */
export function trySpectrogramEditorDown(screenX, screenY) {
    if (!spectrogramEditor.isOpen()) return false;
    return spectrogramEditor.handlePointerDown(screenX, screenY);
}

export function tryPassButtonAtScreenPos(screenX, screenY) {
    if (pointInRect(screenX, screenY, getPassButtonRect(TOOL_BAR_TOP))) {
        passEvalWorldBar();
        return true;
    }
    if (pointInRect(screenX, screenY, getInstantReplayButtonRect(TOOL_BAR_TOP))) {
        instantReplay();
        return true;
    }
    if (_physSnapBtnRect && pointInRect(screenX, screenY, _physSnapBtnRect)) {
        snapshotPhysics();
        return true;
    }
    if (_physRestoreBtnRect && pointInRect(screenX, screenY, _physRestoreBtnRect)) {
        restorePhysicsSnapshot();
        return true;
    }
    return false;
}

/** Call when pointer is pressed; toggles clip (camera) recording if click is over the Record button. Returns true if click was consumed. */
export function tryToggleRecordAtScreenPos(screenX, screenY) {
    if (pointInRecordButton(screenX, screenY)) {
        toggleClipRecording();
        return true;
    }
    return false;
}

function isPointInNotPanelRunButton(screenX, screenY) {
    if (getCurrentLevelTag() !== 'NOT' || !notPuzzlePanelVisible) return false;
    const cw = LJS.mainCanvasSize.x;
    const panelWidth = 260;
    const panelHeight = 90;
    const panelX = cw - panelWidth - 20;
    const panelY = 20;
    const buttonY = panelY + panelHeight - 22;
    const buttonX = panelX + 10;
    const buttonW = 90;
    const buttonH = 16;
    return pointInRect(screenX, screenY, { left: buttonX, top: buttonY, width: buttonW, height: buttonH });
}

export function isNotPanelRunButton(screenX, screenY) {
    return isPointInNotPanelRunButton(screenX, screenY);
}

export function runNotPuzzleTests() {
    if (!w?.gameWorld || notPuzzleIsRunning) return;
    const gw = w.gameWorld;
    const objects = objectRegistry.getAllRenderableObjects(gw) || [];
    const inPort = objects.find(o => o.type === 'in' && !o.paramName);
    const outPort = objects.find(o => o.type === 'out' && !o.paramName);
    if (!inPort || !outPort) return;
    notPuzzleIsRunning = true;
    notPuzzlePanelVisible = true;
    notPuzzleResults = NOT_PUZZLE_TESTS.map(t => ({
        input: t.input,
        expected: t.expected,
        actual: null,
        passed: false
    }));
    notPuzzleState = {
        active: true,
        inPort,
        outPort,
        originalInValue: inPort.inValue,
        currentIndex: 0
    };
}

/** Returns true if the given screen position is over UI that should not count as game-world input (tool bar, Record button, Undo button, Recordings button/panel, trail palette, or Tweakpane). */
export function isPointerOverEvalWorldUI(screenX, screenY) {
    if (layerRenameInputEl && LJS.mainContext?.canvas) {
        const canvas = LJS.mainContext.canvas;
        const br = canvas.getBoundingClientRect();
        const cw = LJS.mainCanvasSize.x;
        const ch = LJS.mainCanvasSize.y;
        if (cw > 0 && ch > 0) {
            const cx = br.left + (screenX / cw) * br.width;
            const cy = br.top + (screenY / ch) * br.height;
            let el = typeof document !== 'undefined' ? document.elementFromPoint(cx, cy) : null;
            while (el) {
                if (el === layerRenameInputEl || (el.dataset && el.dataset.evalLayerRename === '1')) return true;
                el = el.parentElement;
            }
        }
    }
    if (portRenameInputEl && LJS.mainContext?.canvas) {
        const canvas = LJS.mainContext.canvas;
        const br = canvas.getBoundingClientRect();
        const cw = LJS.mainCanvasSize.x;
        const ch = LJS.mainCanvasSize.y;
        if (cw > 0 && ch > 0) {
            const cx = br.left + (screenX / cw) * br.width;
            const cy = br.top + (screenY / ch) * br.height;
            let el = typeof document !== 'undefined' ? document.elementFromPoint(cx, cy) : null;
            while (el) {
                if (el === portRenameInputEl || (el.dataset && el.dataset.evalPortRename === '1')) return true;
                el = el.parentElement;
            }
        }
    }
    if (brushSizeScreenDrag) return true;
    for (const r of getToolBarRects(TOOL_BAR_TOP)) {
        if (pointInRect(screenX, screenY, r)) return true;
    }
    for (const r of getPaintBarLayout(TOOL_BAR_TOP)) {
        if (pointInRect(screenX, screenY, r)) return true;
    }
    for (const r of getTrailColorPaletteRects(TOOL_BAR_TOP)) {
        if (pointInRect(screenX, screenY, r)) return true;
    }
    if (pointInRect(screenX, screenY, getPassButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRecordButton(screenX, screenY)) return true;
    if (pointInRect(screenX, screenY, getUndoButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRect(screenX, screenY, getRecordingsButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRect(screenX, screenY, getGuideButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRect(screenX, screenY, getCalibrateButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRect(screenX, screenY, getWorldEmbedButtonRect(TOOL_BAR_TOP))) return true;
    if (pointInRect(screenX, screenY, getWorldMapButtonRect(TOOL_BAR_TOP))) return true;
    if (recordingsMenuOpen && recordingsPanelLayout?.panelRect && pointInRect(screenX, screenY, recordingsPanelLayout.panelRect)) return true;
    if (layersMenuOpen && layersPanelLayout?.panelRect && pointInRect(screenX, screenY, layersPanelLayout.panelRect)) return true;
    if (_symbolsPanelOpen && _symbolsPanelLayout?.panelRect && pointInRect(screenX, screenY, _symbolsPanelLayout.panelRect)) return true;
    if (_arrangementPanelOpen && _arrangementPanelLayout?.panelRect && pointInRect(screenX, screenY, _arrangementPanelLayout.panelRect)) return true;
    // FM preset selector bar (when fm-note tool active)
    if (cursorTool === 'fm-note') {
        const presets = fmSynth.getPresetNames();
        const btnW = 64, btnH = 20, btnGap = 3;
        const totalW = presets.length * (btnW + btnGap) - btnGap;
        const startX = (LJS.mainCanvasSize.x - totalW) / 2;
        const startY = getPaintToolbarRowTop() + TOOL_BAR_BUTTON_HEIGHT + 4;
        if (screenX >= startX && screenX <= startX + totalW && screenY >= startY && screenY <= startY + btnH) return true;
    }
    // Looper pedal row and physics snapshot buttons
    if (looperPedalAtScreenPos(screenX, screenY) != null) return true;
    if (_physSnapBtnRect && pointInRect(screenX, screenY, _physSnapBtnRect)) return true;
    if (_physRestoreBtnRect && pointInRect(screenX, screenY, _physRestoreBtnRect)) return true;
    if (spectrogramEditor.isOpen()) { const r = spectrogramEditor.getEditorRect(); if (r && pointInRect(screenX, screenY, r)) return true; }
    // Adjust-wheel panel is screen UI but must NOT be treated as generic UI: game.js only runs handleAdjustToolPress
    // in the non-UI branch, so marking it here blocked all panel button hits.
    if (evalWorldPane?.element) {
        const rect = evalWorldPane.element.getBoundingClientRect();
        if (pointInRect(screenX, screenY, { left: rect.left, top: rect.top, width: rect.width, height: rect.height })) return true;
    }
    // NOT puzzle panel (top-right overlay): treat as UI so clicks don't affect world
    if (getCurrentLevelTag() === 'NOT' && notPuzzlePanelVisible) {
        const cw = LJS.mainCanvasSize.x;
        const panelWidth = 260;
        const panelHeight = 90;
        const panelX = cw - panelWidth - 20;
        const panelY = 20;
        if (pointInRect(screenX, screenY, { left: panelX, top: panelY, width: panelWidth, height: panelHeight })) {
            return true;
        }
    }
    return false;
}

function pushUndo(entry) {
    if (!entry) return;
    undoStack.push(entry);
    if (undoStack.length > UNDO_STACK_MAX) undoStack.shift();
    redoStack.length = 0; // any new action clears redo history
    _scheduleAutosave();
}

const AUTOSAVE_THROTTLE_MS = 1000;

function _performAutosave() {
    if (_moduleEditState) return;
    if (_pendingPedalAudioLoads > 0) return;
    if (_activeLevelId == null) return;
    const level = _findLevel(_activeLevelId);
    if (!level) return;
    const updated = _snapshotAndDeriveLevel(level);
    if (!updated) return;
    const levelId = level.id;
    _upsertLevel({ ...updated, updatedAt: Date.now() });
    // Thumbnail is refreshed every save, but as a non-blocking follow-up: it's gated on
    // requestAnimationFrame, which can stall for a backgrounded/unfocused tab, and autosave's
    // actual job (not losing edits) shouldn't be held hostage to that. Re-fetch the level fresh
    // when the frame lands rather than reusing the closed-over one, in case another autosave
    // already landed in the meantime.
    captureEvalWorldThumbnailNextFrame(thumbnail => {
        if (!thumbnail) return;
        const current = _findLevel(levelId);
        if (!current) return;
        _upsertLevel({ ...current, thumbnail });
    });
}

const _worldAutosave = new AutosaveThrottle(_performAutosave, AUTOSAVE_THROTTLE_MS, e => ewWarn('[World] Autosave failed:', e?.message));

// IndexedDB is the working copy (1s). SQLite is the on-disk log: at most once per 5s, only if the world hash changed.
const CLOUD_SYNC_THROTTLE_MS = 5_000;
let _backupEnabled = false;
let _backupAutosync = typeof location === 'undefined' || !/[?&]noSqliteAutosync=1/.test(location.search);
let _lastCloudSha = null;
let _backupHudEl = null;
let _backupHudTimer = null;
const _backupStats = {
    writes: 0,
    skips: 0,
    lastLocalChangeAt: null,
    lastWriteAt: null,
    lastSkipAt: null,
    lastError: null,
    lastBytes: 0,
    lastSha: '',
    writing: false,
    pending: false,
};

function _ago(ts) {
    if (ts == null) return 'never';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 2) return 'just now';
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    return `${m}m ${s % 60}s ago`;
}

function _backupHudState() {
    if (!_backupEnabled) return { tone: 'off', title: 'SQLite backup off' };
    if (_backupStats.writing) return { tone: 'write', title: 'SQLite writing…' };
    if (_backupStats.pending) return { tone: 'pending', title: 'SQLite pending (changed)' };
    return { tone: 'idle', title: 'SQLite idle (not writing)' };
}

function _syncBackupHud() {
    if (typeof document === 'undefined') return;
    const show = !_evalWorldChromeHidden && _backupAutosync;
    if (!show) {
        _backupHudEl?.remove();
        _backupHudEl = null;
        if (_backupHudTimer) { clearInterval(_backupHudTimer); _backupHudTimer = null; }
        return;
    }
    if (!_backupHudEl) {
        _backupHudEl = document.createElement('div');
        _backupHudEl.id = 'evalWorldBackupHud';
        Object.assign(_backupHudEl.style, {
            position: 'fixed', left: '10px', bottom: '10px', zIndex: '19992',
            pointerEvents: 'none',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '11px', lineHeight: '1.45',
            padding: '8px 10px', borderRadius: '6px',
            whiteSpace: 'pre',
            background: 'rgba(6,10,16,0.88)',
            border: '1px solid rgba(255,255,255,0.14)',
            color: '#cfe7ff',
        });
        document.body.appendChild(_backupHudEl);
        _backupHudTimer = setInterval(() => _syncBackupHud(), 1000);
    }
    const { tone, title } = _backupHudState();
    const color = tone === 'write' ? '#7dffb0' : tone === 'pending' ? '#ffcc66' : tone === 'off' ? '#8899aa' : '#8eefff';
    _backupHudEl.style.borderColor = tone === 'write' ? 'rgba(80,255,160,0.55)'
        : tone === 'pending' ? 'rgba(255,180,50,0.55)'
        : 'rgba(0,200,255,0.35)';
    const sha = _backupStats.lastSha ? _backupStats.lastSha.slice(0, 8) : '—';
    const err = _backupStats.lastError ? `\nerror  ${_backupStats.lastError}` : '';
    _backupHudEl.style.color = color;
    _backupHudEl.textContent =
        `${title}\n` +
        `interval  ${CLOUD_SYNC_THROTTLE_MS / 1000}s  ·  hash skip if unchanged\n` +
        `wrote ${_backupStats.writes}  ·  skipped ${_backupStats.skips} (no change)\n` +
        `local edit  ${_ago(_backupStats.lastLocalChangeAt)}\n` +
        `last write  ${_ago(_backupStats.lastWriteAt)}  ${ _backupStats.lastBytes ? `(${_backupStats.lastBytes} B)` : '' }\n` +
        `last skip   ${_ago(_backupStats.lastSkipAt)}  sha ${sha}` +
        err;
}

export function getBackupAnalytics() {
    return { ..._backupStats, enabled: _backupEnabled, autosync: _backupAutosync, intervalMs: CLOUD_SYNC_THROTTLE_MS };
}

async function _performCloudSync() {
    if (!_backupEnabled || !_backupAutosync) return;
    const world = cloneWorldStrippingThumbnails(_world);
    const gzipBytes = await gzipUtf8(JSON.stringify(world));
    const sha = await sha256Hex(gzipBytes);
    _backupStats.pending = false;
    if (sha === _lastCloudSha) {
        _backupStats.skips += 1;
        _backupStats.lastSkipAt = Date.now();
        _backupStats.lastSha = sha;
        _syncBackupHud();
        return;
    }
    _backupStats.writing = true;
    _syncBackupHud();
    try {
        const result = await pushWorldGzip(gzipBytes, 'auto');
        _lastCloudSha = result.sha256 || sha;
        _backupStats.lastSha = _lastCloudSha;
        _backupStats.lastError = null;
        if (result.skipped) {
            _backupStats.skips += 1;
            _backupStats.lastSkipAt = Date.now();
        } else {
            _backupStats.writes += 1;
            _backupStats.lastWriteAt = Date.now();
            _backupStats.lastBytes = gzipBytes.byteLength;
        }
    } catch (e) {
        _backupStats.lastError = e?.message ?? String(e);
        if (e?.status === 503) _backupEnabled = false;
        throw e;
    } finally {
        _backupStats.writing = false;
        _syncBackupHud();
    }
}

const _cloudAutosave = new AutosaveThrottle(_performCloudSync, CLOUD_SYNC_THROTTLE_MS, e => {
    if (e?.status === 503) _backupEnabled = false;
    _backupStats.lastError = e?.message ?? String(e);
    _backupStats.writing = false;
    _syncBackupHud();
    ewWarn('[World] sqlite sync failed:', e?.message);
});

function _scheduleCloudSync() {
    if (!_backupEnabled || !_backupAutosync) return;
    _backupStats.lastLocalChangeAt = Date.now();
    _backupStats.pending = true;
    _syncBackupHud();
    _cloudAutosave.schedule();
}

export function setBackupAutosync(on) {
    _backupAutosync = !!on;
    if (!_backupAutosync) {
        _cloudAutosave.cancelPending();
        _backupStats.pending = false;
    }
    _syncBackupHud();
}

/**
 * Throttled (not debounced) autosave of the active Place — see AutosaveThrottle for the
 * leading-edge/trailing-coalesce mechanics.
 * No-op while editing a module (that has its own explicit save-on-close via _saveModuleInPlace)
 * or when there's no active Place to save into (fresh session that hasn't loaded/saved one yet).
 */
function _scheduleAutosave() {
    if (_moduleEditState) return;
    if (_activeLevelId == null) return;
    _worldAutosave.schedule();
}

/** Flush a pending trailing autosave immediately, so closing/backgrounding the tab mid-window doesn't lose edits. */
function _flushAutosave() {
    _worldAutosave.flush();
}
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            _flushAutosave();
            _cloudAutosave.flush();
        }
    });
    window.addEventListener('beforeunload', () => {
        _flushAutosave();
        _cloudAutosave.flush();
    });
}

/**
 * Pop and apply the latest undo entry. Returns true if an action was undone.
 */
export function performUndo() {
    const result = _performUndoInner();
    if (result) _scheduleAutosave();
    return result;
}
function _performUndoInner() {
    const entry = undoStack.pop();
    // Empty stack + a physics snapshot: rewind the world. Restore already
    // clears undo, so ↩ with nothing to undo was a dead click next to Restore.
    if (!entry) {
        if (evalWorldCheckpointSnapshot && w?.gameWorld) {
            restorePhysicsSnapshot();
            return true;
        }
        return false;
    }
    if (!w?.gameWorld) return false;
    const gw = w.gameWorld;
    // Closure-based commands (new style)
    if (typeof entry.undo === 'function') {
        try {
            entry.undo();
            redoStack.push(entry);
            return true;
        } catch (err) {
            ewWarn('[Eval World] undo failed:', err);
            return false;
        }
    }
    // Legacy typed-dispatch path
    try {
        if (entry.type === 'wall' && entry.wall) {
            if (!entry.wall.destroyed && entry.wall.destroy) entry.wall.destroy();
            objectRegistry.removeObjectFromCollections(entry.wall, gw);
            return true;
        }
        if (entry.type === 'water-wheel' && entry.wheel) {
            destroyWaterWheelMotor(entry.wheel);
            if (!entry.wheel.destroyed && entry.wheel.destroy) entry.wheel.destroy();
            objectRegistry.removeObjectFromCollections(entry.wheel, gw);
            return true;
        }
        if (entry.type === 'slide-walls' && Array.isArray(entry.walls)) {
            for (const wall of entry.walls) {
                if (!wall) continue;
                if (!wall.destroyed && wall.destroy) wall.destroy();
                objectRegistry.removeObjectFromCollections(wall, gw);
            }
            return true;
        }
        if (entry.type === 'lava' && entry.lava) {
            if (!entry.lava.destroyed && entry.lava.destroy) entry.lava.destroy();
            objectRegistry.removeObjectFromCollections(entry.lava, gw);
            return true;
        }
        if (entry.type === 'tunnel' && entry.left && entry.right) {
            if (!entry.left.destroyed && entry.left.destroy) entry.left.destroy();
            if (!entry.right.destroyed && entry.right.destroy) entry.right.destroy();
            objectRegistry.removeObjectFromCollections(entry.left, gw);
            objectRegistry.removeObjectFromCollections(entry.right, gw);
            return true;
        }
        if (entry.type === 'spring' && entry.springEntry) {
            const e = entry.springEntry;
            const idx = gw.springs?.indexOf(e);
            if (idx !== -1) gw.springs.splice(idx, 1);
            try { if (e.joint?.destroy) e.joint.destroy(); } catch (_) {}
            if (e.anchorA?.destroy && !e.anchorA.destroyed) e.anchorA.destroy();
            if (e.anchorB?.destroy && !e.anchorB.destroyed) e.anchorB.destroy();
            return true;
        }
        if (entry.type === 'spawn' && entry.object) {
            if (beforeRemoveObjectCallback) beforeRemoveObjectCallback(w, entry.object, null);
            if (!entry.object.destroyed && entry.object.destroy) entry.object.destroy();
            objectRegistry.removeObjectFromCollections(entry.object, gw);
            return true;
        }
        if (entry.type === 'recording' && typeof entry.index === 'number' && entry.barRecord) {
            mouseRecorderSystem.insertRecordingAtIndex(entry.index, entry.barRecord);
            return true;
        }
        if (entry.type === 'remove-stroke-from-current' && Array.isArray(entry.events) && entry.events.length > 0) {
            if (mouseRecorderSystem.removeStrokeFromCurrentRecording(entry.events)) return true;
        }
        if (entry.type === 'add-stroke-to-recording' && typeof entry.recordingIndex === 'number' && Array.isArray(entry.strokeEvents) && entry.strokeEvents.length > 0) {
            mouseRecorderSystem.insertStrokeIntoRecording(entry.recordingIndex, entry.strokeEvents);
            return true;
        }
        if (entry.type === 'erase-value' && entry.serialized && entry.gameWorld) {
            const obj = deserializeObject(entry.serialized);
            if (obj) {
                objectRegistry.addObjectToAppropriateCollection(obj, entry.gameWorld);
                attachPendingWaterWheelMotor(obj);
                return true;
            }
        }
        if (entry.type === 'erase-wall' && entry.p1 && entry.p2 && entry.gameWorld) {
            createWallSegment(entry.p1, entry.p2, entry.gameWorld, true);
            return true;
        }
        if (entry.type === 'erase-lava' && entry.p1 && entry.p2 && entry.gameWorld) {
            createLavaSegment(entry.p1, entry.p2, entry.gameWorld, true);
            return true;
        }
        if (entry.type === 'erase-tunnel' && entry.p1 && entry.p2 && entry.gameWorld) {
            createTunnelSegment(entry.p1, entry.p2, entry.gameWorld, true);
            return true;
        }
        if (entry.type === 'erase-spring' && entry.anchorAWorld && entry.anchorBWorld && entry.gameWorld) {
            createSpringConstraint(entry.gameWorld, null, null, entry.anchorAWorld, entry.anchorBWorld, entry.length, true);
            return true;
        }
        if (entry.type === 'spring-length' && entry.entry) {
            try { entry.entry.joint?.setLength?.(entry.oldLength); } catch (_) {}
            return true;
        }
        if (entry.type === 'paint-layer-removed' && entry.layer && typeof entry.index === 'number') {
            const nBefore = paintLayers.length;
            const at = Math.max(0, Math.min(entry.index, paintLayers.length));
            paintLayers.splice(at, 0, entry.layer);
            const i = at;
            let F = firstPaintLayerAbovePhysics;
            if (i < F) F++;
            else if (i === F && F > 0 && i < nBefore) F++;
            firstPaintLayerAbovePhysics = Math.max(0, Math.min(F, paintLayers.length));
            activePaintLayerIndex = Math.max(0, Math.min(entry.index, paintLayers.length - 1));
            ensurePaintLayersHydrated();
            invalidatePaintLayerBake(entry.layer);
            return true;
        }
        if (entry.type === 'paint-add-stroke' && typeof entry.layerIndex === 'number' && entry.stroke) {
            const L = paintLayers[entry.layerIndex];
            if (!L || !Array.isArray(L.strokes)) return false;
            const i = L.strokes.indexOf(entry.stroke);
            if (i >= 0) L.strokes.splice(i, 1);
            invalidatePaintLayerBake(L);
            return true;
        }
        if (entry.type === 'paint-remove-stroke' && entry.stroke && typeof entry.layerIndex === 'number') {
            const L = paintLayers[entry.layerIndex];
            if (!L || !Array.isArray(L.strokes)) return false;
            const at = typeof entry.index === 'number' ? Math.min(Math.max(0, entry.index), L.strokes.length) : L.strokes.length;
            L.strokes.splice(at, 0, entry.stroke);
            invalidatePaintLayerBake(L);
            return true;
        }
        if (entry.type === 'paint-replace-strokes' && typeof entry.layerIndex === 'number' && Array.isArray(entry.before)) {
            const L = paintLayers[entry.layerIndex];
            if (!L) return false;
            L.strokes = cloneStrokeListForUndo(entry.before);
            invalidatePaintLayerBake(L);
            return true;
        }
        if (entry.type === 'remove-recording' && entry.barRecord) {
            const state = mouseRecorderSystem.getState();
            let idx = typeof entry.index === 'number' && entry.index >= 0 && entry.index < state.allRecordings.length
                ? entry.index
                : -1;
            if (idx === -1) {
                const m = entry.barRecord.mouseEvents || [];
                const first = m[0];
                idx = state.allRecordings.findIndex(br =>
                    (br.mouseEvents || []).length === m.length &&
                    (br.mouseEvents || [])[0]?.x === first?.x && (br.mouseEvents || [])[0]?.y === first?.y
                );
            }
            if (idx !== -1) {
                mouseRecorderSystem.removeRecordingByIndex(idx);
                return true;
            }
        }
    } catch (err) {
        ewWarn('[Eval World] undo failed', entry?.type, err);
    }
    return false;
}

/**
 * Re-apply the most recently undone action (if any). Returns true if something was redone.
 * Only works for closure-based undo entries that have a redo function.
 */
export function performRedo() {
    const result = _performRedoInner();
    if (result) _scheduleAutosave();
    return result;
}
function _performRedoInner() {
    const entry = redoStack.pop();
    if (!entry || !w?.gameWorld) return false;
    if (typeof entry.redo !== 'function') return false;
    try {
        entry.redo();
        undoStack.push(entry);
        if (undoStack.length > UNDO_STACK_MAX) undoStack.shift();
        return true;
    } catch (err) {
        ewWarn('[Eval World] redo failed:', err);
        return false;
    }
}

/** Call when pointer is pressed on Undo button; returns true if click was consumed. */
export function tryUndoAtScreenPos(screenX, screenY) {
    if (pointInRect(screenX, screenY, getUndoButtonRect(TOOL_BAR_TOP))) {
        performUndo();
        return true;
    }
    return false;
}

/** Call when pointer is pressed; toggles Recordings menu or handles delete. Returns true if click was consumed. */
export function tryRecordingsMenuAtScreenPos(screenX, screenY) {
    const recBtn = getRecordingsButtonRect(TOOL_BAR_TOP);
    if (pointInRect(screenX, screenY, recBtn)) {
        recordingsMenuOpen = !recordingsMenuOpen;
        if (recordingsMenuOpen) layersMenuOpen = false;
        return true;
    }
    if (recordingsMenuOpen && recordingsPanelLayout) {
        const state = mouseRecorderSystem.getState();
        const _bd = Math.max(0.01, musicTiming.getBarDuration());
        const rowHit = recordingsPanelLayout.rowHit;
        if (rowHit && rowHit.length > 0) {
            for (let ri = rowHit.length - 1; ri >= 0; ri--) {
                const R = rowHit[ri];
                const i = R.index;
                if (i < 0 || i >= state.allRecordings.length) continue;
                const barRecord = state.allRecordings[i];
                const timelineRect = recordingsPanelLayout.timelineRects?.[i];
                if (!timelineRect) continue;
                const tw = Math.max(1, timelineRect.width);
                const S = (typeof barRecord.sourceDuration === 'number' && barRecord.sourceDuration > 0)
                    ? barRecord.sourceDuration
                    : (typeof barRecord.loopDuration === 'number' && barRecord.loopDuration > 0 ? barRecord.loopDuration : _bd);
                if (R.trimTL && pointInRect(screenX, screenY, R.trimTL)) {
                    recordingsTimelineDrag = {
                        mode: 'trimL',
                        index: i,
                        grabX: screenX,
                        timelineWidth: tw,
                        barDuration: _bd,
                        timelineLeft: timelineRect.left,
                        sourceDuration: S,
                        initialTrimStart: barRecord.trimStart ?? 0,
                        initialTrimEnd: barRecord.trimEnd ?? 0,
                        lastPedalResyncMs: 0
                    };
                    _beginRecordingsTimelinePhaseScrub(barRecord);
                    _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: true, wireGetPhase: false });
                    return true;
                }
                if (R.trimTR && pointInRect(screenX, screenY, R.trimTR)) {
                    recordingsTimelineDrag = {
                        mode: 'trimR',
                        index: i,
                        grabX: screenX,
                        timelineWidth: tw,
                        barDuration: _bd,
                        timelineLeft: timelineRect.left,
                        sourceDuration: S,
                        initialTrimStart: barRecord.trimStart ?? 0,
                        initialTrimEnd: barRecord.trimEnd ?? 0,
                        lastPedalResyncMs: 0
                    };
                    _beginRecordingsTimelinePhaseScrub(barRecord);
                    _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: true, wireGetPhase: false });
                    return true;
                }
                if (R.scaleBL && pointInRect(screenX, screenY, R.scaleBL)) {
                    recordingsTimelineDrag = {
                        mode: 'rescaleL',
                        index: i,
                        grabX: screenX,
                        timelineWidth: tw,
                        timelineLeft: timelineRect.left,
                        barDuration: _bd,
                        initialLoop: barRecord.loopDuration || _bd,
                        initialPhaseOffset: barRecord.phaseOffset || 0,
                        lastPedalResyncMs: 0
                    };
                    _beginRecordingsTimelinePhaseScrub(barRecord);
                    _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: true, wireGetPhase: false });
                    return true;
                }
                if (R.scaleBR && pointInRect(screenX, screenY, R.scaleBR)) {
                    recordingsTimelineDrag = {
                        mode: 'rescaleR',
                        index: i,
                        grabX: screenX,
                        timelineWidth: tw,
                        timelineLeft: timelineRect.left,
                        barDuration: _bd,
                        initialLoop: barRecord.loopDuration || _bd,
                        lastPedalResyncMs: 0
                    };
                    _beginRecordingsTimelinePhaseScrub(barRecord);
                    _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: true, wireGetPhase: false });
                    return true;
                }
            }
        }
        // Clip body or timeline background: drag to shift phaseOffset
        const _timelineHitSources = [recordingsPanelLayout.clipRects, recordingsPanelLayout.timelineRects];
        for (const hitList of _timelineHitSources) {
            if (!hitList) continue;
            for (let i = 0; i < hitList.length; i++) {
                if (pointInRect(screenX, screenY, hitList[i])) {
                    if (i < state.allRecordings.length) {
                        const barRecord = state.allRecordings[i];
                        const timelineRect = recordingsPanelLayout.timelineRects?.[i];
                        if (timelineRect) {
                            recordingsTimelineDrag = {
                                mode: 'phase',
                                index: i,
                                grabX: screenX,
                                timelineWidth: Math.max(1, timelineRect.width),
                                timelineLeft: timelineRect.left,
                                barDuration: _bd,
                                initialPhaseOffset: barRecord.phaseOffset || 0,
                                lastPedalResyncMs: 0
                            };
                            _beginRecordingsTimelinePhaseScrub(barRecord);
                            _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: true, wireGetPhase: false });
                        }
                    }
                    return true;
                }
            }
        }
        // Spectrogram buttons
        if (recordingsPanelLayout.spectRects) {
            for (let i = 0; i < recordingsPanelLayout.spectRects.length; i++) {
                const sr = recordingsPanelLayout.spectRects[i];
                if (sr && pointInRect(screenX, screenY, sr)) {
                    const pedalId = _pedalIdForRecordingIndex(i);
                    if (pedalId != null && pedalAudio.hasAudio(pedalId)) {
                        spectrogramEditor.openEditor(pedalId, i, LJS.mainCanvasSize.x, LJS.mainCanvasSize.y);
                    }
                    return true;
                }
            }
        }
        // Knob controls (VOL, REV, LPF-FREQ, LPF-Q, DLY-WET, DLY-TIME, RVB-WET)
        if (recordingsPanelLayout.knobRects) {
            for (let i = 0; i < recordingsPanelLayout.knobRects.length; i++) {
                const rowKnobs = recordingsPanelLayout.knobRects[i];
                if (!rowKnobs) continue;
                for (let ki = 0; ki < rowKnobs.length; ki++) {
                    const kr = rowKnobs[ki];
                    if (!pointInRect(screenX, screenY, kr)) continue;
                    const knob = RECORDING_KNOB_DEFS[ki];
                    const barRecord = state.allRecordings[i];
                    const pedalId = _pedalIdForRecordingIndex(i);
                    if (!knob || !barRecord) return true;
                    if (knob.toggle) {
                        // REV: click to toggle
                        if (pedalId != null) pedalAudio.setReverse(pedalId, !pedalAudio.isReversed(pedalId));
                    } else {
                        // Continuous: begin drag
                        const curVal = _knobGetValue(knob, barRecord, pedalId);
                        _fxKnobDrag = { knob, barRecord, pedalId, grabY: screenY, initialNorm: _knobNorm(knob, curVal), rowIndex: i };
                    }
                    return true;
                }
            }
        }
        // Delete buttons
        if (recordingsPanelLayout.deleteRects) {
            for (let i = 0; i < recordingsPanelLayout.deleteRects.length; i++) {
                if (pointInRect(screenX, screenY, recordingsPanelLayout.deleteRects[i])) {
                    if (i < state.allRecordings.length) {
                        const barRecord = state.allRecordings[i];
                        const barRecordCopy = mouseRecorderSystem.clonePersistedBarRecord(barRecord);
                        const pedalToDelete = looperSystem.getPedals().find(p => p.recordingIndex === i);
                        if (pedalToDelete) deleteLooperPedal(pedalToDelete.id);
                        pushUndo({ type: 'recording', barRecord: barRecordCopy, index: i });
                    }
                    return true;
                }
            }
        }
        if (recordingsPanelLayout.splitRects) {
            for (let i = 0; i < recordingsPanelLayout.splitRects.length; i++) {
                if (pointInRect(screenX, screenY, recordingsPanelLayout.splitRects[i])) {
                    _splitRecordingAtPlayhead(i);
                    return true;
                }
            }
        }
    }
    return false;
}

export function tryOpenIntroGuideAtScreenPos(screenX, screenY) {
    const guideBtn = getGuideButtonRect(TOOL_BAR_TOP);
    if (!pointInRect(screenX, screenY, guideBtn)) return false;
    import('./bundledSlideshows.js')
        .then((m) => m.openAssetSlideshow())
        .catch((err) => {
            ewWarn('[EvalWorld] Failed to open assets slideshow:', err?.message ?? err);
            reportEvalError('Could not open the in-game Guide slideshow.');
        });
    return true;
}

export function tryOpenCalibrateAtScreenPos(screenX, screenY) {
    if (!pointInRect(screenX, screenY, getCalibrateButtonRect(TOOL_BAR_TOP))) return false;
    try {
        if (typeof window !== 'undefined' && window?.open) {
            window.open('calibrate.html', '_blank', 'noopener');
        }
    } catch (_) {}
    return true;
}

export function tryWorldEmbedButtonAtScreenPos(screenX, screenY) {
    if (!pointInRect(screenX, screenY, getWorldEmbedButtonRect(TOOL_BAR_TOP))) return false;
    if (_worldViewEl) { _closeWorldView(); } else { _openWorldView('embed'); }
    return true;
}

export function tryWorldMapButtonAtScreenPos(screenX, screenY) {
    if (!pointInRect(screenX, screenY, getWorldMapButtonRect(TOOL_BAR_TOP))) return false;
    if (_worldViewEl) { _closeWorldView(); } else { _openWorldView('load'); }
    return true;
}

/**
 * Update active drag on a recordings timeline clip. Call every frame while mouse is down.
 * @param {number} screenX
 */
export function updateRecordingsTimelineDrag(screenX) {
    if (!recordingsTimelineDrag) return;
    const state = mouseRecorderSystem.getState();
    const drag = recordingsTimelineDrag;
    const idx = drag.index;
    if (idx == null || idx < 0 || idx >= state.allRecordings.length) return;
    const barRecord = state.allRecordings[idx];
    const mode = drag.mode || 'phase';
    const tw = Math.max(1, drag.timelineWidth);
    const dx = screenX - drag.grabX;
    if (mode === 'phase') {
        const bd = drag.barDuration;
        let newOffset = (drag.initialPhaseOffset ?? 0) + (dx / tw) * bd;
        // Snap-to: align this clip's start or end with any other clip's start or end
        const SNAP_PX = 7;
        const snapTimeDelta = (SNAP_PX / tw) * bd;
        const _bo = musicTiming.getBarOrigin();
        const rawStart = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
        const naturalStart = (((rawStart - _bo) % bd) + bd) % bd;
        const clipDur = barRecord.loopDuration || bd;
        const effStart = ((naturalStart + newOffset) % bd + bd) % bd;
        const effEnd = effStart + clipDur;
        for (let j = 0; j < state.allRecordings.length; j++) {
            if (j === idx) continue;
            const o = state.allRecordings[j];
            const oRaw = typeof o.startTotalTime === 'number' ? o.startTotalTime : 0;
            const oNat = (((oRaw - _bo) % bd) + bd) % bd;
            const oEff = ((oNat + (o.phaseOffset || 0)) % bd + bd) % bd;
            const oEnd = oEff + (o.loopDuration || bd);
            for (const target of [oEff, oEnd]) {
                if (Math.abs(effStart - target) < snapTimeDelta) { newOffset = target - naturalStart; break; }
                if (Math.abs(effEnd   - target) < snapTimeDelta) { newOffset = target - clipDur - naturalStart; break; }
            }
        }
        barRecord.phaseOffset = newOffset;
        _resyncLooperPlaybackForRecordingIndex(idx, barRecord, { force: false, wireGetPhase: false });
        return;
    }
    if (mode === 'trimL' || mode === 'trimR') {
        const S = Math.max(_RECORDINGS_MIN_CONTENT_SEC, drag.sourceDuration ?? barRecord.sourceDuration ?? barRecord.loopDuration ?? 1);
        const deltaSrc = (dx / tw) * S;
        if (mode === 'trimL') {
            barRecord.trimStart = Math.max(0, (drag.initialTrimStart ?? 0) + deltaSrc);
        } else {
            barRecord.trimEnd = Math.max(0, (drag.initialTrimEnd ?? 0) - deltaSrc);
        }
        _clampBarRecordTrim(barRecord);
        _resyncLooperPlaybackForRecordingIndex(idx, barRecord, { force: false, wireGetPhase: false });
        return;
    }
    if (mode === 'rescaleR') {
        const bd = drag.barDuration;
        const deltaBar = (dx / tw) * bd;
        let newLoop = Math.max(_RECORDINGS_MIN_LOOP_SEC, (drag.initialLoop ?? bd) + deltaBar);
        const SNAP_PX = 7;
        const snapTimeDelta = (SNAP_PX / tw) * bd;
        const _bo2 = musicTiming.getBarOrigin();
        const rawStart = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
        const naturalStart = (((rawStart - _bo2) % bd) + bd) % bd;
        const effStart = ((naturalStart + (barRecord.phaseOffset || 0)) % bd + bd) % bd;
        let bestD = snapTimeDelta, bestLoop = null;
        for (let j = 0; j < state.allRecordings.length; j++) {
            if (j === idx) continue;
            const o = state.allRecordings[j];
            const oRaw = typeof o.startTotalTime === 'number' ? o.startTotalTime : 0;
            const oNat = (((oRaw - _bo2) % bd) + bd) % bd;
            const oEff = ((oNat + (o.phaseOffset || 0)) % bd + bd) % bd;
            const oEnd = oEff + (o.loopDuration || bd);
            // Edge alignment: snap right edge to other clip's start or end
            for (const target of [oEff, oEnd]) {
                const candidate = target - effStart;
                if (candidate > _RECORDINGS_MIN_LOOP_SEC) {
                    const d = Math.abs(newLoop - candidate);
                    if (d < bestD) { bestD = d; bestLoop = candidate; }
                }
            }
            // Length fractions: snap this clip's duration to 1×, ½, ¼ of any other clip
            const ld = o.loopDuration || bd;
            for (const frac of [1, 0.5, 0.25]) {
                const candidate = ld * frac;
                if (candidate > _RECORDINGS_MIN_LOOP_SEC) {
                    const d = Math.abs(newLoop - candidate);
                    if (d < bestD) { bestD = d; bestLoop = candidate; }
                }
            }
        }
        if (bestLoop !== null) newLoop = Math.max(_RECORDINGS_MIN_LOOP_SEC, bestLoop);
        barRecord.loopDuration = newLoop;
        _resyncLooperPlaybackForRecordingIndex(idx, barRecord, { force: false, wireGetPhase: false });
        return;
    }
    if (mode === 'rescaleL') {
        const bd = drag.barDuration;
        const deltaBar = (dx / tw) * bd;
        let newLoop = Math.max(_RECORDINGS_MIN_LOOP_SEC, (drag.initialLoop ?? bd) - deltaBar);
        const SNAP_PX = 7;
        const snapTimeDelta = (SNAP_PX / tw) * bd;
        let bestD = snapTimeDelta, bestLoop = null;
        for (let j = 0; j < state.allRecordings.length; j++) {
            if (j === idx) continue;
            const ld = state.allRecordings[j].loopDuration || bd;
            for (const frac of [1, 0.5, 0.25]) {
                const candidate = ld * frac;
                if (candidate > _RECORDINGS_MIN_LOOP_SEC) {
                    const d = Math.abs(newLoop - candidate);
                    if (d < bestD) { bestD = d; bestLoop = candidate; }
                }
            }
        }
        if (bestLoop !== null) newLoop = Math.max(_RECORDINGS_MIN_LOOP_SEC, bestLoop);
        barRecord.loopDuration = newLoop;
        barRecord.phaseOffset = (drag.initialPhaseOffset ?? 0) + ((drag.initialLoop ?? bd) - newLoop);
        _resyncLooperPlaybackForRecordingIndex(idx, barRecord, { force: false, wireGetPhase: false });
    }
}

/**
 * Finish a recordings timeline drag. Resyncs audio playback to the new phase.
 * Call on mouse release.
 */
export function endRecordingsTimelineDrag() {
    if (!recordingsTimelineDrag) { recordingsTimelineDrag = null; return; }
    const state = mouseRecorderSystem.getState();
    const idx = recordingsTimelineDrag.index;
    recordingsTimelineDrag = null;
    if (idx == null || idx < 0 || idx >= state.allRecordings.length) return;
    const barRecord = state.allRecordings[idx];
    _restoreRecordingsTimelinePhaseScrub(barRecord);
    _resyncLooperPlaybackForRecordingIndex(idx, barRecord, { force: true, wireGetPhase: true });
}

export function getUndoStackLength() {
    return undoStack.length;
}

/**
 * Handle clicks on the symbols panel or its toggle button (⊞ on the symbol-spawn tool when right-clicked).
 * @param {number} screenX
 * @param {number} screenY
 * @returns {boolean} true if click consumed
 */
export function trySymbolsPanelAtScreenPos(screenX, screenY) {
    if (!_symbolsPanelOpen || !_symbolsPanelLayout) return false;
    const layout = _symbolsPanelLayout;

    // Delete a symbol (check before row-select so overlap with del button is handled)
    if (Array.isArray(layout.deleteRects)) {
        for (let i = 0; i < layout.deleteRects.length; i++) {
            if (pointInRect(screenX, screenY, layout.deleteRects[i])) {
                const syms = symbolSystem.getSymbols();
                if (syms[i]) {
                    const delId = syms[i].id;
                    symbolSystem.removeSymbol(delId);
                    if (_activeSymbolId === delId) {
                        const remaining = symbolSystem.getSymbols();
                        _activeSymbolId = remaining.length ? remaining[0].id : null;
                    }
                    saveSymbolLibrary();
                    _symbolsPanelLayout = null;
                }
                return true;
            }
        }
    }
    // Select a symbol row
    if (Array.isArray(layout.rowRects)) {
        for (let i = 0; i < layout.rowRects.length; i++) {
            if (pointInRect(screenX, screenY, layout.rowRects[i])) {
                const syms = symbolSystem.getSymbols();
                if (syms[i]) {
                    _activeSymbolId = syms[i].id;
                    if (cursorTool !== 'symbol-spawn') setCursorTool('symbol-spawn');
                }
                return true;
            }
        }
    }
    // Delete an attached recording
    if (Array.isArray(layout.recDeleteRects)) {
        for (const entry of layout.recDeleteRects) {
            if (pointInRect(screenX, screenY, entry)) {
                if (_activeSymbolId != null) {
                    symbolSystem.removeRecordingFromSymbol(_activeSymbolId, entry.recIndex);
                    saveSymbolLibrary();
                    _symbolsPanelLayout = null;
                }
                return true;
            }
        }
    }
    // Capture current pedals into symbol
    if (layout.captureRecordingsRect && pointInRect(screenX, screenY, layout.captureRecordingsRect)) {
        if (_activeSymbolId != null) {
            _captureCurrentRecordingsForSymbol(_activeSymbolId);
            _symbolsPanelLayout = null;
        }
        return true;
    }
    // Consume clicks anywhere inside panel
    if (layout.panelRect && pointInRect(screenX, screenY, layout.panelRect)) return true;
    return false;
}

// ── Slice handle drag ─────────────────────────────────────────────────────────
// Radius in world units to hit-test slice handles
const SLICE_HANDLE_RADIUS = 0.35;

/**
 * Get the active symbol (for spawn/edit tools).
 * @returns {Object|null} SymbolDef or null
 */
function _getActiveSymbol() {
    const syms = symbolSystem.getSymbols();
    return (_activeSymbolId ? symbolSystem.getSymbolById(_activeSymbolId) : null) || syms[0] || null;
}

/**
 * Compute the 4 slice-line handle positions in world space for a symbol displayed
 * at origin (ox, oy) at its natural (1:1) scale.
 * Returns [{ axis, index, wx, wy, value }, ...].
 */
export function getSliceHandles(sym, ox, oy) {
    if (!sym?.sliceX || !sym?.sliceY) return [];
    const cw = sym.captureWidth, ch = sym.captureHeight;
    return [
        // X slices: vertical lines; handle is at vertical midpoint
        { axis: 'x', index: 0, wx: ox + sym.sliceX[0], wy: oy + ch / 2, value: sym.sliceX[0] },
        { axis: 'x', index: 1, wx: ox + sym.sliceX[1], wy: oy + ch / 2, value: sym.sliceX[1] },
        // Y slices: horizontal lines; handle is at horizontal midpoint
        { axis: 'y', index: 0, wx: ox + cw / 2, wy: oy + sym.sliceY[0], value: sym.sliceY[0] },
        { axis: 'y', index: 1, wx: ox + cw / 2, wy: oy + sym.sliceY[1], value: sym.sliceY[1] },
    ];
}

/**
 * Try to begin dragging a slice handle at the given world position.
 * Only works when no spawn drag is in progress and a symbol with slices exists.
 * @param {Object} worldPos - { x, y }
 * @returns {boolean} true if a handle was hit and drag started
 */
export function tryBeginSliceEditDrag(worldPos) {
    if (_symbolSpawnDragStart) return false; // spawn drag already active
    const sym = _getActiveSymbol();
    if (!sym?.sliceX || !sym?.sliceY) return false;
    // Preview origin: bottom-left corner at cursor (same as hover preview)
    const ox = worldPos.x;
    const oy = worldPos.y;
    const handles = getSliceHandles(sym, ox, oy);
    for (const h of handles) {
        const dx = worldPos.x - h.wx, dy = worldPos.y - h.wy;
        if (Math.sqrt(dx * dx + dy * dy) < SLICE_HANDLE_RADIUS) {
            _sliceEditDrag = { axis: h.axis, index: h.index, symId: sym.id, startMouseWorld: worldPos, startValue: h.value, ox, oy };
            return true;
        }
    }
    return false;
}

/**
 * Update slice values while dragging. Call each frame while mouse is held.
 * @param {Object} worldPos - current world mouse position
 */
export function updateSliceEditDrag(worldPos) {
    if (!_sliceEditDrag) return;
    const sym = symbolSystem.getSymbolById(_sliceEditDrag.symId);
    if (!sym) { _sliceEditDrag = null; return; }
    const delta = _sliceEditDrag.axis === 'x'
        ? worldPos.x - _sliceEditDrag.startMouseWorld.x
        : worldPos.y - _sliceEditDrag.startMouseWorld.y;
    const newVal = _sliceEditDrag.startValue + delta;
    const slices = _sliceEditDrag.axis === 'x' ? sym.sliceX.slice() : sym.sliceY.slice();
    const capSize = _sliceEditDrag.axis === 'x' ? sym.captureWidth : sym.captureHeight;
    if (_sliceEditDrag.index === 0) {
        slices[0] = Math.max(capSize * 0.02, Math.min(slices[1] - capSize * 0.05, newVal));
    } else {
        slices[1] = Math.max(slices[0] + capSize * 0.05, Math.min(capSize * 0.98, newVal));
    }
    if (_sliceEditDrag.axis === 'x') sym.sliceX = slices;
    else sym.sliceY = slices;
}

/**
 * Finish a slice edit drag. Persists the updated symbol to the library.
 */
export function endSliceEditDrag() {
    if (!_sliceEditDrag) return;
    const sym = symbolSystem.getSymbolById(_sliceEditDrag.symId);
    if (sym) {
        symbolSystem.addSymbol(sym); // ensure updated copy is in registry
        saveSymbolLibrary();
    }
    _sliceEditDrag = null;
}

export function getSliceEditDrag() { return _sliceEditDrag; }

// When user completes a stroke (mouse release during recording), push undo so they can remove that stroke immediately
if (typeof mouseRecorderSystem.state !== 'undefined') {
    mouseRecorderSystem.state.onStrokeEnd = (events) => {
        if (Array.isArray(events) && events.length > 0) pushUndo({ type: 'remove-stroke-from-current', events });
    };
    // When a full bar recording is committed at bar end, push undo for "remove last path"
    mouseRecorderSystem.state.onRecordingCommitted = (barRecord, index) => {
        // Store the trail color so replay uses the same color you drew with
        barRecord.trailHue = pokeTrailHue;
        const copy = mouseRecorderSystem.clonePersistedBarRecord(barRecord);
        pushUndo({ type: 'remove-recording', barRecord: copy, index });
        autoPassTailPending = true;
    };
}

/** Erase the stroke (segment of replay trail) under the given world position. Returns true if one was removed. */
export function eraseRecordingAtCursor(worldX, worldY) {
    const hit = mouseRecorderSystem.findReplayLineUnderMouse(worldX, worldY, 0.8);
    if (!hit) return false;
    const recordingIndex = hit.recordingIndex - 1;
    const state = mouseRecorderSystem.getState();
    const recording = (state.allRecordings[recordingIndex]?.mouseEvents || []);
    if (!recording || recording.length < 2) return false;
    const strokes = mouseRecorderSystem.getStrokesInRecording(recording);
    const seg = hit.segmentIndex;
    const stroke = strokes.find(s => s.startIdx <= seg && s.endIdx >= seg + 1);
    if (!stroke) return false;
    const strokeEvents = stroke.events.map(e => ({ ...e }));
    pushUndo({ type: 'add-stroke-to-recording', recordingIndex, strokeEvents });
    return mouseRecorderSystem.removeStrokeFromRecording(recordingIndex, strokeEvents);
}

/** Erase a value object under the given world position. Returns true if one was removed. */
export function eraseValueAtCursor(worldX, worldY) {
    const ctx = getEvalWorldContext();
    if (!ctx?.gameWorld) return false;
    const obj = LJS.box2d.pointCast(vec2(worldX, worldY));
    if (!obj || obj.type !== 'value') return false;
    const serialized = serializeObject(obj);
    pushUndo({ type: 'erase-value', serialized, gameWorld: ctx.gameWorld });
    collisionSystem.removeObject(ctx, obj, null);
    collisionSystem.flushPendingRemovals();
    return true;
}

/** Object types that can be erased with the erase tool (physics objects: function/operator, prism, gate, eval, copy, magnet, water-wheel). Value is handled by eraseValueAtCursor. */
const ERASABLE_PHYSICS_OBJECT_TYPES = ['function', 'prism', 'gate', 'eval', 'copy', 'magnet', 'water-wheel', 'list', 'module', 'table-factory', 'pyret-code', 'pyret-value', 'clip'];

/** Small world-unit radius for erase hit tolerance (click near edge still counts). */
const ERASE_OBJECT_HIT_TOLERANCE = 0.15;

/** Return true if world point (worldX, worldY) is inside any fixture of obj, or within ERASE_OBJECT_HIT_TOLERANCE of its center. Uses Box2D TestPoint when body/fixtures available. */
function isPointInBody(obj, worldX, worldY) {
    if (!obj || obj.destroyed) return false;
    try {
        if (obj.body) {
            const worldVec = LJS.box2d.vec2dTo(vec2(worldX, worldY));
            const fixtures = typeof obj.getFixtureList === 'function' ? obj.getFixtureList() : null;
            if (Array.isArray(fixtures)) {
                for (const f of fixtures) {
                    if (f && typeof f.TestPoint === 'function' && f.TestPoint(worldVec)) return true;
                }
            } else {
                for (let f = obj.body.GetFixtureList(); f && !LJS.box2d.isNull(f); f = f.GetNext()) {
                    if (typeof f.TestPoint === 'function' && f.TestPoint(worldVec)) return true;
                }
            }
        }
        if (obj.pos && typeof obj.pos.x === 'number' && typeof obj.pos.y === 'number') {
            const dx = worldX - obj.pos.x;
            const dy = worldY - obj.pos.y;
            if (dx * dx + dy * dy <= ERASE_OBJECT_HIT_TOLERANCE * ERASE_OBJECT_HIT_TOLERANCE) return true;
        }
    } catch (_) { /* destroyed body or WASM edge case */ }
    return false;
}

/** Erase a function (operator), prism, eval, copy, or magnet under the cursor. Scans all interactive objects first (point-in-body + small center tolerance); falls back to pointCast. Returns true if one was removed. Undo uses same entry shape as erase-value (serialized + gameWorld). */
export function erasePhysicsObjectAtCursor(worldX, worldY) {
    const ctx = getEvalWorldContext();
    if (!ctx?.gameWorld) return false;
    const interactives = objectRegistry.getAllInteractiveObjects(ctx.gameWorld);
    let obj = null;
    for (const o of interactives) {
        if (!ERASABLE_PHYSICS_OBJECT_TYPES.includes(o.type)) continue;
        if (isPointInBody(o, worldX, worldY)) {
            obj = o;
            break;
        }
    }
    if (!obj) {
        obj = LJS.box2d.pointCast(vec2(worldX, worldY), false);
        if (!obj || !ERASABLE_PHYSICS_OBJECT_TYPES.includes(obj.type)) obj = null;
    }
    if (!obj) return false;
    const serialized = serializeObject(obj);
    pushUndo({ type: 'erase-value', serialized, gameWorld: ctx.gameWorld });
    collisionSystem.removeObject(ctx, obj, null);
    collisionSystem.flushPendingRemovals();
    return true;
}

/** Toggle pin state of an object under the cursor (e.g. prism). Uses pointCast with dynamicOnly=false so pinned (static) objects can be clicked. Returns true if an object was toggled. */
export function togglePinAtCursor(worldX, worldY) {
    const obj = LJS.box2d.pointCast(vec2(worldX, worldY), false);
    if (!obj || obj.pinned === undefined) return false;
    if (typeof obj.setPinned === 'function') {
        obj.setPinned(!obj.pinned);
    } else {
        obj.pinned = !obj.pinned;
        obj.setBodyType(obj.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
    }
    return true;
}

/** Set home of the object under the cursor (e.g. value). Marks its current location as home so it respawns there at next bar if destroyed by lava. Returns true if an object was set. */
export function setHomeAtCursor(worldX, worldY) {
    const obj = LJS.box2d.pointCast(vec2(worldX, worldY), false);
    if (!obj || obj.type !== 'value' || typeof obj.setHome !== 'function') return false;
    obj.setHome();
    return true;
}

/**
 * Toggle cantBePoked on the body under the cursor (static-inclusive cast, like Pin/Home).
 * When true, live poke and replay cursors will not grab this object. Click again to clear.
 * @returns {boolean} true if something was under the cursor
 */
export function toggleNoPokeAtCursor(worldX, worldY) {
    const obj = LJS.box2d.pointCast(vec2(worldX, worldY), false);
    if (!obj) return false;
    obj.cantBePoked = !obj.cantBePoked;
    return true;
}

/** Erase threshold in world units for wall/spring hit-test. */
const ERASE_WALL_SPRING_THRESHOLD = 0.6;

/** Erase a drawn wall under the cursor (distance to segment). Returns true if one was removed. */
export function eraseWallAtCursor(worldX, worldY) {
    const ctx = getEvalWorldContext();
    if (!ctx?.gameWorld?.walls) return false;
    let best = null;
    let bestDist = ERASE_WALL_SPRING_THRESHOLD;
    for (const wall of ctx.gameWorld.walls) {
        if (wall.destroyed) continue;
        const ep = getWallSegmentEndpoints(wall);
        if (!ep) continue;
        const d = pointToSegmentDistance(worldX, worldY, ep.p1.x, ep.p1.y, ep.p2.x, ep.p2.y);
        if (d < bestDist) {
            bestDist = d;
            best = { wall, p1: ep.p1, p2: ep.p2 };
        }
    }
    if (!best) return false;
    const isLava = best.wall.type === 'drawn-lava';
    pushUndo({ type: isLava ? 'erase-lava' : 'erase-wall', p1: best.p1, p2: best.p2, gameWorld: ctx.gameWorld });
    if (best.wall.destroy && !best.wall.destroyed) best.wall.destroy();
    objectRegistry.removeObjectFromCollections(best.wall, ctx.gameWorld);
    return true;
}

/**
 * Erase whatever is under the cursor (recording trail, value, prism/eval/copy/magnet, wall, or spring). Tries in order; returns true if any was removed.
 */
export function eraseAtCursor(worldX, worldY) {
    if (erasePaintStrokeAtCursor(worldX, worldY)) return true;
    if (eraseRecordingAtCursor(worldX, worldY)) return true;
    if (eraseValueAtCursor(worldX, worldY)) return true;
    if (erasePhysicsObjectAtCursor(worldX, worldY)) return true;
    if (eraseWallAtCursor(worldX, worldY)) return true;
    if (eraseSpringAtCursor(worldX, worldY)) return true;
    return false;
}

/** Erase a spring under the cursor (distance to segment between anchors). Returns true if one was removed. */
export function eraseSpringAtCursor(worldX, worldY) {
    const ctx = getEvalWorldContext();
    if (!ctx?.gameWorld?.springs?.length) return false;
    let best = null;
    let bestDist = ERASE_WALL_SPRING_THRESHOLD;
    for (let i = 0; i < ctx.gameWorld.springs.length; i++) {
        const entry = ctx.gameWorld.springs[i];
        let a, b;
        try {
            a = entry.joint?.getAnchorA?.();
            b = entry.joint?.getAnchorB?.();
        } catch (_) { continue; }
        if (!a || !b) continue;
        const ax = typeof a.x === 'number' ? a.x : 0;
        const ay = typeof a.y === 'number' ? a.y : 0;
        const bx = typeof b.x === 'number' ? b.x : 0;
        const by = typeof b.y === 'number' ? b.y : 0;
        const d = pointToSegmentDistance(worldX, worldY, ax, ay, bx, by);
        if (d < bestDist) {
            bestDist = d;
            let length;
            try { length = typeof entry.joint.getLength === 'function' ? entry.joint.getLength() : undefined; } catch (_) {}
            best = {
                entry,
                anchorAWorld: vec2(ax, ay),
                anchorBWorld: vec2(bx, by),
                length,
                gameWorld: ctx.gameWorld
            };
        }
    }
    if (!best) return false;
    pushUndo({ type: 'erase-spring', anchorAWorld: best.anchorAWorld, anchorBWorld: best.anchorBWorld, length: best.length, gameWorld: best.gameWorld });
    destroySpringEntry(ctx.gameWorld, best.entry);
    return true;
}

/**
 * Find the nearest spring to (worldX, worldY) within threshold, without removing it.
 * Returns { entry, length, gameWorld } or null.
 */
export function findSpringAtCursor(worldX, worldY) {
    const ctx = getEvalWorldContext();
    if (!ctx?.gameWorld?.springs?.length) return null;
    let best = null;
    let bestDist = ERASE_WALL_SPRING_THRESHOLD;
    for (let i = 0; i < ctx.gameWorld.springs.length; i++) {
        const entry = ctx.gameWorld.springs[i];
        let a, b;
        try {
            a = entry.joint?.getAnchorA?.();
            b = entry.joint?.getAnchorB?.();
        } catch (_) { continue; }
        if (!a || !b) continue;
        const d = pointToSegmentDistance(worldX, worldY, a.x, a.y, b.x, b.y);
        if (d < bestDist) {
            bestDist = d;
            let length;
            try { length = typeof entry.joint.getLength === 'function' ? entry.joint.getLength() : undefined; } catch (_) {}
            best = { entry, length, gameWorld: ctx.gameWorld };
        }
    }
    return best;
}

/** Start dragging to adjust a spring's natural length. worldY is the cursor Y at press time. */
export function startSpringTensionDrag(entry, worldY, gameWorld) {
    let origLength;
    try { origLength = typeof entry.joint.getLength === 'function' ? entry.joint.getLength() : 1; } catch (_) { origLength = 1; }
    _springTensionDrag = { entry, origLength, startWorldY: worldY, currentLength: origLength, gameWorld };
}

/** Update the spring's natural length based on current cursor Y. Call each frame while dragging. */
export function updateSpringTensionDrag(worldY) {
    if (!_springTensionDrag) return;
    const delta = worldY - _springTensionDrag.startWorldY; // up = positive world Y = shorter
    const newLen = Math.max(0.05, _springTensionDrag.origLength - delta);
    _springTensionDrag.currentLength = newLen;
    try { _springTensionDrag.entry.joint?.setLength?.(newLen); } catch (_) {}
}

/** Commit the tension change and push undo. */
export function endSpringTensionDrag() {
    if (!_springTensionDrag) return;
    const { entry, origLength, currentLength } = _springTensionDrag;
    if (Math.abs(currentLength - origLength) > 1e-4) {
        pushUndo({ type: 'spring-length', entry, oldLength: origLength, newLength: currentLength });
    }
    _springTensionDrag = null;
}

/** Cancel tension drag, restoring the original length. */
export function cancelSpringTensionDrag() {
    if (!_springTensionDrag) return;
    try { _springTensionDrag.entry.joint?.setLength?.(_springTensionDrag.origLength); } catch (_) {}
    _springTensionDrag = null;
}

export function getSpringTensionDrag() { return _springTensionDrag; }

/** World-unit radius used when replay grab misses exact point (replay runs in a slightly different world). */
export const REPLAY_GRAB_RADIUS = 0.7;

/**
 * Return the nearest interactive object whose center is within radius of pos.
 * Used as fallback when replay cursor press pointCast misses (e.g. world drifted).
 * @param {Object} w - Eval World context with gameWorld
 * @param {Vector2} pos - world position
 * @param {number} radius - max distance (world units)
 * @returns {Object|null} nearest object or null
 */
export function getNearestInteractiveInRadius(w, pos, radius) {
    if (!w?.gameWorld) return null;
    const objects = objectRegistry.getAllInteractiveObjects(w.gameWorld);
    let best = null;
    let bestDist2 = radius * radius;
    for (const obj of objects) {
        if (obj.destroyed) continue;
        if (obj.cantBePoked) continue;
        const p = obj.body && typeof obj.body.GetPosition === 'function'
            ? LJS.box2d.vec2From(obj.body.GetPosition())
            : (obj.pos || (obj.x != null && obj.y != null ? { x: obj.x, y: obj.y } : null));
        if (!p || (p.x == null || p.y == null)) continue;
        const dx = p.x - pos.x;
        const dy = p.y - pos.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
            bestDist2 = d2;
            best = obj;
        }
    }
    return best;
}

/** Create a box2d static edge wall segment from world point p1 to p2 and add it to the game world. */
/** Spring joint defaults (Box2dDistanceJoint with soft constraint). */
const springParams = {
    frequencyHz: 1.4,
    // Damping is less fun :-) but 1 means critically damped, it doesn't overshoot/oscillate.
    dampingRatio: 0.0,
};

/** Prism deflection strength (multiplier for boost; 1 = default). */
const prismParams = { prismBoostStrength: 1 };
/** Number of coils for spring visual (half-cycles perpendicular to the line). */
const SPRING_VISUAL_COILS = 8;

function applySpringParamsToWorld(gameWorld) {
    if (!gameWorld?.springs) return;
    for (const entry of gameWorld.springs) {
        try {
            entry.joint?.setFrequency?.(springParams.frequencyHz);
            entry.joint?.setDampingRatio?.(springParams.dampingRatio);
        } catch (_) {}
    }
}

/**
 * Draw a spring-like line between two world positions (wavy segment).
 * @param {Vector2} p1 - start
 * @param {Vector2} p2 - end
 * @param {number} lineWidth
 * @param {Color} color
 */
function drawSpringLine(p1, p2, lineWidth, color) {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) return;
    const nx = -dy / len;
    const ny = dx / len;
    const coilAmplitude = Math.min(0.15, len / (SPRING_VISUAL_COILS * 2));
    const n = Math.max(2, (SPRING_VISUAL_COILS * 4) + 1);
    let prev = vec2(p1.x, p1.y);
    for (let i = 1; i <= n; i++) {
        const t = i / n;
        const x = p1.x + dx * t + nx * coilAmplitude * Math.sin(t * Math.PI * 2 * SPRING_VISUAL_COILS);
        const y = p1.y + dy * t + ny * coilAmplitude * Math.sin(t * Math.PI * 2 * SPRING_VISUAL_COILS);
        const next = vec2(x, y);
        LJS.drawLine(prev, next, lineWidth, color);
        prev = next;
    }
}

/**
 * Create an invisible static body at a world position for anchoring a spring to a point.
 * @param {Vector2} worldPos
 * @returns {Object} Box2dStaticObject (tiny, transparent)
 */
function createSpringAnchorBody(worldPos) {
    const size = vec2(0.02, 0.02);
    const color = hsl(0, 0, 0, 0);
    const anchor = new LJS.Box2dStaticObject(worldPos, size, 0, 0, color);
    anchor.type = 'spring-anchor';
    return anchor;
}

/**
 * Create a spring (distance joint with frequency/damping) between two bodies.
 * Either body can be an object or null; if null, a static anchor is created at the given world position.
 * @param {Object} gameWorld - must have .springs array
 * @param {Object|null} objectA - Box2dObject or null (then anchor at anchorAWorld)
 * @param {Object|null} objectB - Box2dObject or null (then anchor at anchorBWorld)
 * @param {Vector2} anchorAWorld - world position for A end
 * @param {Vector2} anchorBWorld - world position for B end
 * @param {number} [naturalLength] - rest length of the spring (if omitted, uses distance between anchors)
 * @param {boolean} [skipUndo] - if true, do not push undo (e.g. when restoring from undo erase-spring)
 * @returns {{ joint: Object, anchorA?: Object, anchorB?: Object } | null}
 */
export function createSpringConstraint(gameWorld, objectA, objectB, anchorAWorld, anchorBWorld, naturalLength, skipUndo = false) {
    if (!gameWorld || !gameWorld.springs) return null;
    const bodyA = objectA || createSpringAnchorBody(anchorAWorld);
    const bodyB = objectB || createSpringAnchorBody(anchorBWorld);
    if (bodyA === bodyB) return null;
    if (!bodyA.body || !bodyB.body) return null;
    try {
        const joint = new LJS.Box2dDistanceJoint(bodyA, bodyB, anchorAWorld, anchorBWorld);
        joint.setFrequency(springParams.frequencyHz);
        joint.setDampingRatio(springParams.dampingRatio);
        if (typeof naturalLength === 'number' && Number.isFinite(naturalLength) && naturalLength > 0 && typeof joint.setLength === 'function') {
            joint.setLength(naturalLength);
        }
        const entry = { joint, anchorA: objectA ? null : bodyA, anchorB: objectB ? null : bodyB };
        gameWorld.springs.push(entry);
        if (_captureMode) _captureGroupSprings.push(entry);
        if (!skipUndo) pushUndo({ type: 'spring', springEntry: entry });
        return entry;
    } catch (_) {
        if (!objectA && bodyA.destroy) bodyA.destroy();
        if (!objectB && bodyB.destroy) bodyB.destroy();
        return null;
    }
}

/**
 * Destroy all spring joints and any anchor bodies. Call before clearing the scene.
 * @param {Object} gameWorld - has .springs array
 */
export function destroyAllSprings(gameWorld) {
    if (!gameWorld?.springs) return;
    for (const entry of gameWorld.springs) {
        try {
            if (entry.joint?.destroy) entry.joint.destroy();
        } catch (_) {}
        if (entry.anchorA?.destroy && !entry.anchorA.destroyed) entry.anchorA.destroy();
        if (entry.anchorB?.destroy && !entry.anchorB.destroyed) entry.anchorB.destroy();
    }
    gameWorld.springs.length = 0;
}

/**
 * Restore springs from snapshot data. createdObjects is in same order as snapshot.objects.
 * @param {Object} gameWorld - has .springs array
 * @param {Array} springsData - array of { indexA, indexB, worldAnchorA, worldAnchorB, length? }
 * @param {Array} createdObjects - objects created by deserializeGameWorld in order
 */
export function restoreSprings(gameWorld, springsData, createdObjects) {
    if (!gameWorld?.springs || !Array.isArray(springsData) || !Array.isArray(createdObjects)) return;
    for (const entry of springsData) {
        const objA = (entry.indexA >= 0 && entry.indexA < createdObjects.length) ? createdObjects[entry.indexA] : null;
        const objB = (entry.indexB >= 0 && entry.indexB < createdObjects.length) ? createdObjects[entry.indexB] : null;
        const a = entry.worldAnchorA;
        const b = entry.worldAnchorB;
        const anchorA = vec2(typeof a?.x === 'number' ? a.x : 0, typeof a?.y === 'number' ? a.y : 0);
        const anchorB = vec2(typeof b?.x === 'number' ? b.x : 0, typeof b?.y === 'number' ? b.y : 0);
        const naturalLength = typeof entry.length === 'number' && Number.isFinite(entry.length) ? entry.length : undefined;
        createSpringConstraint(gameWorld, objA, objB, anchorA, anchorB, naturalLength);
    }
}

const CHECKPOINT_STATIC_MATCH_EPS = 0.08;

function nearSameCheckpointPoint(a, b, eps = CHECKPOINT_STATIC_MATCH_EPS) {
    if (!a || !b || typeof a.x !== 'number' || typeof a.y !== 'number') return false;
    if (typeof b.x !== 'number' || typeof b.y !== 'number') return false;
    return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

function staticSnapshotEntryMatchesLiveObject(entry, obj) {
    if (!entry || !obj || obj.destroyed) return false;
    if (entry.type !== obj.type) return false;
    if (entry.type === 'drawn-wall' || entry.type === 'drawn-lava') {
        const e1 = entry.worldP1;
        const e2 = entry.worldP2;
        const so = serializeObject(obj);
        const s1 = so.worldP1;
        const s2 = so.worldP2;
        if (e1 && e2 && s1 && s2) {
            return (nearSameCheckpointPoint(e1, s1) && nearSameCheckpointPoint(e2, s2))
                || (nearSameCheckpointPoint(e1, s2) && nearSameCheckpointPoint(e2, s1));
        }
    }
    if (entry.type === 'water-wheel') {
        const so = serializeObject(obj);
        const ew = entry.wheelCenter;
        const sw = so.wheelCenter;
        if (ew && sw && nearSameCheckpointPoint(ew, sw, 0.06)) {
            const er = typeof entry.wheelRadius === 'number' ? entry.wheelRadius : 0;
            const sr = typeof so.wheelRadius === 'number' ? so.wheelRadius : 0;
            return Math.abs(er - sr) < 0.06;
        }
    }
    return false;
}

function findLiveStaticForCheckpointEntry(entry, gameWorld) {
    if (!entry || !isCheckpointLevelStaticType(entry.type) || !gameWorld) return null;
    const objs = objectRegistry.getAllRenderableObjects(gameWorld) || [];
    for (const o of objs) {
        if (staticSnapshotEntryMatchesLiveObject(entry, o)) return o;
    }
    return null;
}

/**
 * Restore springs using live level geometry (walls / lava / wheels) + freshly deserialized dynamic bodies.
 * @param {Map<number, object>} dynamicIndexToObj - checkpoint.objects index -> body from deserialize
 */
function restoreSpringsFromCheckpointKeepingLevelStatics(gameWorld, springsData, checkpointObjectEntries, dynamicIndexToObj) {
    if (!gameWorld?.springs || !Array.isArray(springsData) || !Array.isArray(checkpointObjectEntries)) return;
    const resolve = (idx) => {
        if (idx == null || idx < 0) return null;
        const ent = checkpointObjectEntries[idx];
        if (!ent || !isPersistedEvalWorldType(ent.type)) return null;
        if (isCheckpointLevelStaticType(ent.type)) {
            return findLiveStaticForCheckpointEntry(ent, gameWorld);
        }
        return dynamicIndexToObj.get(idx) ?? null;
    };
    for (const entry of springsData) {
        const objA = resolve(entry.indexA);
        const objB = resolve(entry.indexB);
        const a = entry.worldAnchorA;
        const b = entry.worldAnchorB;
        const anchorA = vec2(typeof a?.x === 'number' ? a.x : 0, typeof a?.y === 'number' ? a.y : 0);
        const anchorB = vec2(typeof b?.x === 'number' ? b.x : 0, typeof b?.y === 'number' ? b.y : 0);
        const naturalLength = typeof entry.length === 'number' && Number.isFinite(entry.length) ? entry.length : undefined;
        createSpringConstraint(gameWorld, objA, objB, anchorA, anchorB, naturalLength);
    }
}

/**
 * @param {Vector2} p1 - world start
 * @param {Vector2} p2 - world end
 * @param {Object} gameWorld
 * @param {boolean} [skipUndo] - if true, do not push undo (e.g. when creating tunnel, one tunnel undo is pushed instead)
 * @param {boolean} [isTunnelPart] - if true, wall is part of a tunnel; dragged objects do not phase through it
 */
/**
 * Shared constructor for drawn-wall and drawn-lava segments.
 * @param {'drawn-wall'|'drawn-lava'} type
 * @param {Vector2} p1 - world start
 * @param {Vector2} p2 - world end
 * @param {Object} gameWorld
 * @param {{ skipUndo?: boolean, isTunnelPart?: boolean }} [opts]
 * @returns {Object|null}
 */
function createLineSegment(type, p1, p2, gameWorld, { skipUndo = false, isTunnelPart = false } = {}) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld) return null;
    const len = p1.distance(p2);
    if (len < 0.1) return null;
    const mid = vec2((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
    const half = len / 2;
    // Engine angle: local +x is drawn as (cos(-angle), sin(-angle)); Box2D gets -angle. Use -atan2(dy,dx) so segment aligns with (p2-p1).
    const angle = -Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const localP1 = vec2(-half, 0);
    const localP2 = vec2(half, 0);
    const isLava = type === 'drawn-lava';
    const color = isLava ? hsl(0.08, 0.9, 0.5) : hsl(0.54, 1, 0.72);
    const obj = new LJS.Box2dStaticObject(mid, vec2(len, 0.3), 0, angle, color);
    obj.type = type;
    obj.lineColor = color;
    obj.lineWidth = isLava ? 0.16 : 0.18;
    if (!isLava) obj.isDragThroughWall = !isTunnelPart;
    // addEdgeList (not addEdge) so the segment is pushed to edgeLists and drawFixtures renders it
    obj.addEdgeList([localP1, localP2], 0, 0.5, 0.2);
    if (!isLava) applyDrawnWallCollisionCategory(obj);
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    if (_captureMode) _captureGroupObjects.push(obj);
    if (!skipUndo) pushUndo({ type: isLava ? 'lava' : 'wall', [isLava ? 'lava' : 'wall']: obj });
    return obj;
}

export function createWallSegment(p1, p2, gameWorld, skipUndo = false, isTunnelPart = false) {
    return createLineSegment('drawn-wall', p1, p2, gameWorld, { skipUndo, isTunnelPart });
}

/**
 * Create a lava segment (collidable, destroys values on contact; values with home respawn at home at next bar).
 * @param {Vector2} p1 - world start
 * @param {Vector2} p2 - world end
 * @param {Object} gameWorld
 * @param {boolean} [skipUndo] - if true, do not push undo
 * @returns {Object|null} the lava segment object, or null
 */
export function createLavaSegment(p1, p2, gameWorld, skipUndo = false) {
    return createLineSegment('drawn-lava', p1, p2, gameWorld, { skipUndo });
}

/** How much to extend the tunnel segment past the drag endpoints (each end). */
const TUNNEL_END_EXTEND = 0.0;

/**
 * Create a tunnel: two parallel wall segments offset from the line p1–p2, slightly longer and spaced for values.
 * @param {Vector2} p1 - world start
 * @param {Vector2} p2 - world end
 * @param {Object} gameWorld
 * @param {boolean} [skipUndo] - if true, do not push undo (e.g. when restoring from undo erase-tunnel)
 * @returns {{ left: Object, right: Object } | null} the two wall objects, or null
 */
export function createTunnelSegment(p1, p2, gameWorld, skipUndo = false) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld) return null;
    const len = p1.distance(p2);
    if (len < 0.1) return null;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const alongX = dx / len;
    const alongY = dy / len;
    const perpX = -dy / len;
    const perpY = dx / len;
    const halfGap = getTunnelHalfGap();
    const p1Ext = vec2(p1.x - alongX * TUNNEL_END_EXTEND, p1.y - alongY * TUNNEL_END_EXTEND);
    const p2Ext = vec2(p2.x + alongX * TUNNEL_END_EXTEND, p2.y + alongY * TUNNEL_END_EXTEND);
    const leftA = vec2(p1Ext.x + perpX * halfGap, p1Ext.y + perpY * halfGap);
    const leftB = vec2(p2Ext.x + perpX * halfGap, p2Ext.y + perpY * halfGap);
    const rightA = vec2(p1Ext.x - perpX * halfGap, p1Ext.y - perpY * halfGap);
    const rightB = vec2(p2Ext.x - perpX * halfGap, p2Ext.y - perpY * halfGap);
    const left = createWallSegment(leftA, leftB, gameWorld, true, true);
    const right = createWallSegment(rightA, rightB, gameWorld, true, true);
    if (left && right) {
        if (!skipUndo) pushUndo({ type: 'tunnel', left, right });
        return { left, right };
    }
    return null;
}

/**
 * Spawn a motor-driven water wheel: center at first click, radius = drag distance to release point.
 * Spins at 1 revolution per musical bar (see musicTiming.getBarDuration).
 * @param {Vector2} center
 * @param {Vector2} rimPoint - world point at drag release (radius = distance from center)
 * @param {Object} gameWorld
 * @param {boolean} [skipUndo]
 * @returns {Object|null} the wheel Box2dObject, or null
 */
export function createWaterWheel(center, rimPoint, gameWorld, skipUndo = false) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld || !center || !rimPoint) return null;
    const radius = center.distance(rimPoint);
    if (radius < 0.08) return null;
    const color = hsl(0.52, 0.9, 0.55);
    const wheel = buildWaterWheelBody(LJS, vec2(center.x, center.y), radius, color);
    const barDur = Math.max(0.01, musicTiming.getBarDuration());
    const omega = (2 * Math.PI) / barDur;
    attachWaterWheelMotor(LJS, Game.groundObject, wheel, vec2(center.x, center.y), omega);
    objectRegistry.addObjectToAppropriateCollection(wheel, gameWorld);
    if (_captureMode) _captureGroupObjects.push(wheel);
    if (!skipUndo) pushUndo({ type: 'water-wheel', wheel });
    return wheel;
}

/** @param {string|undefined} s */
function normalizeWaterWheelPaddleStyleForBuild(s) {
    if (s === 'L' || s === 'T') return s;
    return '*';
}

function normalizeWaterWheelPhaseArray(src, n) {
    const out = defaultPaddlePhaseOffsets(n);
    if (Array.isArray(src)) {
        for (let i = 0; i < Math.min(n, src.length); i++) out[i] = src[i];
    }
    rezeroPaddlePhaseOffsets(out);
    return out;
}

/**
 * Replace a water wheel with a new body (same physics idiom as undo/erase). Preserves pose, velocities, and motor speed.
 * @param {Object} gameWorld
 * @param {Object} oldWheel
 * @param {Object} [options]
 * @returns {Object|null} new wheel
 */
function rebuildWaterWheelInPlace(gameWorld, oldWheel, options = {}) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld || !oldWheel || oldWheel.destroyed) return null;
    const pos = LJS.box2d.vec2From(oldWheel.body.GetPosition());
    const bodyAng = oldWheel.body.GetAngle();
    const lv = oldWheel.getLinearVelocity();
    const av = oldWheel.getAngularVelocity();
    const col = oldWheel.color;
    let omega = (2 * Math.PI) / Math.max(0.01, musicTiming.getBarDuration());
    try {
        if (oldWheel.waterWheelJoint?.getMotorSpeed) omega = oldWheel.waterWheelJoint.getMotorSpeed();
    } catch (_) { /* keep default omega */ }
    const n = options.numPaddles != null
        ? Math.min(20, Math.max(1, Math.floor(options.numPaddles)))
        : oldWheel.waterWheelNumPaddles;
    const style = options.paddleStyle != null ? options.paddleStyle : (oldWheel.waterWheelPaddleStyle || '*');
    let phases;
    let skipRezeroBuild = false;
    if (options.paddlePhaseOffsets != null) {
        phases = options.paddlePhaseOffsets.slice();
        skipRezeroBuild = options.skipRezeroPhases === true;
        if (!skipRezeroBuild) rezeroPaddlePhaseOffsets(phases);
    } else {
        phases = normalizeWaterWheelPhaseArray(oldWheel.waterWheelPaddlePhaseOffsets, n);
    }
    const rad = options.radius != null ? options.radius : oldWheel.wheelRadius;
    destroyWaterWheelMotor(oldWheel);
    objectRegistry.removeObjectFromCollections(oldWheel, gameWorld);
    oldWheel.destroy();
    const wheel = buildWaterWheelBody(LJS, vec2(pos.x, pos.y), rad, col, {
        numPaddles: n,
        paddleStyle: normalizeWaterWheelPaddleStyleForBuild(style),
        paddlePhaseOffsets: phases,
        skipRezeroPhases: skipRezeroBuild
    });
    wheel.body.SetTransform(LJS.box2d.vec2dTo(vec2(pos.x, pos.y)), bodyAng);
    wheel.pos = vec2(pos.x, pos.y);
    wheel.angle = -bodyAng;
    wheel.setLinearVelocity(lv);
    wheel.setAngularVelocity(av);
    attachWaterWheelMotor(LJS, Game.groundObject, wheel, vec2(pos.x, pos.y), omega);
    wheel.wheelCenter = vec2(pos.x, pos.y);
    objectRegistry.addObjectToAppropriateCollection(wheel, gameWorld);
    return wheel;
}

function setWallSegmentWorldEndpoints(wall, p1, p2) {
    if (!wall?.destroyAllFixtures || (wall.type !== 'drawn-wall' && wall.type !== 'drawn-lava')) return false;
    const len = p1.distance(p2);
    if (len < 0.1) return false;
    const mid = vec2((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
    const half = len / 2;
    const bodyAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const objAngle = -bodyAngle;
    const localP1 = vec2(-half, 0);
    const localP2 = vec2(half, 0);
    wall.edgeLists = [];
    wall.destroyAllFixtures();
    wall.size = vec2(len, 0.3);
    wall.body.SetTransform(LJS.box2d.vec2dTo(mid), bodyAngle);
    wall.pos = mid;
    wall.angle = objAngle;
    wall.addEdgeList([localP1, localP2], 0, 0.5, 0.2);
    if (wall.type === 'drawn-wall') applyDrawnWallCollisionCategory(wall);
    return true;
}

function getWaterWheelPaddleAnchorsWorld(wheel) {
    const pos = LJS.box2d.vec2From(wheel.body.GetPosition());
    const r = wheel.wheelRadius;
    const innerR = r * 0.2;
    const outerR = r * 0.94;
    const rMid = (innerR + outerR) * 0.5;
    const n = wheel.waterWheelNumPaddles || 8;
    const phases = wheel.waterWheelPaddlePhaseOffsets || defaultPaddlePhaseOffsets(n);
    const baseStep = (2 * Math.PI) / n;
    const positions = [];
    for (let i = 0; i < n; i++) {
        const theta = (i + 0.5) * baseStep + (phases[i] || 0);
        positions.push(vec2(pos.x + Math.cos(theta) * rMid, pos.y + Math.sin(theta) * rMid));
    }
    return { center: pos, positions };
}

function pickPaddleIndexNearWorld(wheel, worldPos) {
    const { positions } = getWaterWheelPaddleAnchorsWorld(wheel);
    let best = -1;
    let bestD = 0.42;
    for (let i = 0; i < positions.length; i++) {
        const d = worldPos.distance(positions[i]);
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

function layoutAdjustWheelPanel(screenCx, screenCy) {
    const panelW = 196;
    const panelH = 78;
    const left = Math.round(screenCx - panelW / 2);
    const top = Math.round(screenCy - 118);
    const panelRect = { left, top, width: panelW, height: panelH };
    const starRect = { left: left + 6, top: top + 6, width: 24, height: 24 };
    const lRect = { left: left + 34, top: top + 6, width: 24, height: 24 };
    const tRect = { left: left + 62, top: top + 6, width: 24, height: 24 };
    const resizeRect = { left: left + 90, top: top + 4, width: 28, height: 28 };
    const dirRect = { left: left + 122, top: top + 4, width: 28, height: 28 };
    const countRects = [];
    let x = left + 6;
    const rowY = top + 40;
    for (let i = 0; i < ADJUST_WHEEL_COUNT_CHOICES.length; i++) {
        const n = ADJUST_WHEEL_COUNT_CHOICES[i];
        countRects.push({ n, left: x, top: rowY, width: 18, height: 18 });
        x += 20;
    }
    return { panelRect, starRect, lRect, tRect, resizeRect, dirRect, countRects };
}

/**
 * @returns {boolean} true if the press was consumed by the adjust tool
 */
export function handleAdjustToolPress(screenX, screenY, worldPos, gameWorld) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld || !worldPos) return false;
    if (adjustWheelTarget && adjustWheelPanelLayout) {
        const L = adjustWheelPanelLayout;
        if (pointInRect(screenX, screenY, L.panelRect)) {
            if (pointInRect(screenX, screenY, L.starRect)) {
                const nw = rebuildWaterWheelInPlace(gameWorld, adjustWheelTarget, { paddleStyle: '*' });
                if (nw) adjustWheelTarget = nw;
                return true;
            }
            if (pointInRect(screenX, screenY, L.lRect)) {
                const nw = rebuildWaterWheelInPlace(gameWorld, adjustWheelTarget, { paddleStyle: 'L' });
                if (nw) adjustWheelTarget = nw;
                return true;
            }
            if (pointInRect(screenX, screenY, L.tRect)) {
                const nw = rebuildWaterWheelInPlace(gameWorld, adjustWheelTarget, { paddleStyle: 'T' });
                if (nw) adjustWheelTarget = nw;
                return true;
            }
            if (pointInRect(screenX, screenY, L.dirRect)) {
                const j = adjustWheelTarget.waterWheelJoint;
                if (j?.getMotorSpeed && j.setMotorSpeed) {
                    try {
                        j.setMotorSpeed(-j.getMotorSpeed());
                    } catch (_) { /* joint may be invalid */ }
                }
                return true;
            }
            if (pointInRect(screenX, screenY, L.resizeRect)) {
                adjustWheelActiveDrag = { mode: 'resize', wheel: adjustWheelTarget };
                return true;
            }
            for (const cr of L.countRects) {
                if (pointInRect(screenX, screenY, cr)) {
                    const nw = rebuildWaterWheelInPlace(gameWorld, adjustWheelTarget, { numPaddles: cr.n });
                    if (nw) adjustWheelTarget = nw;
                    return true;
                }
            }
            return true;
        }
    }
    if (adjustWheelTarget && !adjustWheelTarget.destroyed) {
        const pi = pickPaddleIndexNearWorld(adjustWheelTarget, worldPos);
        if (pi >= 0) {
            const c = LJS.box2d.vec2From(adjustWheelTarget.body.GetPosition());
            const a0 = Math.atan2(worldPos.y - c.y, worldPos.x - c.x);
            adjustWheelActiveDrag = {
                mode: 'paddle',
                wheel: adjustWheelTarget,
                paddleIndex: pi,
                startMouseAngle: a0,
                startPhase: adjustWheelTarget.waterWheelPaddlePhaseOffsets[pi] || 0
            };
            return true;
        }
    }
    const hit = LJS.box2d.pointCast(worldPos);
    if (hit && hit.type === 'water-wheel') {
        adjustWheelTarget = hit;
        adjustWheelActiveDrag = null;
        return true;
    }
    adjustWheelTarget = null;
    adjustWheelPanelLayout = null;
    return false;
}

export function updateAdjustToolDrag(worldPos) {
    if (!adjustWheelActiveDrag || !worldPos || !w?.gameWorld) return;
    const d = adjustWheelActiveDrag;
    if (d.mode === 'resize' && d.wheel && !d.wheel.destroyed) {
        const c = LJS.box2d.vec2From(d.wheel.body.GetPosition());
        const newR = Math.max(WATER_WHEEL_MIN_RADIUS, c.distance(worldPos));
        const nw = rebuildWaterWheelInPlace(w.gameWorld, d.wheel, { radius: newR });
        if (nw) {
            adjustWheelTarget = nw;
            adjustWheelActiveDrag.wheel = nw;
        }
        return;
    }
    if (d.mode === 'paddle' && d.wheel && !d.wheel.destroyed) {
        const c = LJS.box2d.vec2From(d.wheel.body.GetPosition());
        const a1 = Math.atan2(worldPos.y - c.y, worldPos.x - c.x);
        let delta = a1 - d.startMouseAngle;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        const phases = d.wheel.waterWheelPaddlePhaseOffsets.slice();
        phases[d.paddleIndex] = d.startPhase + delta;
        const nw = rebuildWaterWheelInPlace(w.gameWorld, d.wheel, { paddlePhaseOffsets: phases, skipRezeroPhases: true });
        if (nw) {
            adjustWheelTarget = nw;
            adjustWheelActiveDrag.wheel = nw;
        }
    }
}

export function endAdjustToolDrag() {
    adjustWheelActiveDrag = null;
}

function tryPickMoveWallHandle(worldPos, gameWorld) {
    if (!worldPos || !gameWorld) return null;
    // Pick by distance to handles (same geometry as the teal move-tool gizmos). Do not require
    // pointCast to hit the thin rotated wall fixture first — axis-aligned handle quads extend past
    // the physics box at segment ends, so clicks on the visible handles often missed TestPoint.
    let best = null;
    let bestD = MOVE_TOOL_HANDLE_RADIUS_WORLD;
    const walls = objectRegistry.getAllWalls(gameWorld);
    for (const wall of walls) {
        if (wall.destroyed || (wall.type !== 'drawn-wall' && wall.type !== 'drawn-lava')) continue;
        const ep = getWallSegmentEndpoints(wall);
        if (!ep) continue;
        const mid = vec2((ep.p1.x + ep.p2.x) / 2, (ep.p1.y + ep.p2.y) / 2);
        const handles = [
            { id: 'p1', pos: ep.p1 },
            { id: 'p2', pos: ep.p2 },
            { id: 'mid', pos: mid }
        ];
        for (const h of handles) {
            const dist = worldPos.distance(h.pos);
            if (dist < bestD) {
                bestD = dist;
                best = { wall, handle: h.id, p1: vec2(ep.p1.x, ep.p1.y), p2: vec2(ep.p2.x, ep.p2.y) };
            }
        }
    }
    return best;
}

/**
 * @returns {boolean} true if consumed
 */
export function handleMoveToolPress(screenX, screenY, worldPos, gameWorld) {
    if (!w?.gameWorld || !gameWorld || gameWorld !== w.gameWorld || !worldPos) return false;
    const wh = tryPickMoveWallHandle(worldPos, gameWorld);
    if (wh) {
        moveToolDrag = {
            kind: 'wall',
            wall: wh.wall,
            handle: wh.handle,
            p1: wh.p1,
            p2: wh.p2,
            lastWorld: vec2(worldPos.x, worldPos.y)
        };
        return true;
    }
    const dynHit = LJS.box2d.pointCast(worldPos);
    if (dynHit && dynHit.type === 'water-wheel') {
        moveToolDrag = {
            kind: 'wheel',
            wheel: dynHit,
            lastWorld: vec2(worldPos.x, worldPos.y)
        };
        return true;
    }
    ensurePaintLayersHydrated();
    const paintHit = findNearestPaintStrokeHit(worldPos.x, worldPos.y, PAINT_HIT_DIST_WORLD);
    if (paintHit) {
        const layer = paintLayers[paintHit.layerIndex];
        if (layer) {
            const ox = layer.offset?.x ?? 0;
            const oy = layer.offset?.y ?? 0;
            moveToolDrag = {
                kind: 'paint-layer',
                layerIndex: paintHit.layerIndex,
                startWorld: vec2(worldPos.x, worldPos.y),
                offsetAtStart: vec2(ox, oy)
            };
            return true;
        }
    }
    const recHit = mouseRecorderSystem.findReplayRecordingNearWorld(worldPos.x, worldPos.y, 0.62);
    if (recHit && recHit.recordingIndex != null) {
        const state = mouseRecorderSystem.getState();
        const br = state.allRecordings[recHit.recordingIndex];
        if (br) {
            const ox = br.pathOffset?.x ?? 0;
            const oy = br.pathOffset?.y ?? 0;
            moveToolDrag = {
                kind: 'recording',
                recordingIndex: recHit.recordingIndex,
                startWorld: vec2(worldPos.x, worldPos.y),
                offsetAtStart: vec2(ox, oy)
            };
            return true;
        }
    }
    return false;
}

export function updateMoveToolDrag(worldPos) {
    if (!moveToolDrag || !worldPos) return;
    const d = moveToolDrag;
    if (d.kind === 'wall' && d.wall && !d.wall.destroyed) {
        const dx = worldPos.x - d.lastWorld.x;
        const dy = worldPos.y - d.lastWorld.y;
        let p1 = d.p1;
        let p2 = d.p2;
        if (d.handle === 'p1') {
            p1 = vec2(worldPos.x, worldPos.y);
        } else if (d.handle === 'p2') {
            p2 = vec2(worldPos.x, worldPos.y);
        } else if (d.handle === 'mid') {
            p1 = vec2(d.p1.x + dx, d.p1.y + dy);
            p2 = vec2(d.p2.x + dx, d.p2.y + dy);
        }
        if (setWallSegmentWorldEndpoints(d.wall, p1, p2)) {
            const ep = getWallSegmentEndpoints(d.wall);
            if (ep) {
                d.p1 = vec2(ep.p1.x, ep.p1.y);
                d.p2 = vec2(ep.p2.x, ep.p2.y);
            }
        }
        d.lastWorld = vec2(worldPos.x, worldPos.y);
        return;
    }
    if (d.kind === 'wheel' && d.wheel && !d.wheel.destroyed) {
        const dx = worldPos.x - d.lastWorld.x;
        const dy = worldPos.y - d.lastWorld.y;
        const pos = LJS.box2d.vec2From(d.wheel.body.GetPosition());
        const bodyAng = d.wheel.body.GetAngle();
        const newCx = pos.x + dx;
        const newCy = pos.y + dy;
        const newCenter = vec2(newCx, newCy);
        let omega = (2 * Math.PI) / Math.max(0.01, musicTiming.getBarDuration());
        try {
            if (d.wheel.waterWheelJoint?.getMotorSpeed) omega = d.wheel.waterWheelJoint.getMotorSpeed();
        } catch (_) { /* keep */ }
        destroyWaterWheelMotor(d.wheel);
        d.wheel.body.SetTransform(LJS.box2d.vec2dTo(newCenter), bodyAng);
        d.wheel.pos = newCenter;
        d.wheel.angle = -bodyAng;
        d.wheel.wheelCenter = newCenter;
        attachWaterWheelMotor(LJS, Game.groundObject, d.wheel, newCenter, omega);
        d.lastWorld = vec2(worldPos.x, worldPos.y);
        return;
    }
    if (d.kind === 'recording' && d.recordingIndex != null) {
        const state = mouseRecorderSystem.getState();
        const br = state.allRecordings[d.recordingIndex];
        if (!br || !d.startWorld || !d.offsetAtStart) return;
        if (!br.pathOffset) br.pathOffset = { x: 0, y: 0 };
        br.pathOffset.x = d.offsetAtStart.x + (worldPos.x - d.startWorld.x);
        br.pathOffset.y = d.offsetAtStart.y + (worldPos.y - d.startWorld.y);
    }
    if (d.kind === 'paint-layer' && typeof d.layerIndex === 'number' && d.startWorld && d.offsetAtStart) {
        const layer = paintLayers[d.layerIndex];
        if (!layer) return;
        if (!layer.offset) layer.offset = { x: 0, y: 0 };
        layer.offset.x = d.offsetAtStart.x + (worldPos.x - d.startWorld.x);
        layer.offset.y = d.offsetAtStart.y + (worldPos.y - d.startWorld.y);
    }
}

export function endMoveToolDrag() {
    moveToolDrag = null;
}

export function getDrawWallStart() {
    return drawWallStart;
}

export function setDrawWallStart(worldPos) {
    drawWallStart = worldPos ? vec2(worldPos.x, worldPos.y) : null;
}

export function getWaterWheelDragStart() {
    return waterWheelDragStart;
}

export function setWaterWheelDragStart(worldPos) {
    waterWheelDragStart = worldPos ? vec2(worldPos.x, worldPos.y) : null;
}

export function getDrawLavaStart() {
    return drawLavaStart;
}

export function setDrawLavaStart(worldPos) {
    drawLavaStart = worldPos ? vec2(worldPos.x, worldPos.y) : null;
}

/** World distance from point (px,py) to segment (x1,y1)-(x2,y2). */
function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
    return mouseRecorderSystem.pointToLineDistance(px, py, x1, y1, x2, y2);
}

/** Get world endpoints of a drawn-wall or drawn-lava segment from its body. Returns { p1, p2 } or null. */
function getWallSegmentEndpoints(wall) {
    if (!wall?.body || (wall.type !== 'drawn-wall' && wall.type !== 'drawn-lava')) return null;
    const pos = LJS.box2d.vec2From(wall.body.GetPosition());
    // Body angle theta rotates local +x into world; -GetAngle() would mirror the segment in world Y.
    const theta = typeof wall.body.GetAngle === 'function' ? wall.body.GetAngle() : 0;
    const len = (wall.size && typeof wall.size.x === 'number') ? wall.size.x : 0.1;
    const half = len / 2;
    const cx = Math.cos(theta);
    const sy = Math.sin(theta);
    const p1 = vec2(pos.x - half * cx, pos.y - half * sy);
    const p2 = vec2(pos.x + half * cx, pos.y + half * sy);
    return { p1, p2 };
}

/**
 * Destroy a single spring entry (joint + anchor bodies) and remove from gameWorld.springs.
 * @param {Object} gameWorld
 * @param {Object} entry - { joint, anchorA?, anchorB? }
 */
function destroySpringEntry(gameWorld, entry) {
    const idx = gameWorld.springs?.indexOf(entry);
    if (idx !== -1) gameWorld.springs.splice(idx, 1);
    try { if (entry.joint?.destroy) entry.joint.destroy(); } catch (_) {}
    if (entry.anchorA?.destroy && !entry.anchorA.destroyed) entry.anchorA.destroy();
    if (entry.anchorB?.destroy && !entry.anchorB.destroyed) entry.anchorB.destroy();
}

/** Smoothed oscillation level 0–1, driven by physics object motion (velocity magnitude). Used for visual waves when force cap is off. */
let oscillationSmoothed = 0;
/** Typical max sum of speeds to normalize oscillation (tuned so ~0–1 range when things oscillate). */
const OSCILLATION_SPEED_SCALE = 80;
/** EMA factor for smoothing oscillation (0 = no change, 1 = instant). */
const OSCILLATION_SMOOTH = 0.12;

// --- Screen-space Navier–Stokes–style particle sim (impulses from moving physics objects) ---
const FLUID_GRID_W = 80;
const FLUID_GRID_H = 60;
const FLUID_DIFFUSION = 0.2;
const FLUID_IMPULSE_GAIN = 1.8;
const FLUID_PARTICLE_MAX = 2500;
const FLUID_PARTICLE_LIFE = 1.2;
const FLUID_EMIT_PER_OBJECT_PER_FRAME = 4;
const FLUID_PARTICLE_RADIUS = 1.5;
const FLUID_VELOCITY_COUPLING = 0.4;

// --- Playhead trigger burst particles (screen-space, when playhead hits a value) ---
const TRIGGER_BURST_PARTICLE_COUNT = 18;
const TRIGGER_BURST_PARTICLE_LIFE = 0.42;
const TRIGGER_BURST_PARTICLE_SPEED = 90;
const TRIGGER_BURST_PARTICLE_RADIUS = 2.2;
const TRIGGER_BURST_PARTICLE_MAX = 400;
let triggerBurstParticles = [];

function spawnPlayheadTriggerBursts() {
    const justTriggered = playheadGranular.getJustTriggeredObjects();
    if (justTriggered.length === 0) return;
    for (const obj of justTriggered) {
        if (triggerBurstParticles.length >= TRIGGER_BURST_PARTICLE_MAX) break;
        if (!obj.pos) continue;
        const screenPos = LJS.worldToScreen(obj.pos);
        const n = TRIGGER_BURST_PARTICLE_COUNT;
        for (let i = 0; i < n; i++) {
            const angle = (i / n) * Math.PI * 2 + Math.random() * 0.3;
            const speed = TRIGGER_BURST_PARTICLE_SPEED * (0.6 + Math.random() * 0.4);
            triggerBurstParticles.push({
                x: screenPos.x + (Math.random() - 0.5) * 8,
                y: screenPos.y + (Math.random() - 0.5) * 8,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                life: TRIGGER_BURST_PARTICLE_LIFE,
                lifeMax: TRIGGER_BURST_PARTICLE_LIFE
            });
        }
    }
}

function spawnTriggerBurstAtWorld(worldPos) {
    if (!worldPos || triggerBurstParticles.length >= TRIGGER_BURST_PARTICLE_MAX) return;
    const screenPos = LJS.worldToScreen(worldPos);
    const n = TRIGGER_BURST_PARTICLE_COUNT;
    for (let i = 0; i < n; i++) {
        if (triggerBurstParticles.length >= TRIGGER_BURST_PARTICLE_MAX) break;
        const angle = (i / n) * Math.PI * 2 + Math.random() * 0.3;
        const speed = TRIGGER_BURST_PARTICLE_SPEED * (0.6 + Math.random() * 0.4);
        triggerBurstParticles.push({
            x: screenPos.x + (Math.random() - 0.5) * 8,
            y: screenPos.y + (Math.random() - 0.5) * 8,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life: TRIGGER_BURST_PARTICLE_LIFE,
            lifeMax: TRIGGER_BURST_PARTICLE_LIFE
        });
    }
}

function updateTriggerBurstParticles(dt) {
    for (let i = triggerBurstParticles.length - 1; i >= 0; i--) {
        const p = triggerBurstParticles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.96;
        p.vy *= 0.96;
        p.life -= dt;
        if (p.life <= 0) triggerBurstParticles.splice(i, 1);
    }
}

// --- Lava segment particles (screen-space, emitted along lava segments) ---
const LAVA_PARTICLE_MAX = 280;
const LAVA_PARTICLE_LIFE = 0.6;
const LAVA_EMIT_PER_SEGMENT_PER_FRAME = 2;
let lavaParticles = [];

function updateLavaParticles(gameWorld, dt) {
    const walls = gameWorld?.walls;
    if (walls && walls.length > 0) {
        for (const seg of walls) {
            if (seg.destroyed || seg.type !== 'drawn-lava') continue;
            const ep = getWallSegmentEndpoints(seg);
            if (!ep) continue;
            const n = Math.min(LAVA_EMIT_PER_SEGMENT_PER_FRAME, Math.max(0, LAVA_PARTICLE_MAX - lavaParticles.length));
            for (let i = 0; i < n; i++) {
                const t = Math.random();
                const wx = ep.p1.x + t * (ep.p2.x - ep.p1.x);
                const wy = ep.p1.y + t * (ep.p2.y - ep.p1.y);
                const screenPos = LJS.worldToScreen(vec2(wx, wy));
                lavaParticles.push({
                    x: screenPos.x + (Math.random() - 0.5) * 4,
                    y: screenPos.y,
                    vx: (Math.random() - 0.5) * 20,
                    vy: -30 - Math.random() * 40,
                    life: LAVA_PARTICLE_LIFE,
                    lifeMax: LAVA_PARTICLE_LIFE
                });
            }
        }
    }
    for (let i = lavaParticles.length - 1; i >= 0; i--) {
        const p = lavaParticles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 60 * dt;
        p.life -= dt;
        if (p.life <= 0) lavaParticles.splice(i, 1);
    }
}

function renderLavaParticles() {
    if (lavaParticles.length === 0) return;
    const ctx = LJS.mainContext;
    if (!ctx) return;
    ctx.save();
    for (const p of lavaParticles) {
        const alpha = Math.min(1, p.life / Math.max(0.01, p.lifeMax)) * 0.9;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = LJS.hsl(0.08 + Math.random() * 0.04, 0.9, 0.5).toString();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

let fluidVx = null;
let fluidVy = null;
let fluidVxTmp = null;
let fluidVyTmp = null;
let fluidParticles = [];

function fluidGridSize() {
    return FLUID_GRID_W * FLUID_GRID_H;
}

function ensureFluidGrids() {
    const n = fluidGridSize();
    if (fluidVx && fluidVx.length === n) return;
    fluidVx = new Float32Array(n);
    fluidVy = new Float32Array(n);
    fluidVxTmp = new Float32Array(n);
    fluidVyTmp = new Float32Array(n);
}

function fluidIdx(ix, iy) {
    ix = Math.max(0, Math.min(FLUID_GRID_W - 1, ix | 0));
    iy = Math.max(0, Math.min(FLUID_GRID_H - 1, iy | 0));
    return iy * FLUID_GRID_W + ix;
}

function fluidSampleBilinear(vxGrid, vyGrid, px, py, cw, ch) {
    const fx = (px / cw) * FLUID_GRID_W - 0.5;
    const fy = (py / ch) * FLUID_GRID_H - 0.5;
    const i0 = Math.floor(fx);
    const j0 = Math.floor(fy);
    const tx = fx - i0;
    const ty = fy - j0;
    const i1 = Math.min(i0 + 1, FLUID_GRID_W - 1);
    const j1 = Math.min(j0 + 1, FLUID_GRID_H - 1);
    const a = (1 - tx) * (1 - ty);
    const b = tx * (1 - ty);
    const c = (1 - tx) * ty;
    const d = tx * ty;
    const vx = a * vxGrid[fluidIdx(i0, j0)] + b * vxGrid[fluidIdx(i1, j0)] + c * vxGrid[fluidIdx(i0, j1)] + d * vxGrid[fluidIdx(i1, j1)];
    const vy = a * vyGrid[fluidIdx(i0, j0)] + b * vyGrid[fluidIdx(i0, j1)] + c * vyGrid[fluidIdx(i1, j0)] + d * vyGrid[fluidIdx(i1, j1)];
    return { vx, vy };
}

function diffuseFluidGrid() {
    const k = FLUID_DIFFUSION;
    const w = FLUID_GRID_W;
    const h = FLUID_GRID_H;
    for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
            const idx = j * w + i;
            const im = i > 0 ? i - 1 : i;
            const ip = i < w - 1 ? i + 1 : i;
            const jm = j > 0 ? j - 1 : j;
            const jp = j < h - 1 ? j + 1 : j;
            fluidVxTmp[idx] = fluidVx[idx] + k * (fluidVx[fluidIdx(im, j)] + fluidVx[fluidIdx(ip, j)] + fluidVx[fluidIdx(i, jm)] + fluidVx[fluidIdx(i, jp)] - 4 * fluidVx[idx]);
            fluidVyTmp[idx] = fluidVy[idx] + k * (fluidVy[fluidIdx(im, j)] + fluidVy[fluidIdx(ip, j)] + fluidVy[fluidIdx(i, jm)] + fluidVy[fluidIdx(i, jp)] - 4 * fluidVy[idx]);
        }
    }
    const swap = fluidVx;
    fluidVx = fluidVxTmp;
    fluidVxTmp = swap;
    const swapy = fluidVy;
    fluidVy = fluidVyTmp;
    fluidVyTmp = swapy;
}

function splatImpulse(px, py, vx, vy, cw, ch) {
    const ix = ((px / cw) * FLUID_GRID_W) | 0;
    const iy = ((py / ch) * FLUID_GRID_H) | 0;
    const g = FLUID_IMPULSE_GAIN;
    for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
            const idx = fluidIdx(ix + di, iy + dj);
            fluidVx[idx] += vx * g * 0.2;
            fluidVy[idx] += vy * g * 0.2;
        }
    }
}

function updateFluidSim(gameWorld, dt) {
    if (!evalVisualParams.valueWaterParticles) {
        if (fluidParticles.length > 0) fluidParticles.length = 0;
        return;
    }
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    ensureFluidGrids();
    diffuseFluidGrid(); // viscosity: spread existing velocity before adding new impulses

    const objects = gameWorld?.physicsObjects ?? [];
    for (const obj of objects) {
        if (obj.destroyed || !obj.body || !obj.pos) continue;
        const vel = obj.getLinearVelocity ? obj.getLinearVelocity() : null;
        if (!vel) continue;
        const screenPos = LJS.worldToScreen(obj.pos);
        const screenVel = LJS.worldToScreenDelta(vel);
        splatImpulse(screenPos.x, screenPos.y, screenVel.x, screenVel.y, cw, ch);
    }

    const speedScale = 80;
    for (const obj of objects) {
        if (obj.destroyed || !obj.body || !obj.pos) continue;
        const vel = obj.getLinearVelocity ? obj.getLinearVelocity() : null;
        if (!vel) continue;
        const screenPos = LJS.worldToScreen(obj.pos);
        const screenVel = LJS.worldToScreenDelta(vel);
        const speed = Math.min(1, (vel.length?.() ?? Math.hypot(vel.x, vel.y)) / speedScale);
        const n = Math.max(0, (FLUID_EMIT_PER_OBJECT_PER_FRAME * (0.3 + speed)) | 0);
        for (let i = 0; i < n; i++) {
            if (fluidParticles.length >= FLUID_PARTICLE_MAX) break;
            const jitter = 3;
            const px = screenPos.x + (Math.random() - 0.5) * jitter;
            const py = screenPos.y + (Math.random() - 0.5) * jitter;
            const sampled = fluidSampleBilinear(fluidVx, fluidVy, px, py, cw, ch);
            fluidParticles.push({
                x: px,
                y: py,
                vx: screenVel.x * 0.5 + sampled.vx,
                vy: screenVel.y * 0.5 + sampled.vy,
                life: FLUID_PARTICLE_LIFE,
                lifeMax: FLUID_PARTICLE_LIFE
            });
        }
    }

    const coupling = FLUID_VELOCITY_COUPLING;
    for (let i = fluidParticles.length - 1; i >= 0; i--) {
        const p = fluidParticles[i];
        p.life -= dt;
        if (p.life <= 0) {
            fluidParticles.splice(i, 1);
            continue;
        }
        const sampled = fluidSampleBilinear(fluidVx, fluidVy, p.x, p.y, cw, ch);
        p.vx += (sampled.vx - p.vx) * coupling;
        p.vy += (sampled.vy - p.vy) * coupling;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
    }
}

/**
 * Register a callback invoked before each object removal in the Eval World.
 * @param {Function} fn - (obj, remainingObj) => void; remainingObj is the merged/surviving object when one is removed into another, or null
 */
export function setBeforeRemoveObjectCallback(fn) {
    beforeRemoveObjectCallback = fn;
}

export function setBeforeClearAllCallback(fn) {
    beforeClearAllCallback = fn;
}

/**
 * Initialize the Eval World scene: game world, collision callbacks, a few value boxes, mouse recorder.
 * Called from Scenes.loadScene(11).
 */
export function initEvalWorldScene() {
    const gameArea = { x: 0, y: 0, width: 40, height: 30 };
    const gameWorld = {
        anchoredObjects: [],
        physicsObjects: [],
        ghostObjects: [],
        walls: [],
        barSeconds: 0,
        gameArea
    };
    objectRegistry.ensureCommonFields(gameWorld, gameArea);
    w = { gameWorld, gameArea, prismImpulseArrows: [], prismParams };
    w.onOutput = (outObj, value) => {
        if (getCurrentLevelTag() === 'NOT') {
            notPuzzlePanelVisible = true;
        }
        if (notPuzzleState && notPuzzleState.active && notPuzzleState.outPort === outObj) {
            const idx = notPuzzleState.currentIndex;
            if (idx >= 0 && idx < NOT_PUZZLE_TESTS.length) {
                const test = NOT_PUZZLE_TESTS[idx];
                const actual = !!value;
                notPuzzleResults[idx] = {
                    input: test.input,
                    expected: test.expected,
                    actual,
                    passed: actual === !!test.expected
                };
                notPuzzleState.currentIndex++;
            }
        }
    };

    collisionSystem.setGameContext(w);
    collisionSystem.setBeforeRemoveFn((ctx, obj, remainingObj) => {
        if (beforeRemoveObjectCallback) beforeRemoveObjectCallback(obj, remainingObj);
    });
    collisionSystem.setRemoveObjectFn((ctx, obj) => {
        collisionSystem.cleanupObject(obj);
        if (obj.destroy && !obj.destroyed) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, ctx.gameWorld);
    });
    // Eval results are never recorded: the recording already has the eval and inputs; the result spawn is implied.
    collisionSystem.setEvalResultSpawnFn((pos, result, gameWorld) => {
        isReplayingSpawnEvents = true;
        spawnValueBoxAtCursor(pos, result, gameWorld);
        isReplayingSpawnEvents = false;
    });
    collisionSystem.setGoHomeRespawnFn((gameWorld, homePos, homeAngle, valueData, color) => {
        const obj = new LogicalValueObject(homePos, SMALL_EMPTY_VALUE_SIZE, valueData);
        if (color && obj.color && typeof obj.color.set === 'function') obj.color.set(color.r, color.g, color.b, color.a);
        obj.homePosition = vec2(homePos.x, homePos.y);
        obj.homeAngle = homeAngle != null ? homeAngle : 0;
        objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    });
    collisionSystem.setBarNumberFn(() => musicTiming.getBarNumber());

    musicTiming.reset();
    mouseRecorderSystem.resetState();
    evalWorldCheckpointSnapshot = null;
    resetPaintLayersToDefault();
    shapeMelody.resetForScene();
    looperSystem.init();
    _looperRecordingStartTotalTime = 0;
    _pedalRejectedFlash.clear();
    pedalAudio.clearAll();
    pedalAudio.warmUpMic(); // pre-warm mic so first recording starts with no getUserMedia delay
    registerEvalWorldGlobals();

    // Default objects are spawned only if no saved snapshot exists (see below).

    // Tweakpane: mic echo playback volume
    if (evalWorldPane) {
        evalWorldPane.dispose();
        evalWorldPane = null;
    }
    evalWorldBarDurationParamsRef = null;
    evalWorldPane = new Pane({ title: 'Eval World' });

    // Poke tool: grab null, launch velocity from history, joint strength
    const pokeFolder = evalWorldPane.addFolder({ title: 'Poke', expanded: false });
    pokeFolder.addBinding(pokeParams, 'grabNull', { label: 'Grab null' });
    pokeFolder.addBinding(pokeParams, 'useLaunchVelocityFromHistory', { label: 'Launch velocity from mouse path' });
    pokeFolder.addBinding(pokeParams, 'launchVelocityMultiplier', { label: 'Launch velocity multiplier', min: 0, max: 2, step: 0.05 });
    pokeFolder.addBinding(pokeParams, 'mouseJointStrength', { label: 'Mouse joint strength', min: 0.1, max: 3, step: 0.1 });
    pokeFolder.addBinding(pokeParams, 'mouseJointDampingRatio', { label: 'Mouse joint damping', min: 0, max: 2, step: 0.05 });
    pokeFolder.addBinding(pokeParams, 'dragLinearDamping', { label: 'Drag linear damping', min: 0, max: 20, step: 0.5 });

    const brushFolder = evalWorldPane.addFolder({ title: 'Brush 🖌️', expanded: false });
    brushFolder.addBinding(brushParams, 'paintOpacity', { label: 'Paint opacity', min: 0.05, max: 1, step: 0.05 });
    brushFolder.addBinding(brushParams, 'flowEffectStrength', { label: 'Flow effect strength', min: 0, max: 5, step: 0.05 });
    const paintFlowTimeOptions = {
        'Musical bar': 'bar',
        'Draw duration': 'stroke',
        'World time': 'world'
    };
    brushFolder.addBinding(brushParams, 'paintFlowTime', { label: 'Flow timing', options: paintFlowTimeOptions });

    // Replay: grab-nearby assist when replay point cast misses
    const replayFolder = evalWorldPane.addFolder({ title: 'Replay', expanded: false });
    replayFolder.addBinding(replayParams, 'grabNearby', { label: 'Grab nearby' });

    // Game: speed and bar length
    const gameFolder = evalWorldPane.addFolder({ title: 'Game', expanded: true });
    const gameParams = { gameSpeed };
    gameFolder.addBinding(gameParams, 'gameSpeed', { label: 'Game speed', min: 0.01, max: 4, step: 0.05 })
        .on('change', (ev) => { gameSpeed = ev.value; pedalAudio.setGameSpeed(ev.value); });

    // minBarDuration: user-set floor; the actual barDuration is computed automatically each bar.
    const timingParams = { minBarDuration: musicTiming.getMinBarDuration(), barDuration: musicTiming.getBarDuration() };
    evalWorldBarDurationParamsRef = timingParams;
    const barDurationOptions = {
        '4 s (1 bar)': 4,
        '8 s (2 bars)': 8,
        '16 s (4 bars)': 16,
        '32 s (8 bars)': 32,
        '64 s (16 bars)': 64,
    };
    gameFolder.addBinding(timingParams, 'minBarDuration', { label: 'Min bar length', options: barDurationOptions })
        .on('change', (ev) => {
            musicTiming.setMinBarDuration(ev.value);
            // If current bar duration is shorter than the new minimum, grow it immediately.
            if (musicTiming.getBarDuration() < ev.value) {
                const oldDuration = musicTiming.getBarDuration();
                musicTiming.setBarDuration(ev.value);
                mouseRecorderSystem.scaleBarTimestamps(oldDuration, ev.value);
                _lastReplayTotalTime = musicTiming.getTotalTime();
                timingParams.barDuration = ev.value;
                if (evalWorldPane && typeof evalWorldPane.refresh === 'function') evalWorldPane.refresh();
            }
        });
    // Read-only display of actual current bar duration (auto-set by recordings).
    gameFolder.addBinding(timingParams, 'barDuration', { label: 'Current bar length (auto)', readonly: true });

    const tunnelParams = { tunnelHalfGap: tunnelHalfGapMultiplier };
    gameFolder.addBinding(tunnelParams, 'tunnelHalfGap', { label: 'Tunnel half-gap', min: 0.5, max: 2, step: 0.01 })
        .on('change', (ev) => { tunnelHalfGapMultiplier = ev.value; });

    gameFolder.addBinding(evalVisualParams, 'valueWaterParticles', { label: 'Blue water particles (motion)' });

    // Audio: mic echo, whistle, playhead (nested under one collapsed folder)
    const audioFolder = evalWorldPane.addFolder({ title: 'Audio', expanded: false });
    const audioParams = { micEchoVolume: whistlePitch.getEchoPlaybackVolume() };
    audioFolder.addBinding(audioParams, 'micEchoVolume', { label: 'Mic echo volume', min: 0, max: 10, step: 0.01 })
        .on('change', (ev) => whistlePitch.setEchoPlaybackVolume(ev.value));

    // Whistle: 1–9 spawn notes (C4–D5, Tone.js sampler piano); scale key kept for possible future use
    const whistleParams = { scale: whistleScaleKey };
    const whistleScaleOptions = Object.fromEntries(Object.entries(SCALE_OPTION_LABELS).map(([key, label]) => [label, key]));
    const whistleFolder = audioFolder.addFolder({ title: 'Whistle', expanded: false });
    whistleFolder.addBinding(whistleParams, 'scale', { label: 'Scale', options: whistleScaleOptions })
        .on('change', (ev) => { whistleScaleKey = ev.value; });

    // FM Note keyboard layout
    const fmNoteFolder = audioFolder.addFolder({ title: 'FM Note keyboard', expanded: false });
    fmNoteFolder.addBinding(_fmParams, 'strisoLayout', { label: 'Striso layout' })
        .on('change', () => endAllFmNotes());
    const fmSchedParams = { lookaheadMs: fmSynth.getScheduleLookahead() * 1000 };
    fmNoteFolder.addBinding(fmSchedParams, 'lookaheadMs', { label: 'Schedule lookahead (ms)', min: 0, max: 50, step: 0.5 })
        .on('change', (ev) => fmSynth.setScheduleLookahead(ev.value / 1000));
    const fmXfadeParams = { crossfadeMs: fmSynth.getLoopCrossfade() * 1000 };
    fmNoteFolder.addBinding(fmXfadeParams, 'crossfadeMs', { label: 'Loop crossfade (ms)', min: 0, max: 50, step: 0.5 })
        .on('change', (ev) => fmSynth.setLoopCrossfade(ev.value / 1000));

    // Playhead: volume for value-notes (synth) and for granular noise (non-note values)
    const playheadParams = {
        noteVolume: playheadGranular.getNoteVolumeGain(),
        noiseVolume: playheadGranular.getNoiseVolumeGain(),
        playheadSoundEnabled: playheadGranular.getPlayheadSoundEnabled?.() ?? false
    };
    const playheadFolder = audioFolder.addFolder({ title: 'Playhead', expanded: false });
    playheadFolder.addBinding(playheadParams, 'playheadSoundEnabled', { label: 'Sound (value notes + granular)' })
        .on('change', (ev) => playheadGranular.setPlayheadSoundEnabled(ev.value));
    playheadFolder.addBinding(playheadParams, 'noteVolume', { label: 'Value-notes volume', min: 0, max: 2, step: 0.05 })
        .on('change', (ev) => playheadGranular.setNoteVolumeGain(ev.value));
    playheadFolder.addBinding(playheadParams, 'noiseVolume', { label: 'Noise volume', min: 0, max: 1, step: 0.05 })
        .on('change', (ev) => playheadGranular.setNoiseVolumeGain(ev.value));

    // Shape-Your-Music-style melody loop (Tone.Part): perimeter timing + angles → scale steps; Y/X → transpose/pan.
    const shapeMelodyParams = {
        enabled: false,
        vertexMode: 'corners',
        notesInScale: 8,
        tempoModifier: 2.5,
        minSegmentWorld: 0.08,
        cornerDeg: 28,
        maxSegmentWorld: 8,
        firstNoteIndex: 1,
        symTempo: 50,
        volumeDb: -14,
        debugLog: false
    };
    const shapeMelodyFolder = audioFolder.addFolder({ title: 'Shape melody (SYM)', expanded: false });
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'enabled', { label: 'Enabled' })
        .on('change', (ev) => shapeMelody.setEnabled(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'vertexMode', {
        label: 'Vertices',
        options: { corners: 'corners', dense: 'dense (min segment)' }
    }).on('change', (ev) => shapeMelody.setVertexMode(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'notesInScale', { label: 'Scale steps', min: 3, max: 16, step: 1 })
        .on('change', (ev) => shapeMelody.setNotesInScale(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'tempoModifier', { label: 'Edge length ÷ (SYM)', min: 0.5, max: 20, step: 0.1 })
        .on('change', (ev) => shapeMelody.setTempoModifier(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'minSegmentWorld', { label: 'Min segment (world)', min: 0.01, max: 1, step: 0.01 })
        .on('change', (ev) => shapeMelody.setMinSegmentWorld(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'cornerDeg', { label: 'Corner (°)', min: 0, max: 90, step: 1 })
        .on('change', (ev) => shapeMelody.setCornerThresholdDeg(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'maxSegmentWorld', { label: 'Max edge (world)', min: 0.5, max: 40, step: 0.5 })
        .on('change', (ev) => shapeMelody.setMaxSegmentWorld(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'firstNoteIndex', { label: 'First note index', min: -24, max: 24, step: 1 })
        .on('change', (ev) => shapeMelody.setFirstNoteIndex(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'symTempo', { label: 'SYM tempo (50=1×)', min: 10, max: 120, step: 1 })
        .on('change', (ev) => shapeMelody.setSymTempo(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'volumeDb', { label: 'Synth volume (dB)', min: -40, max: 0, step: 1 })
        .on('change', (ev) => shapeMelody.setVolumeDb(ev.value));
    shapeMelodyFolder.addBinding(shapeMelodyParams, 'debugLog', { label: 'Console debug log' })
        .on('change', (ev) => shapeMelody.setDebug(ev.value));

    // R-VAE drums: VAE decoder outputs (kk/sn/hh step patterns) scheduled in realtime (latent = cursor only).
    const rvaeParams = {
        enabled: true,
        model: 'trap',
        threshold: 0.25,
        noise: 0.0,
        decodeIntervalMs: 250,
        cursorPitchSpreadSemis: 2,
        globalVolumeGain: 0.9,
        triggerDurationFracOfStep: 0.35,
        includeLiveCursor: rvaeIncludeLiveCursor,
        maxCursors: rvaeMaxCursors
    };
    const rvaeFolder = audioFolder.addFolder({ title: 'R-VAE Drums', expanded: false });
    rvaeFolder.addBinding(rvaeParams, 'enabled', { label: 'Enabled' })
        .on('change', (ev) => rvaeDrums.setEnabled(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'model', { label: 'Model', options: { trap: 'trap', footwork: 'footwork' } })
        .on('change', (ev) => rvaeDrums.setModel(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'threshold', { label: 'Hit threshold', min: 0, max: 1, step: 0.01 })
        .on('change', (ev) => rvaeDrums.setThreshold(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'noise', { label: 'Noise / wander', min: 0, max: 1, step: 0.01 })
        .on('change', (ev) => rvaeDrums.setNoise(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'decodeIntervalMs', { label: 'Decode interval (ms)', min: 50, max: 2000, step: 10 })
        .on('change', (ev) => rvaeDrums.setDecodeIntervalMs(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'cursorPitchSpreadSemis', { label: 'Cursor pitch spread (semitones)', min: -12, max: 12, step: 1 })
        .on('change', (ev) => rvaeDrums.setCursorPitchSpreadSemis(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'globalVolumeGain', { label: 'Drums volume gain', min: 0, max: 2, step: 0.05 })
        .on('change', (ev) => rvaeDrums.setGlobalVolumeGain(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'triggerDurationFracOfStep', { label: 'Drum duration (of step)', min: 0.05, max: 1, step: 0.05 })
        .on('change', (ev) => rvaeDrums.setTriggerDurationFracOfStep(ev.value));
    rvaeFolder.addBinding(rvaeParams, 'includeLiveCursor', { label: 'Include live cursor' })
        .on('change', (ev) => { rvaeIncludeLiveCursor = ev.value; });
    rvaeFolder.addBinding(rvaeParams, 'maxCursors', { label: 'Max held cursors', min: 1, max: 12, step: 1 })
        .on('change', (ev) => { rvaeMaxCursors = ev.value; });

    // Apply initial parameter state (even while disabled).
    playheadGranular.setPlayheadSoundEnabled(playheadParams.playheadSoundEnabled);
    shapeMelody.setVertexMode(shapeMelodyParams.vertexMode);
    shapeMelody.setNotesInScale(shapeMelodyParams.notesInScale);
    shapeMelody.setTempoModifier(shapeMelodyParams.tempoModifier);
    shapeMelody.setMinSegmentWorld(shapeMelodyParams.minSegmentWorld);
    shapeMelody.setCornerThresholdDeg(shapeMelodyParams.cornerDeg);
    shapeMelody.setMaxSegmentWorld(shapeMelodyParams.maxSegmentWorld);
    shapeMelody.setFirstNoteIndex(shapeMelodyParams.firstNoteIndex);
    shapeMelody.setSymTempo(shapeMelodyParams.symTempo);
    shapeMelody.setVolumeDb(shapeMelodyParams.volumeDb);
    shapeMelody.setDebug(shapeMelodyParams.debugLog);
    shapeMelody.setEnabled(shapeMelodyParams.enabled);
    rvaeDrums.setModel(rvaeParams.model);
    rvaeDrums.setThreshold(rvaeParams.threshold);
    rvaeDrums.setNoise(rvaeParams.noise);
    rvaeDrums.setDecodeIntervalMs(rvaeParams.decodeIntervalMs);
    rvaeDrums.setCursorPitchSpreadSemis(rvaeParams.cursorPitchSpreadSemis);
    rvaeDrums.setGlobalVolumeGain(rvaeParams.globalVolumeGain);
    rvaeDrums.setTriggerDurationFracOfStep(rvaeParams.triggerDurationFracOfStep);
    rvaeDrums.setEnabled(rvaeParams.enabled);

    // Magnetism stability tweaks
    const magFolder = evalWorldPane.addFolder({ title: 'Magnetism', expanded: false });
    magFolder.addBinding(magnetismParams, 'useReactionForce', { label: 'Reaction force' });
    magFolder.addBinding(magnetismParams, 'useForceCap', { label: 'Force cap (soft dist + max)' });
    magFolder.addBinding(magnetismParams, 'maxForceMagnitude', { label: 'Max force', min: 10, max: 2000, step: 10 });
    magFolder.addBinding(magnetismParams, 'softDistance', { label: 'Soft distance', min: 0.3, max: 5, step: 0.1 });
    magFolder.addBinding(magnetismParams, 'useMagneticBond', { label: 'Bond on contact' });
    magFolder.addBinding(magnetismParams, 'bondFrequencyHz', { label: 'Bond frequency (Hz)', min: 1, max: 80, step: 1 });
    magFolder.addBinding(magnetismParams, 'bondDamping', { label: 'Bond damping', min: 0, max: 1, step: 0.05 });
    magFolder.addBinding(magnetismParams, 'showForceVectors', { label: 'Show force vectors' });
    magFolder.addBinding(magnetismParams, 'showNetForceOnMagnets', { label: 'Show net force on magnets' });
    magFolder.addBinding(magnetismParams, 'forceVectorScale', { label: 'Force vector scale', min: 0.005, max: 0.2, step: 0.005 });
    magFolder.addBinding(magnetismParams, 'forceVectorLineWidth', { label: 'Force vector line width', min: 0.02, max: 0.5, step: 0.01 });
    magFolder.addBinding(magnetismParams, 'forceVectorOpacity', { label: 'Force vector opacity', min: 0.1, max: 1, step: 0.05 });
    magFolder.addBinding(magnetismParams, 'netForceVectorScale', { label: 'Net force vector scale', min: 0.01, max: 0.3, step: 0.005 });
    magFolder.addBinding(magnetismParams, 'netForceOpacity', { label: 'Net force opacity', min: 0.1, max: 1, step: 0.05 });

    // Springs: distance-joint "strength" tuning (frequency ~= stiffness)
    const springFolder = evalWorldPane.addFolder({ title: 'Springs', expanded: false });
    springFolder.addBinding(springParams, 'frequencyHz', { label: 'Frequency (Hz)', min: 0.1, max: 60, step: 0.1 })
        .on('change', () => applySpringParamsToWorld(w?.gameWorld));
    springFolder.addBinding(springParams, 'dampingRatio', { label: 'Damping', min: 0, max: 1, step: 0.01 })
        .on('change', () => applySpringParamsToWorld(w?.gameWorld));

    // Prism: deflection boost strength (multiplier; 1 = default)
    const prismFolder = evalWorldPane.addFolder({ title: 'Prism', expanded: false });
    prismFolder.addBinding(prismParams, 'prismBoostStrength', { label: 'Boost strength', min: 0, max: 3, step: 0.1 });

    // Physics: quick gravity toggle using global LittleJS gravity vector (button + "g" key)
    gravityButtonBlade = evalWorldPane.addButton({ title: getGravityButtonTitle() });
    gravityButtonBlade.on('click', () => toggleGravity());

    evalWorldPane.addButton({ title: 'Clear all objects' }).on('click', () => clearAllEvalWorldObjects());

    // Export / Import snapshots (recordings, game objects, time)
    const saveLoadFolder = evalWorldPane.addFolder({ title: 'Export / Import', expanded: false });
    const tagState = { tag: currentLevelTag };
    saveLoadFolder.addBinding(tagState, 'tag', { label: 'Current tag' }).on('change', ev => {
        setCurrentLevelTag(ev.value);
    });
    saveLoadFolder.addButton({ title: 'Export world to file…' }).on('click', () => {
        downloadWorldToFile();
    });
    saveLoadFolder.addButton({ title: 'Import world / snapshot…' }).on('click', () => {
        importWorldOrSnapshotFromFile().catch(e => {
            ewWarn('Import world failed:', e?.message ?? e);
            reportEvalError(e?.message ?? e);
        });
    });
    saveLoadFolder.addButton({ title: 'Push world to SQLite (auto)' }).on('click', () => {
        syncWorldToBackup({ milestone: false }).then(r => {
            console.log('[World] sqlite auto', r);
        }).catch(e => reportEvalError(e?.message ?? e));
    });
    saveLoadFolder.addButton({ title: 'Push world to SQLite (milestone)' }).on('click', () => {
        syncWorldToBackup({ milestone: true }).then(r => {
            console.log('[World] sqlite milestone', r);
        }).catch(e => reportEvalError(e?.message ?? e));
    });
    saveLoadFolder.addButton({ title: 'Restore world from SQLite…' }).on('click', () => {
        restoreWorldFromBackup({ milestone: false }).catch(e => reportEvalError(e?.message ?? e));
    });
    saveLoadFolder.addButton({ title: 'Export Place snapshot…' }).on('click', () => {
        const snapshot = saveSnapshot();
        if (!snapshot) return;
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `eval-world-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
    });
    saveLoadFolder.addButton({ title: 'Import from file…' }).on('click', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json,.json';
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const data = JSON.parse(reader.result);
                    loadSnapshot(data);
                } catch (e) {
                    ewWarn('Load snapshot failed:', e?.message ?? e);
                }
            };
            reader.readAsText(file);
        };
        input.click();
    });

    // Lisp → spawn recording: parse a Lisp s-expression and turn atoms into value/operator spawn events.
    const lispFolder = evalWorldPane.addFolder({ title: 'Lisp spawn (sexpr-plus)', expanded: false });
    const lispState = {
        code: '(and 1 (or 0 (not 1)))'
    };
    lispFolder.addBinding(lispState, 'code', {
        label: 'Lisp code',
        view: 'textarea'
    });
    lispFolder.addButton({ title: 'Apply Lisp → recording' }).on('click', () => {
        const src = (lispState.code || '').trim();
        if (!src) {
            reportEvalError('Lisp parse failed: code is empty.');
            return;
        }
        try {
            // Prefer sexpr-plus if present (see https://github.com/anko/sexpr-plus).
            if (!globalThis.sexprPlus || typeof globalThis.sexprPlus.parse !== 'function') {
                reportEvalError('Lisp parse failed: global sexprPlus.parse not found. Load sexpr-plus first.');
                return;
            }
            const forms = globalThis.sexprPlus.parse(src) || [];
            if (!Array.isArray(forms) || forms.length === 0) {
                reportEvalError('Lisp parse failed: no forms found.');
                return;
            }

            // Build spawn events so that for each application (list), we stack:
            //   operator (bottom), argument expressions above it, then an eval box on top.
            // This yields a vertical layout that mirrors the AST structure.
            const spawnEvents = [];
            const baseX = 20;
            const baseY = 8;
            const dy = 2;
            const t0 = 0.2;
            const dt = 0.18;
            let row = 0;

            function emit(kind, payload) {
                const y = baseY + row * dy;
                const t = t0 + row * dt;
                spawnEvents.push({ x: baseX, y, kind, payload, timestamp: t });
                row++;
            }

            function emitValueFromAtom(node) {
                const raw = String(node.content || '');
                const name = raw.toLowerCase();
                if (name === 'true' || name === '#t') {
                    emit('value', true);
                } else if (name === 'false' || name === '#f') {
                    emit('value', false);
                } else if (!Number.isNaN(Number(name))) {
                    emit('value', Number(name));
                } else {
                    emit('value', raw);
                }
            }

            function emitExpr(node) {
                if (!node) return;
                if (node.type === 'list' && Array.isArray(node.content) && node.content.length > 0) {
                    const head = node.content[0];
                    if (head.type !== 'atom') {
                        // Fallback: treat whole list as a value.
                        emit('value', '(list)');
                        return;
                    }
                    const opRaw = String(head.content || '');
                    const opName = opRaw.toLowerCase();
                    const args = node.content.slice(1);
                    // Depth-first: first emit any nested applications in arguments,
                    // then emit this application as operator + non-list args + eval.
                    for (const arg of args) {
                        if (arg && arg.type === 'list') {
                            emitExpr(arg);
                        }
                    }
                    emit('operator', opName);
                    for (const arg of args) {
                        if (!arg || arg.type === 'list') continue; // list args are provided by previous eval results
                        if (arg.type === 'atom') {
                            emitValueFromAtom(arg);
                        } else if (arg.type === 'string') {
                            emit('value', arg.content);
                        }
                    }
                    emit('eval', null);
                } else if (node.type === 'atom') {
                    emitValueFromAtom(node);
                } else if (node.type === 'string') {
                    emit('value', node.content);
                }
            }

            // For now, emit each top-level form as its own vertical stack in sequence.
            forms.forEach((form, index) => {
                if (index > 0) {
                    // Add a bit of vertical spacing between separate forms.
                    row += 2;
                }
                console.log('form', form);
                emitExpr(form);
            });

            const recordingsState = {
                currentEvents: [],
                allRecordings: [{
                    mouseEvents: [],
                    spawnEvents
                }],
                spawnEvents: []
            };
            mouseRecorderSystem.loadState(recordingsState);
            mouseRecorderSystem.updateReplayPositions(0);
            musicTiming.reset();
        } catch (e) {
            ewWarn('Apply Lisp → recording failed:', e?.message ?? e);
            reportEvalError('Lisp parse failed: ' + (e && e.message ? e.message : String(e)));
        }
    });

    saveLoadFolder.addButton({ title: 'World…' }).on('click', () => {
        toggleWorldView();
    });

    saveLoadFolder.addButton({ title: 'Map…' }).on('click', () => {
        openMap();
    });

    // Panning playhead + granular synthesis (noise when playhead touches objects)
    playheadGranular.initPlayheadGranular().catch(() => {});

    ensureBrushPointerListener();
    loadSymbolLibrary();

    // Load world first, then create UI and restore the latest snapshot.
    _worldReady = _loadWorld().then(() => {
        fetchBackupStatus().then(s => {
            _backupEnabled = !!s.configured;
            _syncBackupHud();
        }).catch(() => { _backupEnabled = false; _syncBackupHud(); });
        for (const level of _moduleLevels()) _buildLevelEvalAudio(level);
        // Restore latest regular level, or spawn default starter objects
        const list = _regularLevels();
        if (list.length > 0) {
            const latest = list.reduce((best, entry) => {
                const t = entry.updatedAt ?? entry.createdAt ?? 0;
                return t > (best.updatedAt ?? best.createdAt ?? 0) ? entry : best;
            });
            if (latest.snapshot) {
                loadSnapshot(latest.snapshot);
                setCurrentLevelTag(latest.tag || '');
                return;
            }
        }
        const gw = w?.gameWorld;
        if (!gw) return;
        const valuePositions = [vec2(12, 8), vec2(18, 10), vec2(24, 7)];
        const valueValues = [1, true, 'hi'];
        valuePositions.forEach((pos, vi) => {
            const obj = new LogicalValueObject(pos, vec2(1.5, 1), valueValues[vi]);
            objectRegistry.addObjectToAppropriateCollection(obj, gw);
        });
        const eq = new LogicalFunctionObject(vec2(20, 14), null, ['a', 'b'], '__evalWorldEq', '=');
        objectRegistry.addObjectToAppropriateCollection(eq, gw);
        const plus = new LogicalFunctionObject(vec2(16, 14), null, ['a', 'b'], '__evalWorldPlus', '+');
        objectRegistry.addObjectToAppropriateCollection(plus, gw);
        const lt = new LogicalFunctionObject(vec2(24, 14), null, ['a', 'b'], '__evalWorldLt', '<');
        objectRegistry.addObjectToAppropriateCollection(lt, gw);
        const evalObj = new LogicalEvalObject(vec2(32, 12), vec2(1.5, 1));
        objectRegistry.addObjectToAppropriateCollection(evalObj, gw);
        const prism = new LogicalPrismObject(vec2(20, 6), vec2(2, 2 * 1.618));
        objectRegistry.addObjectToAppropriateCollection(prism, gw);
        const copyObj = new LogicalCopyObject(vec2(26, 6), vec2(1.8, 1.2));
        objectRegistry.addObjectToAppropriateCollection(copyObj, gw);
    }).catch((e) => {
        ewWarn('Load initial snapshot failed:', e?.message ?? e);
    });
}

/**
 * Remove and destroy every object in the Eval World (all physics objects, walls, anchored, ghost, springs).
 * Also clears all mouse recordings and the undo stack.
 * Call from UI (e.g. "Clear all objects" button); safe to call when world is not stepping.
 */
export function clearAllEvalWorldObjects() {
    if (!w?.gameWorld) return;
    if (beforeClearAllCallback) beforeClearAllCallback();
    const gw = w.gameWorld;
    // Clear all renderable collections (anchored, physics, ghost, walls); physicsObjects and walls were the only ones cleared before, so anchored/ghost objects were left behind.
    const allObjects = objectRegistry.getAllRenderableObjects(gw).slice();
    for (const obj of allObjects) {
        if (obj.destroy && !obj.destroyed) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, gw);
    }
    if (gw.magnets) gw.magnets.length = 0;
    destroyAllSprings(gw);
    collisionSystem.cleanupAllMaps();
    undoStack.length = 0; redoStack.length = 0;
    autoPassTailPending = false;
    passBaselineSnapshot = null;
    barExtendedThisCycle = false;
    recordingEnabled = false;
    looperSystem.init();
    _looperRecordingStartTotalTime = 0;
    _pedalRejectedFlash.clear();
    pedalAudio.clearAll();
    pedalAudio.warmUpMic(); // pre-warm mic so first recording starts with no getUserMedia delay
    // Clear recordings so replay trails and cursors are removed
    mouseRecorderSystem.loadState({ currentEvents: [], allRecordings: [], spawnEvents: [] });
    mouseRecorderSystem.updateReplayPositions(musicTiming.getTotalTime());
    _replayHeldForEmptyInPorts = false;
    evalWorldCheckpointSnapshot = null;
    resetPaintLayersToDefault();
}

/**
 * Build a snapshot of the current Eval World: recordings, time, and game objects.
 * @returns {Object|null} JSON-serializable snapshot or null if no context
 */
export function saveSnapshot() {
    if (!w) return null;
    const recordings = mouseRecorderSystem.getSerializableState();
    const recordingOmissions = recordings.persistOmissions;
    if (recordingOmissions) delete recordings.persistOmissions;
    const time = musicTiming.getState();
    const snapshot = buildSnapshot(w, recordings, time);
    snapshot.tag = getCurrentLevelTag();
    snapshot.paintLayers = serializePaintLayersForSnapshot();
    snapshot.paintActiveLayerIndex = activePaintLayerIndex;
    snapshot.paintFirstLayerAbovePhysics = firstPaintLayerAbovePhysics;
    snapshot.looperState = looperSystem.serialize();
    snapshot.view = {
        cameraPos: LJS.cameraPos ? { x: LJS.cameraPos.x, y: LJS.cameraPos.y } : null,
        cameraScale: typeof LJS.cameraScale === 'number' ? LJS.cameraScale : null,
        gravityEnabled,
        gameSpeed
    };
    snapshot.pyretEnv = serializePyretProgram();
    // Save per-pedal audio as WAV data URLs (encoded synchronously from the live buffer).
    snapshot.pedalAudioData = _collectPedalAudioData() || undefined;
    if (!snapshot.pedalAudioData) delete snapshot.pedalAudioData;
    if (recordingOmissions?.length) {
        snapshot.persistOmissions = [...(snapshot.persistOmissions || []), ...recordingOmissions];
        const keys = [...new Set(recordingOmissions.map((o) => o.key))].join(', ');
        reportEvalError(`Save omitted non-JSON recording fields: ${keys}. Mark them ephemeral or store JSON-safe data.`);
    }
    if (snapshot.persistOmissions?.length) {
        const types = [...new Set(snapshot.persistOmissions.filter((o) => o.type).map((o) => o.type))].join(', ');
        if (types) reportEvalError(`Save omitted unclassified object types: ${types}. Add serialize/deserialize or mark ephemeral.`);
    }
    return snapshot;
}

function _loopDurationForPedal(pedal, allRecSnap) {
    const br = pedal.recordingIndex != null && pedal.recordingIndex < allRecSnap.length
        ? allRecSnap[pedal.recordingIndex]
        : null;
    return (typeof br?.loopDuration === 'number' && br.loopDuration > 0) ? br.loopDuration : undefined;
}

/** Live WAV first; if decode is still in flight, keep whatever this Place already stored. */
function _collectPedalAudioData() {
    const pedalAudioData = {};
    const allRecSnap = mouseRecorderSystem.getState().allRecordings;
    const fallback = _resolveActiveLevel()?.snapshot?.pedalAudioData || null;
    for (const pedal of looperSystem.getPedals()) {
        const ldSnap = _loopDurationForPedal(pedal, allRecSnap);
        let url = null;
        try {
            url = pedalAudio.getDataUrl(pedal.id);
        } catch (e) {
            ewWarn('[World] WAV encode failed for pedal', pedal.id, e?.message ?? e);
        }
        if (!url && (pedal.state === 'playing' || pedal.state === 'muted')) {
            url = fallback?.[pedal.id]?.dataUrl || null;
        }
        if (url) {
            const prevLd = fallback?.[pedal.id]?.loopDuration;
            const prev = fallback?.[pedal.id] || {};
            pedalAudioData[pedal.id] = {
                dataUrl: url,
                ...(ldSnap != null ? { loopDuration: ldSnap } : (prevLd != null ? { loopDuration: prevLd } : {})),
                reversed: pedalAudio.isReversed(pedal.id) || !!prev.reversed,
                gain: (typeof allRecSnap[pedal.recordingIndex]?.volume === 'number'
                    ? allRecSnap[pedal.recordingIndex].volume
                    : (pedalAudio.getGain(pedal.id) ?? prev.gain)),
                effects: pedalAudio.getEffects(pedal.id) || prev.effects || undefined,
            };
        }
    }
    return Object.keys(pedalAudioData).length ? pedalAudioData : null;
}

/** Attach revolute motor after deserialize (snapshot or erase undo); joint needs Game.groundObject. */
function attachPendingWaterWheelMotor(obj) {
    if (!obj || obj.type !== 'water-wheel' || !obj._waterWheelJointPendingCenter || !Game.groundObject) return;
    const c = obj._waterWheelJointPendingCenter;
    const barDur = Math.max(0.01, musicTiming.getBarDuration());
    const omega = (2 * Math.PI) / barDur;
    attachWaterWheelMotor(LJS, Game.groundObject, obj, vec2(c.x, c.y), omega);
    delete obj._waterWheelJointPendingCenter;
}

/**
 * After snapshot deserialize, attach revolute motors to water wheels.
 * @param {Object} _gameWorld
 * @param {Array} createdObjects
 */
function finalizeWaterWheelJointsAfterSnapshotLoad(_gameWorld, createdObjects) {
    if (!Array.isArray(createdObjects)) return;
    for (const obj of createdObjects) {
        attachPendingWaterWheelMotor(obj);
    }
}

function _restorePlaceView(snapshot) {
    const view = snapshot?.view;
    if (!view || typeof view !== 'object') return;
    if (view.cameraPos && typeof view.cameraPos.x === 'number' && typeof view.cameraPos.y === 'number') {
        LJS.setCameraPos(vec2(view.cameraPos.x, view.cameraPos.y));
    }
    if (typeof view.cameraScale === 'number' && view.cameraScale > 0) {
        LJS.setCameraScale(view.cameraScale);
    }
    if (typeof view.gravityEnabled === 'boolean') {
        gravityEnabled = view.gravityEnabled;
        applyGravityState();
    }
    if (typeof view.gameSpeed === 'number' && view.gameSpeed > 0) {
        gameSpeed = view.gameSpeed;
        pedalAudio.setGameSpeed(gameSpeed);
    }
}

/**
 * Restore Eval World from a snapshot (recordings, time, game objects).
 * @param {Object} snapshot - from saveSnapshot() or JSON parse
 */
export function loadSnapshot(snapshot) {
    if (!w || !snapshot) return;
    if (_moduleEditState && !_moduleEditorTransition) {
        reportEvalError('Cannot load a level while editing a module — close the module editor first (Save & Close).');
        return;
    }
    autoPassTailPending = false;
    passBaselineSnapshot = null;
    barExtendedThisCycle = false;
    if (typeof snapshot.tag === 'string') {
        setCurrentLevelTag(snapshot.tag);
    } else {
        setCurrentLevelTag('');
    }
    // Destroy spring joints and anchor bodies BEFORE applySnapshot clears objects.
    // Without this, static spring-anchor bodies (not in objectRegistry) are orphaned
    // in the physics world and never cleaned up.
    if (w.gameWorld) destroyAllSprings(w.gameWorld);
    collisionSystem.cleanupAllMaps();
    applySnapshot(w, snapshot, {
        musicTiming,
        mouseRecorderSystem,
        beforeClearObjects: () => { if (beforeClearAllCallback) beforeClearAllCallback(); },
        restoreSprings,
        afterDeserializeObjects: finalizeWaterWheelJointsAfterSnapshotLoad
    });
    undoStack.length = 0; redoStack.length = 0;
    evalWorldCheckpointSnapshot = null;
    // Restore looper pedal states
    if (snapshot.looperState) looperSystem.deserialize(snapshot.looperState);
    else looperSystem.init();
    _applyRecordingMuteToPedals();
    // Restore audio async — start playback for playing/muted pedals
    pedalAudio.clearAll();
    if (snapshot.pedalAudioData) {
        const audioEntries = Object.entries(snapshot.pedalAudioData);
        _pendingPedalAudioLoads += audioEntries.length;
        for (const [idStr, audioInfo] of audioEntries) {
            const id = Number(idStr);
            const ldFallback = audioInfo.loopDuration || 4;
            pedalAudio.loadFromDataUrl(id, audioInfo.dataUrl, ldFallback).then(() => {
                const pedal = looperSystem.getPedals().find(pp => pp.id === id);
                const allRecs = mouseRecorderSystem.getState().allRecordings;
                const br = pedal?.recordingIndex != null && pedal.recordingIndex < allRecs.length
                    ? allRecs[pedal.recordingIndex]
                    : null;
                const ld = (typeof br?.loopDuration === 'number' && br.loopDuration > 0) ? br.loopDuration : ldFallback;
                const trimOpts = {
                    trimStart: br?.trimStart ?? 0,
                    trimEnd: br?.trimEnd ?? 0,
                    gameSpeed
                };
                const vol = typeof br?.volume === 'number' ? br.volume
                    : (typeof audioInfo.gain === 'number' ? audioInfo.gain : null);
                if (typeof vol === 'number') pedalAudio.setGain(id, vol);
                if (audioInfo.effects) pedalAudio.setEffects(id, audioInfo.effects);
                if (audioInfo.reversed) pedalAudio.setReverse(id, true);
                if (pedal?.state === 'playing') pedalAudio.startPlayback(id, ld, 0, trimOpts);
                else if (pedal?.state === 'muted') {
                    pedalAudio.startPlayback(id, ld, 0, trimOpts);
                    pedalAudio.setMuted(id, true);
                }
            }).finally(() => {
                _pendingPedalAudioLoads = Math.max(0, _pendingPedalAudioLoads - 1);
            });
        }
    }
    if (Array.isArray(snapshot.paintLayers) && snapshot.paintLayers.length > 0) {
        loadPaintLayersFromSnapshot(snapshot.paintLayers);
        if (typeof snapshot.paintActiveLayerIndex === 'number') {
            activePaintLayerIndex = Math.max(0, Math.min(paintLayers.length - 1, snapshot.paintActiveLayerIndex));
        }
        if (typeof snapshot.paintFirstLayerAbovePhysics === 'number') {
            firstPaintLayerAbovePhysics = Math.max(0, Math.min(paintLayers.length, snapshot.paintFirstLayerAbovePhysics));
        } else {
            firstPaintLayerAbovePhysics = 0;
        }
    } else {
        resetPaintLayersToDefault();
    }
    _restorePlaceView(snapshot);
    restorePyretProgram(snapshot.pyretEnv);
    // Shift recording startTotalTimes so the earliest is at 0.
    // applySnapshot resets the clock to 0, but recordings keep their original commit timestamps,
    // so without this they stay silent until totalTime catches up — sometimes for many loops.
    // (Not applied when preserveMusicTiming is in effect, since the clock wasn't reset.)
    if (!_moduleEditorTransition) _normalizeRecordingStartTimes();
    _replayHeldForEmptyInPorts = false;
    _lastReplayTotalTime = 0;
    // World is source of truth for module defs; update live instances after any world load
    _reconcileModulesFromWorld(w?.gameWorld);
}

/**
 * Enter a Place that was linked from a Map hotspot. Loads the level like the World view's
 * Load button does, then remembers how to get back so the "← Back to Map" button can redisplay
 * the same Map viewer instance (no new Map instance is created here).
 * @param {string} levelId
 * @param {() => void} onReturnToMap - called when the user clicks "← Back to Map"
 */
export function enterPlaceFromMap(levelId, onReturnToMap) {
    if (!enterPlace(levelId)) return;
    _returnToMapFn = typeof onReturnToMap === 'function' ? onReturnToMap : null;
    _showBackToMapButton();
}

function _showBackToMapButton() {
    if (!_backToMapBtnEl) {
        const el = document.createElement('button');
        el.textContent = '← Back to Map';
        Object.assign(el.style, {
            position: 'fixed', bottom: '60px', left: '50%', transform: 'translateX(-50%)',
            background: 'rgba(18,18,28,0.95)', color: '#ace',
            padding: '8px 14px', borderRadius: '8px',
            fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '600',
            border: '1px solid rgba(100,150,240,0.5)', cursor: 'pointer',
            zIndex: '19999',
            boxShadow: '0 2px 12px rgba(0,0,0,0.6)',
        });
        el.onmouseenter = () => el.style.filter = 'brightness(1.25)';
        el.onmouseleave = () => el.style.filter = '';
        el.onclick = () => {
            dismissEvalConsole();
            const fn = _returnToMapFn;
            _returnToMapFn = null;
            _hideBackToMapButton();
            fn?.();
        };
        document.body.appendChild(el);
        _backToMapBtnEl = el;
    }
    _backToMapBtnEl.style.display = 'block';
}

function _hideBackToMapButton() {
    if (_backToMapBtnEl) _backToMapBtnEl.style.display = 'none';
}

/** Open the single "Home Map" (the app's one top-level diagram), creating it on first use. */
export async function openMap() {
    dismissEvalConsole();
    const SS = await import('./slideshowSystem.js');
    const existing = await SS.Slideshow.load('Home Map');
    if (existing) SS.openSlideshow(existing);
    else SS.createNewSlideshow('Home Map');
}

/**
 * Deep-clone a snapshot for the bar-loop checkpoint (JSON round-trip).
 * @param {Object|null} snapshot
 * @returns {Object|null}
 */
function cloneEvalWorldSnapshot(snapshot) {
    if (!snapshot) return null;
    try {
        const copy = JSON.parse(JSON.stringify(snapshot));
        // Physics/bar restore does not need WAVs; cloning them can freeze or fail Save/snap.
        delete copy.pedalAudioData;
        return copy;
    } catch (_) {
        return null;
    }
}

/**
 * Set bar checkpoint: current level layout (objects + springs) becomes the baseline restored at each bar boundary.
 * Recordings keep accumulating; each bar replays them on top of this snapshot.
 */
export function setEvalWorldCheckpoint() {
    const s = saveSnapshot();
    const c = cloneEvalWorldSnapshot(s);
    if (c) evalWorldCheckpointSnapshot = c;
}

/** Save current physics state as the manual restore point. */
export function snapshotPhysics() {
    setEvalWorldCheckpoint();
}

/** Restore physics to the last saved snapshot and rewind the bar clock to the first event.
 *  Bar-end looping still uses restoreEvalWorldPhysicsFromCheckpointIfAny (physics only, clock keeps going). */
export function restorePhysicsSnapshot() {
    musicTiming.reset();
    const allRecs = mouseRecorderSystem.getState().allRecordings;
    for (const rec of allRecs) rec.startTotalTime = 0;
    instantReplay();
}

/** True if a physics snapshot exists (enables the Restore button). */
export function hasPhysicsSnapshot() {
    return !!evalWorldCheckpointSnapshot;
}

/** Clear bar checkpoint (restore default behavior: physics continues across bars). */
export function clearEvalWorldCheckpoint() {
    evalWorldCheckpointSnapshot = null;
    passBaselineSnapshot = null;
}

/**
 * Checkpoint + bar clock reset from t=0. Call after the current bar slice is already committed (bar boundary
 * or manual Pass after startNewBar).
 * @param {{ useRecordedBarStartBaseline?: object | null, doubleBarDuration?: boolean }} [opts] -
 *   If `useRecordedBarStartBaseline` is set, checkpoint merges that bar-start snapshot with current
 *   recordings/paint (auto-pass). `doubleBarDuration` (auto-pass only): 2× current bar length, no timestamp stretch.
 *   Manual Pass: with no baseline → checkpoint from current world. When a bar was just committed and
 *   `passBaselineSnapshot` exists, `passEvalWorldBar` uses the same merge as auto-pass (bar-start physics + current recordings).
 */
function applyPassEvalWorldBarTail(opts) {
    if (!w?.gameWorld) return;
    autoPassTailPending = false;
    const baseline = opts && opts.useRecordedBarStartBaseline;
    let mergedCheckpointOk = false;
    if (baseline && typeof baseline === 'object') {
        const merged = cloneEvalWorldSnapshot(baseline);
        const cur = saveSnapshot();
        if (merged && cur) {
            merged.recordings = cur.recordings;
            if (Array.isArray(cur.paintLayers)) merged.paintLayers = cur.paintLayers;
            if (typeof cur.paintActiveLayerIndex === 'number') merged.paintActiveLayerIndex = cur.paintActiveLayerIndex;
            if (typeof cur.paintFirstLayerAbovePhysics === 'number') merged.paintFirstLayerAbovePhysics = cur.paintFirstLayerAbovePhysics;
            if (typeof cur.tag === 'string') merged.tag = cur.tag;
            const c = cloneEvalWorldSnapshot(merged);
            if (c) {
                evalWorldCheckpointSnapshot = c;
                mergedCheckpointOk = true;
            } else {
                setEvalWorldCheckpoint();
            }
        } else {
            setEvalWorldCheckpoint();
        }
    } else {
        setEvalWorldCheckpoint();
    }
    const doubleBar = !!(opts && opts.doubleBarDuration);
    const curDur = typeof musicTiming.getBarDuration === 'function' ? musicTiming.getBarDuration() : 4;
    let barSeconds = 4;
    if (doubleBar) {
        const next = curDur * 2;
        if (Number.isFinite(next) && next > 0) barSeconds = next;
    }
    musicTiming.setBarDuration(barSeconds);
    musicTiming.reset();
    mouseRecorderSystem.state.barNumber = 0;
    _lastReplayTotalTime = 0;
    if (mergedCheckpointOk) {
        restoreEvalWorldPhysicsFromCheckpointIfAny();
        if (typeof collisionSystem.flushPendingGoHome === 'function') collisionSystem.flushPendingGoHome();
    }
    if (evalWorldBarDurationParamsRef) evalWorldBarDurationParamsRef.barDuration = barSeconds;
    if (evalWorldPane && typeof evalWorldPane.refresh === 'function') evalWorldPane.refresh();
    if (typeof playheadGranular.isPlayheadGranularInitialized === 'function' && playheadGranular.isPlayheadGranularInitialized()) {
        playheadGranular.seekPlayheadToFirstNote(w.gameWorld);
    }
    mouseRecorderSystem.updateReplayPositions(0);
}

/**
 * Pass: commit any in-progress bar recording, set a bar-loop physics checkpoint, then restart the bar clock at 0
 * with a 4s bar. If this commit added a recording and we have a bar-start baseline (from the last bar boundary),
 * the checkpoint uses the same merge as end-of-bar auto-pass: bar-start snapshot + current recordings/paint, so
 * spawn replay does not stack on top of bodies already produced during the take. Otherwise checkpoint is the full
 * current world. Each 4s boundary still restores the checkpoint (same as C) while recordings accumulate.
 */
export function passEvalWorldBar() {
    if (!w?.gameWorld) return;
    barExtendedThisCycle = false;
    mouseRecorderSystem.startNewBar();
    if (autoPassTailPending && passBaselineSnapshot) {
        applyPassEvalWorldBarTail({
            useRecordedBarStartBaseline: passBaselineSnapshot,
            doubleBarDuration: false
        });
    } else {
        applyPassEvalWorldBarTail(undefined);
    }
}

/**
 * Instant Replay: commit any in-progress recording, then seek bar time to the earliest event across all
 * recordings (skip dead silence at the start). Recordings are not modified — we just seek the clock.
 * If there are no recordings yet, just seeks to t=0.
 */
export function instantReplay() {
    if (!w?.gameWorld) return;
    mouseRecorderSystem.startNewBar();
    const allRecs = mouseRecorderSystem.getState().allRecordings;
    let minT = 0;
    if (allRecs.length > 0) {
        let earliest = Infinity;
        for (const rec of allRecs) {
            const offset = rec.timeline?.offset ?? 0;
            const firstEvent = rec.mouseEvents?.[0] ?? rec.spawnEvents?.[0];
            const localT = firstEvent?.timestamp ?? 0;
            const t = offset + localT;
            if (t < earliest) earliest = t;
        }
        if (Number.isFinite(earliest) && earliest > 0) minT = earliest;
    }
    const barDuration = musicTiming.getBarDuration();
    const barNumber = musicTiming.getBarNumber();
    const newTotalTime = musicTiming.getBarOrigin() + barNumber * barDuration + minT;
    musicTiming.setState({ barNumber, currentBarTime: minT, totalTime: newTotalTime });
    _lastReplayTotalTime = newTotalTime;
    mouseRecorderSystem.state.barNumber = barNumber;
    mouseRecorderSystem.updateReplayPositions(newTotalTime);
    if (typeof playheadGranular.isPlayheadGranularInitialized === 'function' && playheadGranular.isPlayheadGranularInitialized()) {
        playheadGranular.seekPlayheadToFirstNote(w.gameWorld);
    }
    restoreEvalWorldPhysicsFromCheckpointIfAny();
}

/** Advance the live Place by one sim tick (recordings + physics + replay grabs). */
export function stepEvalWorldSim() {
    if (!w) return;
    const dt = MODULE_EVAL_DT;
    const prevOverride = _simDtOverride;
    const prevSpeed = gameSpeed;
    const prevPaused = _isPaused;
    _simDtOverride = dt;
    gameSpeed = 1;
    _isPaused = false;
    try {
        updateEvalWorld();
        _syncEvalStepCursors();
        if (LJS.box2d?.world) {
            LJS.box2d.world.Step(dt, LJS.box2d.velocityIterations, LJS.box2d.positionIterations);
            for (const o of LJS.box2d.objects) {
                if (o.body && !o.destroyed) {
                    o.pos = LJS.box2d.vec2From(o.body.GetPosition());
                    o.angle = -o.body.GetAngle();
                }
            }
        }
        flushEvalWorldCollisionQueues();
    } finally {
        _simDtOverride = prevOverride;
        gameSpeed = prevSpeed;
        _isPaused = prevPaused;
    }
}

/** Advance the live Place (recordings + physics + replay grabs) up to `targetTotalTime`. */
export function fastForwardEvalWorld(targetTotalTime, maxSeconds = 30) {
    if (!w) return;
    const dt = MODULE_EVAL_DT;
    let guard = 0;
    const maxSteps = Math.ceil(Math.max(30, maxSeconds) / dt);
    while (musicTiming.getTotalTime() + 1e-4 < targetTotalTime && guard++ < maxSteps) {
        stepEvalWorldSim();
    }
}

/**
 * Restore only persisted physics from the checkpoint; keep music timing and mouse recordings as-is.
 * Walls, tunnels, lava, water wheels, and other level geometry stay from the live world; values and
 * other dynamic persisted bodies are removed and recreated from the checkpoint (replay ghosts follow recordings).
 */
function restoreEvalWorldPhysicsFromCheckpointIfAny() {
    if (!evalWorldCheckpointSnapshot || !w?.gameWorld) return;
    const snapshot = evalWorldCheckpointSnapshot;
    const gw = w.gameWorld;
    if (beforeClearAllCallback) beforeClearAllCallback();
    destroyAllSprings(gw);
    removePersistedDynamicObjectsForBarCheckpoint(gw, (obj) => {
        collisionSystem.cleanupObject(obj);
        if (beforeRemoveObjectCallback) {
            const remaining = objectRegistry.getAllRenderableObjects(gw) || [];
            beforeRemoveObjectCallback(obj, remaining);
        }
    });
    const dynamicIndexToObj = new Map();
    const createdDynamic = [];
    const objEntries = Array.isArray(snapshot.objects) ? snapshot.objects : [];
    for (let i = 0; i < objEntries.length; i++) {
        const ent = objEntries[i];
        if (!ent || !isPersistedEvalWorldType(ent.type)) continue;
        if (isCheckpointLevelStaticType(ent.type)) continue;
        const obj = deserializeObject(ent, LJS);
        if (obj) {
            objectRegistry.addObjectToAppropriateCollection(obj, gw);
            createdDynamic.push(obj);
            dynamicIndexToObj.set(i, obj);
        }
    }
    if (createdDynamic.length) {
        finalizeWaterWheelJointsAfterSnapshotLoad(gw, createdDynamic);
    }
    if (Array.isArray(snapshot.springs) && snapshot.springs.length > 0) {
        restoreSpringsFromCheckpointKeepingLevelStatics(gw, snapshot.springs, objEntries, dynamicIndexToObj);
    }
    undoStack.length = 0; redoStack.length = 0;
}

/**
 * Quick-save: overwrite the level currently loaded (_activeLevelId). Falls back to the
 * most-recently-created level, or creates a new one named "Quick save", when nothing is active
 * yet (e.g. a fresh session that hasn't loaded/saved anything).
 * @returns {Promise<void>}
 */
export async function quickSaveToStorage() {
    if (_moduleEditState) { _saveModuleInPlace(); return; }
    await _worldReady;
    const now = Date.now();
    const recents = _regularLevels();
    const target = _resolveActiveLevel() || (recents.length > 0 ? recents[0] : null);
    if (target) {
        const updated = _snapshotAndDeriveLevel(target);
        if (!updated) return;
        _activeLevelId = target.id;
        _commitLevelSnapshot({ ...updated, updatedAt: now }, { thumbnailFallback: target.thumbnail });
    } else {
        const newId = _newLevelId();
        const updated = _snapshotAndDeriveLevel({ id: newId, name: 'Quick save', interface: null, createdAt: now, thumbnail: null, tag: null });
        if (!updated) return;
        _activeLevelId = newId;
        _commitLevelSnapshot({ ...updated, updatedAt: now }, { thumbnailFallback: null });
    }
}

/**
 * Quick-load: reload the currently active level from its last save (discarding unsaved
 * changes). Falls back to the most-recently-created regular level when nothing is active yet.
 * @returns {Promise<void>}
 */
export async function quickLoadFromStorage() {
    if (_moduleEditState) {
        reportEvalError('Cannot load while editing a module — close the module editor first.');
        return;
    }
    await _worldReady;
    const recents = _regularLevels();
    const target = _resolveActiveLevel() || (recents.length > 0 ? recents[0] : null);
    if (!target) { reportEvalError('No saved levels to load.'); return; }
    loadSnapshot(target.snapshot);
    setCurrentLevelTag(target.tag || '');
    _activeLevelId = target.id;
}

/** Save the current scene as a new named level. If name is empty, uses a timestamp. */
export async function saveAsNewLevel(name) {
    await _worldReady;
    const now = Date.now();
    const levelName = (name || '').trim() || `Level ${new Date(now).toLocaleTimeString()}`;
    const newId = _newLevelId();
    const updated = _snapshotAndDeriveLevel({ id: newId, name: levelName, interface: null, createdAt: now, thumbnail: null, tag: getCurrentLevelTag() || null });
    if (!updated) return;
    _activeLevelId = newId;
    _commitLevelSnapshot({ ...updated, updatedAt: now }, {
        thumbnailFallback: null,
        onCommitted: () => _refreshWorldView(),
    });
}

/** Whole world (all Places), not the live scene snapshot. */
export function exportWorldObject({ stripThumbnails = false } = {}) {
    _flushAutosave();
    const raw = JSON.parse(JSON.stringify(_world));
    return stripThumbnails ? cloneWorldStrippingThumbnails(raw) : raw;
}

export function downloadWorldToFile() {
    downloadJson(`eval-world-world-${Date.now()}.json`, exportWorldObject());
}

export async function replaceWorldFromObject(world) {
    if (!isWorldDocument(world)) throw new Error('Not a world document (missing levels[])');
    _worldAutosave.cancelPending();
    _cloudAutosave.cancelPending();
    _world = world;
    if (_world.version == null) _world.version = 2;
    if (!Array.isArray(_world.levels)) _world.levels = [];
    ensureNand2TetrisPlaces(_world, _newLevelId);
    ensureMimasChipPlaces(_world, _newLevelId);
    _saveWorld();
    for (const level of _moduleLevels()) _buildLevelEvalAudio(level);
    const target = _resolveActiveLevel() || _regularLevels()[0] || _world.levels[0] || null;
    if (target?.snapshot) {
        loadSnapshot(target.snapshot);
        setCurrentLevelTag(target.tag || '');
        _activeLevelId = target.id;
    }
    _refreshWorldView();
    return { id: target?.id ?? null, name: target?.name ?? null, levels: _world.levels.length };
}

export async function importWorldOrSnapshotFromFile() {
    const data = await pickJsonFile();
    if (!data) return null;
    if (isWorldDocument(data)) return replaceWorldFromObject(data);
    if (isSnapshotDocument(data)) {
        loadSnapshot(data);
        return { snapshot: true };
    }
    throw new Error('Unrecognized JSON — need a world (levels[]) or a Place snapshot (objects[])');
}

export async function syncWorldToBackup({ milestone = false, kind = null } = {}) {
    _flushAutosave();
    const world = cloneWorldStrippingThumbnails(_world);
    const gzipBytes = await gzipUtf8(JSON.stringify(world));
    const result = await pushWorldGzip(gzipBytes, kind || (milestone ? 'milestone' : 'auto'));
    _lastCloudSha = result.sha256 || _lastCloudSha;
    _backupStats.lastSha = _lastCloudSha || _backupStats.lastSha;
    if (result && result.skipped !== undefined) _backupEnabled = true;
    if (result?.skipped) {
        _backupStats.skips += 1;
        _backupStats.lastSkipAt = Date.now();
    } else {
        _backupStats.writes += 1;
        _backupStats.lastWriteAt = Date.now();
        _backupStats.lastBytes = gzipBytes.byteLength;
        _backupStats.lastLocalChangeAt = Date.now();
    }
    _backupStats.pending = false;
    _backupStats.lastError = null;
    _syncBackupHud();
    return result;
}

/** @deprecated use syncWorldToBackup */
export const syncWorldToS2 = syncWorldToBackup;

export async function restoreWorldFromBackup({ milestone = false, kind = null } = {}) {
    const bytes = await pullWorldGzip(kind || (milestone ? 'milestone' : 'auto'));
    if (!bytes) throw new Error('No sqlite snapshot for that kind yet');
    const json = JSON.parse(await gunzipUtf8(bytes));
    const info = await replaceWorldFromObject(json);
    _lastCloudSha = await sha256Hex(bytes);
    return info;
}

/** @deprecated use restoreWorldFromBackup */
export const restoreWorldFromS2 = restoreWorldFromBackup;

const GZIP_STORAGE_PREFIX = 'gz1:';

/** Base64-encode bytes in chunks to avoid call stack limits. */
function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

/** Base64-decode to Uint8Array. */
function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * Compress a string with gzip. Prefer { encoding: 'gz2', bytes } in IndexedDB (no second base64 wrap).
 * Falls back to the uncompressed string if CompressionStream is missing or gzip fails.
 * @param {string} str - Plain JSON or text
 * @returns {Promise<string|{encoding:string, bytes:Uint8Array}>}
 */
function _asU8(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return new Uint8Array(bytes);
}

async function compressForStorage(str) {
    if (typeof CompressionStream === 'undefined') return str;
    try {
        const blob = new Blob([new TextEncoder().encode(str)]);
        const stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
        const compressed = await new Response(stream).arrayBuffer();
        // Store gzip bytes directly — wrapping them in another base64 string used to OOM/quota-fail on audio worlds.
        return { encoding: 'gz2', bytes: new Uint8Array(compressed) };
    } catch (e) {
        ewWarn('Gzip compress failed, storing uncompressed:', e?.message ?? e);
        return str;
    }
}

/**
 * Decompress a storage string (legacy uncompressed or "gz1:" + base64). Sync for legacy, async for gzip.
 * @param {string} stored - Value from storage
 * @returns {Promise<string>} Decompressed string (JSON or text)
 */
async function decompressFromStorage(stored) {
    if (!stored) return stored;
    if (typeof stored === 'object' && stored.encoding === 'gz2' && stored.bytes) {
        try {
            const bytes = _asU8(stored.bytes);
            if (typeof DecompressionStream === 'undefined') return stored;
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
            const decompressed = await new Response(stream).arrayBuffer();
            return new TextDecoder().decode(decompressed);
        } catch (e) {
            ewWarn('Gzip decompress failed:', e?.message ?? e);
            return stored;
        }
    }
    if (typeof stored !== 'string') return stored;
    if (!stored.startsWith(GZIP_STORAGE_PREFIX)) return stored;
    if (typeof DecompressionStream === 'undefined') return stored;
    try {
        const base64 = stored.slice(GZIP_STORAGE_PREFIX.length);
        const bytes = base64ToBytes(base64);
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        const decompressed = await new Response(stream).arrayBuffer();
        return new TextDecoder().decode(decompressed);
    } catch (e) {
        ewWarn('Gzip decompress failed:', e?.message ?? e);
        return stored;
    }
}


/** Capture thumbnail = screenshot of the game (correct background + trails/UI). */
function captureEvalWorldThumbnail() {
    try {
        const mainCanvas = LJS.mainCanvas;
        if (!mainCanvas || typeof document === 'undefined') return null;

        const w = mainCanvas.width;
        const h = mainCanvas.height;
        if (!w || !h) return null;

        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = w;
        thumbCanvas.height = h;
        const ctx = thumbCanvas.getContext('2d');
        if (!ctx) return null;

        // Fill background with game clear color (avoids black from engine's combineCanvases)
        try {
            if (LJS.canvasClearColor && typeof LJS.canvasClearColor.toString === 'function') {
                ctx.fillStyle = LJS.canvasClearColor.toString();
            }
        } catch (_) {}
        ctx.fillRect(0, 0, w, h);

        if (LJS.glEnable && typeof LJS.glCopyToContext === 'function') {
            try {
                LJS.glCopyToContext(ctx);
            } catch (_) {}
        }
        try {
            ctx.drawImage(mainCanvas, 0, 0);
        } catch (_) {}

        let dataUrl = null;
        try {
            dataUrl = thumbCanvas.toDataURL('image/webp', 0.8);
        } catch (_) {}
        if (!dataUrl) {
            try {
                dataUrl = thumbCanvas.toDataURL('image/png');
            } catch (_) {}
        }
        return dataUrl || null;
    } catch (_) {
        return null;
    }
}

/** Capture thumbnail on the next painted frame so the image includes the latest frame (trails, etc.). */
function captureEvalWorldThumbnailNextFrame(callback) {
    if (typeof requestAnimationFrame !== 'function') {
        const url = captureEvalWorldThumbnail();
        if (typeof callback === 'function') callback(url);
        return;
    }
    requestAnimationFrame(() => {
        const url = captureEvalWorldThumbnail();
        if (typeof callback === 'function') callback(url);
    });
}

/** Small size for empty value spawned when cursor clicks empty space. */
const SMALL_EMPTY_VALUE_SIZE = vec2(0.7, 0.5);

/** Half-gap for tunnel channel (from centerline to each wall). Scaled from empty value size via tunnelHalfGapMultiplier. */
function getTunnelHalfGap() {
    const v = SMALL_EMPTY_VALUE_SIZE;
    return Math.min(v.x, v.y) / 2 * tunnelHalfGapMultiplier;
}

/** Last bar-relative time used when replaying spawn events; reset each new bar. */
let _lastReplayTotalTime = 0;
/** True while named in-ports are empty so Place recordings stay parked. */
let _replayHeldForEmptyInPorts = false;
/** Set when a committed bar recording has content; Pass tail runs at end of that bar transition. */
let autoPassTailPending = false;
/** Full snapshot after restore at the last bar boundary = physics/paint at start of the bar that just ended (for auto-pass checkpoint). */
let passBaselineSnapshot = null;
/** True while applying replayed spawn events so we don't record them into the current bar. */
let isReplayingSpawnEvents = false;
/** When true, _registerSpawnedObject skips recording the next spawn event (used by pokeModuleOutAtPos to record 'module-out' instead). */
let _suppressNextSpawnRecord = false;
/** Objects spawned via 'module-out' replay events; consumed by the replay cursor. Kept a few
 *  ticks so a spawn that fires the step before the press still gets grabbed (not a second pop). */
let _pendingReplaySpawns = [];
/** True if the mouse was held on the previous frame — used to detect the release edge for resetting barExtendedThisCycle. */
let prevMouseHeld = false;
/** True once the current physical hold gesture has already triggered an extension. Resets on mouse release (not on recording commit). */
let barExtendedThisCycle = false;
/** totalTime value when the active looper pedal started recording (used to compute loopDuration at immediate commit). */
let _looperRecordingStartTotalTime = 0;
/** Last beat index (0–3) fired for TIK/TOK; reset to -1 each bar. */
let _lastBeat = -1;
/** Shared Web Audio context for TIK/TOK sounds; created on first use. */
let _beatAudioCtx = null;
/** Map pedalId → timestamp (ms) of last rejected tap, for visual flash feedback. */
const _pedalRejectedFlash = new Map();

/** Typing mode: M to enter, buffer letters/digits, Tab/Enter to spawn value at cursor and exit. */
let typingModeActive = false;
let typingBuffer = '';
/** True for one frame after entering via M so we don't add that M to the buffer. */
let justEnteredTypingMode = false;

/** Native <input> used when in typing mode for mobile keyboards, backspace, arrows, IME. */
let typingInputEl = null;

export function isTypingMode() {
    return typingModeActive;
}

/** True when the native typing input is visible and focused (so key handling is done by the input). */
export function isUsingNativeTypingInput() {
    return typingInputEl && typingInputEl.offsetParent !== null;
}

function ensureTypingInputElement() {
    if (typingInputEl) return typingInputEl;
    const el = document.createElement('input');
    el.type = 'text';
    el.autocomplete = 'off';
    el.placeholder = 'Value or `op (e.g. `= `eval `prism `gate `copy `in `out); Tab or Enter to spawn';
    el.setAttribute('aria-label', 'Typing: value or backtick then operator (e.g. `= `eval `prism `gate `copy `in `out); Tab or Enter to spawn at cursor');
    Object.assign(el.style, {
        position: 'fixed',
        left: '20px',
        top: '200px',
        width: 'min(320px, calc(100vw - 40px))',
        padding: '10px 12px',
        fontSize: '18px',
        fontFamily: 'sans-serif',
        zIndex: '10000',
        border: '2px solid rgba(255,255,255,0.8)',
        borderRadius: '6px',
        background: 'rgba(0,0,0,0.85)',
        color: '#fff',
        outline: 'none',
        boxSizing: 'border-box',
        display: 'none'
    });
    el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            const raw = el.value;
            el.value = '';
            el.style.display = 'none';
            exitTypingMode();
            if (w?.gameWorld && raw.trim() !== '') {
                spawnParsedAt(parseTypingBufferForSpawn(raw), LJS.mousePos, w.gameWorld);
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            el.value = '';
            el.style.display = 'none';
            exitTypingMode();
        }
    });
    document.body.appendChild(el);
    typingInputEl = el;
    return el;
}

export function enterTypingMode() {
    typingModeActive = true;
    typingBuffer = '';
    justEnteredTypingMode = true;
    const el = ensureTypingInputElement();
    el.value = '';
    el.style.display = 'block';
    el.focus();
}

function exitTypingMode() {
    typingModeActive = false;
    typingBuffer = '';
    justEnteredTypingMode = false;
    if (typingInputEl) {
        typingInputEl.value = '';
        typingInputEl.style.display = 'none';
    }
}

/** Returns true once after entering typing mode via M; call when handling KeyM so we skip adding that M to the buffer. Clears the flag. */
export function consumedEnterKeyM() {
    const skip = justEnteredTypingMode;
    justEnteredTypingMode = false;
    return skip;
}

export function appendToTypingBuffer(char) {
    typingBuffer += char;
}

/** Remove the last character from the typing buffer (for Backspace). No-op if buffer empty. */
export function removeLastFromTypingBuffer() {
    if (typingBuffer.length > 0) typingBuffer = typingBuffer.slice(0, -1);
}

export function getTypingBuffer() {
    if (typingInputEl && typingInputEl.offsetParent !== null) return typingInputEl.value;
    return typingBuffer;
}

/**
 * Spawn a value box or operator with the current typing buffer at pos, clear buffer, and exit typing mode.
 * If buffer starts with backtick (e.g. `=), spawns operator; otherwise spawns value.
 * @param {Vector2} pos - world position (e.g. cursor)
 * @param {Object} gameWorld
 * @returns {LogicalValueObject|LogicalFunctionObject|null} the new object, or null if gameWorld invalid / no spawn
 */
export function flushTypingBufferAt(pos, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects) {
        exitTypingMode();
        return null;
    }
    const raw = (typingInputEl && typingInputEl.offsetParent !== null) ? typingInputEl.value : typingBuffer;
    exitTypingMode();
    const parsed = parseTypingBufferForSpawn(raw);
    return spawnParsedAt(parsed, pos, gameWorld);
}

/**
 * Build a closure-based undo/redo command for a freshly-spawned object.
 * undo: destroys the object and removes it from the world.
 * redo: re-serializes at undo time and recreates on redo (best-effort; silently skips if deserialization fails).
 * @param {Object} initialObj - the spawned object
 * @param {Object} gw - gameWorld reference
 * @returns {{ undo: Function, redo: Function }}
 */
function _makeSpawnUndoCmd(initialObj, gw) {
    let serialized = null;
    return {
        _obj: initialObj,
        undo() {
            const obj = this._obj;
            if (!obj || !gw) return;
            if (beforeRemoveObjectCallback) beforeRemoveObjectCallback(w, obj, null);
            if (!obj.destroyed) serialized = serializeObject(obj); // capture before destroy for redo
            if (!obj.destroyed && obj.destroy) obj.destroy();
            objectRegistry.removeObjectFromCollections(obj, gw);
        },
        redo() {
            if (!serialized || !gw) return;
            const recreated = deserializeObject(serialized);
            if (!recreated) return;
            objectRegistry.addObjectToAppropriateCollection(recreated, gw);
            if (typeof attachPendingWaterWheelMotor === 'function') attachPendingWaterWheelMotor(recreated);
            this._obj = recreated; // update reference so the next undo targets the new object
        }
    };
}

/**
 * Spawn a small empty value (LogicalValueObject with undefined value, displays as '∅') at pos and add to gameWorld.
 * Used when cursor presses on empty space so it can drag something.
 * @param {Vector2} pos - world position
 * @param {Object} gameWorld
 * @returns {LogicalValueObject|null} the new object, or null if gameWorld invalid
 */
export function spawnSmallEmptyValue(pos, gameWorld, skipUndo = false) {
    if (!gameWorld || !gameWorld.physicsObjects) return null;
    const obj = new LogicalValueObject(pos, SMALL_EMPTY_VALUE_SIZE, undefined);
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    if (!skipUndo) pushUndo(_makeSpawnUndoCmd(obj, gameWorld));
    return obj;
}

/**
 * Spawn a value box for a given in-port operator at the given position, without recording a spawn event.
 * Used by live and replay cursors when poking an in-port so the value is treated as "given" rather than part of the recording.
 * @param {Vector2} pos
 * @param {Object} inObj
 * @param {Object} gameWorld
 * @returns {LogicalValueObject|null}
 */
export function spawnInValueBoxAtCursor(pos, inObj, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects) return null;
    // Unset in-port: poke grabs nothing, same as an empty list slot.
    if (!inObj || inObj.inValue === undefined || inObj.inValue === null) return null;
    const obj = new LogicalValueObject(pos, SMALL_EMPTY_VALUE_SIZE, inObj.inValue);
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    pushUndo(_makeSpawnUndoCmd(obj, gameWorld));
    return obj;
}

/** Seconds a copy-grab clone (without a tracked source position) must spend with zero overlaps before turning solid. */
const COPY_GRAB_SOLID_DELAY = 0.1;
/** Distance the clone must travel from its source before turning solid (world units). */
const COPY_GRAB_GHOST_DIST = 1.5;

/**
 * Value from copy-grab (or in-port / ∅ spawn under copy-grab): sensor-only until it moves away from source or {@link COPY_GRAB_SOLID_DELAY} with no contacts.
 * @param {LogicalValueObject} obj
 */
export function applyCopyToolDeferredSolidPhysics(obj) {
    if (!obj || obj.type !== 'value' || typeof obj.setSensor !== 'function') return;
    obj._copyToolDeferSolidPhysics = true;
    obj._copyToolContactCount = 0;
    obj._copyToolSeparateAccum = 0;
    obj.setSensor(true);
}

/**
 * Clone an existing value at pos for copy-grab; original is left in the world. Undo records the spawn.
 * @param {boolean} [skipUndo=false] - when true (e.g. replay cursor), do not push an undo entry
 * @returns {LogicalValueObject|null}
 */
export function spawnGrabbableValueCloneFromSource(source, pos, gameWorld, skipUndo = false) {
    if (!gameWorld || !gameWorld.physicsObjects || !source || source.type !== 'value') return null;
    const size = source.size ? vec2(source.size.x, source.size.y) : vec2(1, 1);
    const copiedValue = collisionSystem.deepCopy(source.value);
    const clone = new LogicalValueObject(pos, size, copiedValue);
    if (source.color && clone.color && typeof clone.color.set === 'function') {
        clone.color.set(source.color.r, source.color.g, source.color.b, source.color.a);
    }
    clone.homePosition = undefined;
    clone.homeAngle = undefined;
    if (typeof clone.setLinearVelocity === 'function') {
        clone.setLinearVelocity(vec2(0, 0));
    }
    objectRegistry.addObjectToAppropriateCollection(clone, gameWorld);
    applyCopyToolDeferredSolidPhysics(clone);
    clone._copyToolSourcePos = vec2(source.pos.x, source.pos.y);
    if (!skipUndo) pushUndo(_makeSpawnUndoCmd(clone, gameWorld));
    return clone;
}

function updateListPopGhosts(gameWorld) {
    if (!gameWorld?.physicsObjects) return;
    for (const obj of gameWorld.physicsObjects) {
        const imm = obj._listPopImmunity;
        if (!imm || obj.destroyed) continue;
        const dx = (obj.pos?.x ?? 0) - imm.spawnPos.x;
        const dy = (obj.pos?.y ?? 0) - imm.spawnPos.y;
        if (dx * dx + dy * dy >= imm.minDist * imm.minDist) {
            obj._listPopImmunity = null;
            if (typeof obj.setSensor === 'function') obj.setSensor(false);
        }
    }
}

function updateModulePopGhosts(gameWorld) {
    if (!gameWorld?.physicsObjects) return;
    for (const obj of gameWorld.physicsObjects) {
        const imm = obj._modulePopImmunity;
        if (!imm || obj.destroyed) continue;
        const dx = (obj.pos?.x ?? 0) - imm.spawnPos.x;
        const dy = (obj.pos?.y ?? 0) - imm.spawnPos.y;
        if (dx * dx + dy * dy >= imm.minDist * imm.minDist) {
            obj._modulePopImmunity = null;
            if (typeof obj.setSensor === 'function') obj.setSensor(false);
        }
    }
}

function updateCopyGrabDeferredSolid(gameWorld, dt) {
    if (!gameWorld?.physicsObjects) return;
    for (const obj of gameWorld.physicsObjects) {
        if (!obj._copyToolDeferSolidPhysics || obj.destroyed) continue;
        if (obj._copyToolSourcePos) {
            // Distance-based: turn solid once clone is dragged far enough from its source
            if (obj.pos.distance(obj._copyToolSourcePos) >= COPY_GRAB_GHOST_DIST) {
                obj._copyToolDeferSolidPhysics = false;
                obj._copyToolSourcePos = null;
                obj._copyToolContactCount = 0;
                obj._copyToolSeparateAccum = 0;
                if (typeof obj.setSensor === 'function') obj.setSensor(false);
            }
            continue;
        }
        // Time-based fallback for in-port/null spawns without a tracked source position
        if ((obj._copyToolContactCount | 0) > 0) {
            obj._copyToolSeparateAccum = 0;
            continue;
        }
        obj._copyToolSeparateAccum = (obj._copyToolSeparateAccum || 0) + dt;
        if (obj._copyToolSeparateAccum >= COPY_GRAB_SOLID_DELAY) {
            obj._copyToolDeferSolidPhysics = false;
            obj._copyToolSeparateAccum = 0;
            obj._copyToolContactCount = 0;
            if (typeof obj.setSensor === 'function') obj.setSensor(false);
        }
    }
}

/**
 * Get note name (e.g. "C4") for scale degree 1–9 using current scale.
 * @param {string} scaleKey - key into SCALE_DEFINITIONS
 * @param {number} degree - 1–9 (scale degree)
 * @returns {string|null} note label or null if invalid
 */
function getNoteForScaleDegree(scaleKey, degree) {
    const def = SCALE_DEFINITIONS[scaleKey];
    if (!def || degree < 1 || degree > 9) return null;
    const semitones = def.intervals[degree - 1];
    const totalSemitones = def.root + semitones;
    const noteIndex = ((totalSemitones % 12) + 12) % 12;
    const octave = WHISTLE_SCALE_BASE_OCTAVE + Math.floor(totalSemitones / 12);
    return NOTE_NAMES[noteIndex] + octave;
}

/**
 * Map raw whistle value (0–10) to the value to spawn. 1–9 → note (Tone.js sampler piano: C4–D5); 0 and 10 → numeric.
 * @param {number} rawValue - 0–10 from whistle
 * @returns {string|number} value to pass to spawnValueBoxAtCursor
 */
export function getWhistleSpawnValue(rawValue) {
    if (rawValue >= 1 && rawValue <= 9) {
        return NUMBER_KEY_NOTES[rawValue - 1];
    }
    return rawValue;
}

/**
 * Spawn a value box (LogicalValueObject) at the given position with the given value (e.g. a typed letter).
 * @param {Vector2} pos - world position (e.g. cursor)
 * @param {*} value - value to display (string, number, boolean, etc.)
 * @param {Object} gameWorld
 * @returns {LogicalValueObject|null} the new object, or null if gameWorld invalid
 */
/**
 * Shared post-construction step for all user-spawnable objects:
 * registers with objectRegistry, optionally records the spawn event, and pushes an undo/redo command.
 * @param {Object} obj - already-constructed logical object
 * @param {Object} gameWorld
 * @param {string} kind - spawn event kind ('value', 'operator', 'eval', 'prism', 'gate', 'copy', 'magnet', 'in', 'out')
 * @param {*} payload - value/operatorName passed to recordSpawnEvent
 * @returns {Object} the same obj (for chaining)
 */
function _registerSpawnedObject(obj, gameWorld, kind, payload) {
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    if (_captureMode) _captureGroupObjects.push(obj);
    const suppressThisRecord = _suppressNextSpawnRecord;
    _suppressNextSpawnRecord = false;
    if (recordingEnabled && !isReplayingSpawnEvents && !suppressThisRecord) {
        obj.liveRecorded = true;
        mouseRecorderSystem.recordSpawnEvent(obj.pos.x, obj.pos.y, kind, payload, musicTiming.getTotalTime() - _looperRecordingStartTotalTime);
    }
    pushUndo(_makeSpawnUndoCmd(obj, gameWorld));
    return obj;
}

export function spawnValueBoxAtCursor(pos, value, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects) return null;
    const obj = new LogicalValueObject(pos, SMALL_EMPTY_VALUE_SIZE, value);
    return _registerSpawnedObject(obj, gameWorld, 'value', value);
}

/** Unique default name ("in1", "in2", ...) by scanning sibling port objects already in gameWorld. */
function _uniquePortName(prefix, gameWorld) {
    const existing = new Set(
        (objectRegistry.getAllRenderableObjects(gameWorld) || [])
            .filter(o => o.type === prefix)
            .map(o => o.paramName)
    );
    let n = 1;
    while (existing.has(`${prefix}${n}`)) n++;
    return `${prefix}${n}`;
}

const PORT_OBJECT_SIZE = vec2(1.4, 1.4);

/**
 * Place a new in/out port object at the cursor — this IS how a Place gets (or grows) an
 * interface now; no separate declaration step. Auto-names it uniquely so it's never blank;
 * callers should immediately offer the rename input so hand-labeling is the natural next step.
 * `name` skips the unique default when the caller already knows the interface label (e.g. "n").
 */
export function spawnInPortAtCursor(pos, gameWorld, name) {
    if (!gameWorld) return null;
    const obj = new LogicalInObject(pos, PORT_OBJECT_SIZE, (name || '').trim() || _uniquePortName('in', gameWorld));
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    pushUndo({ undo() {
        if (obj.destroyed) return;
        if (obj.destroy) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, gameWorld);
    } });
    return obj;
}

export function spawnOutPortAtCursor(pos, gameWorld, name) {
    if (!gameWorld) return null;
    const obj = new LogicalOutObject(pos, PORT_OBJECT_SIZE, (name || '').trim() || _uniquePortName('out', gameWorld));
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    pushUndo({ undo() {
        if (obj.destroyed) return;
        if (obj.destroy) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, gameWorld);
    } });
    return obj;
}

export function spawnListAtCursor(pos, gameWorld) {
    if (!gameWorld?.physicsObjects) return null;
    return _registerSpawnedObject(new LogicalListObject(pos), gameWorld, 'list', null);
}

// ── PyretObject: TableFactory / Pyret-code objects ──────────────────────────────
// See pyretEnv.js for the shared, persistent Pyret program these objects reference into.

export function spawnTableFactoryAtCursor(pos, gameWorld) {
    if (!gameWorld?.physicsObjects) return null;
    return _registerSpawnedObject(new TableFactoryObject(pos), gameWorld, 'table-factory', null);
}

export function spawnPyretCodeAtCursor(pos, gameWorld) {
    if (!gameWorld?.physicsObjects) return null;
    return _registerSpawnedObject(new PyretCodeObject(pos), gameWorld, 'pyret-code', null);
}

/** Spawns a PyretValueObject — the pyret-flavored analogue of spawnValueBoxAtCursor. */
function spawnPyretValueAtCursor(pos, pyretVarName, displayText, gameWorld) {
    if (!gameWorld?.physicsObjects) return null;
    const obj = new PyretValueObject(pos, null, pyretVarName, displayText);
    return _registerSpawnedObject(obj, gameWorld, 'pyret-value', null);
}

/**
 * Grab a table value from a TableFactory — double-click, see game.js. Defines a fresh table
 * variable in the shared Pyret program and spawns a PyretValueObject bound to it.
 *
 * v1 stub: always defines the fixed sample table from Pyret's own docs
 * (https://pyret.org/docs — "3.1.12 Tables"), ignoring the factory's configured sheet.
 * TODO(real gdrive-sheets): swap this for
 *   `GS.load-spreadsheet("${factoryObj.sheetId}").sheet-by-name("${factoryObj.sheetName}", ${factoryObj.hasHeaderRow})`
 * fed through a `load-table:` block with sanitizers, per the Tables doc's "Loading Tables" section.
 */
export async function grabFromTableFactory(factoryObj, gameWorld, cursorPos) {
    if (!factoryObj || factoryObj.destroyed || !gameWorld) return null;
    const varName = freshVarName('t');
    const sampleTableSource = `table: name, age, favorite-color
  row: "Bob", 12, "blue"
  row: "Alice", 17, "green"
  row: "Eve", 13, "red"
end`;
    const result = await definePyretVariable(varName, sampleTableSource);
    if (factoryObj.destroyed) return null; // object removed from the world while Pyret was still running
    if (!result.ok) {
        reportEvalError('TableFactory grab failed: ' + result.error);
        return null;
    }
    const spawnPos = cursorPos ? vec2(cursorPos.x, cursorPos.y) : vec2(factoryObj.pos.x + 1.5, factoryObj.pos.y);
    return spawnPyretValueAtCursor(spawnPos, varName, result.display, gameWorld);
}

let _pyretConfigModalEl = null;
function _teardownPyretConfigModal() {
    if (_pyretConfigModalEl?.parentNode) _pyretConfigModalEl.parentNode.removeChild(_pyretConfigModalEl);
    _pyretConfigModalEl = null;
}

/** Shared floating config panel shell for TableFactory/PyretCodeObject — fields are caller-supplied. */
function _openPyretConfigModal(anchorObj, title, fields, onSave) {
    _teardownPyretConfigModal();
    const scr = LJS.worldToScreen(anchorObj.pos);
    const panel = document.createElement('div');
    panel.style.cssText = `
        position: fixed; left: ${scr.x + 20}px; top: ${Math.max(10, scr.y - 60)}px;
        z-index: 99999; width: 320px; background: rgba(10,14,24,0.97); color: #e8eef8;
        border: 1px solid rgba(0,180,255,0.5); border-radius: 8px; padding: 12px;
        font-family: monospace; font-size: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.6);
    `;
    const heading = document.createElement('div');
    heading.textContent = title;
    heading.style.cssText = 'font-weight: bold; margin-bottom: 8px; color: #7fd8ff;';
    panel.appendChild(heading);

    const inputs = {};
    for (const f of fields) {
        const row = document.createElement('div');
        row.style.cssText = 'margin-bottom: 8px;';
        const label = document.createElement('label');
        label.textContent = f.label;
        label.style.cssText = 'display:block; margin-bottom: 3px; color:#9fb3c8;';
        row.appendChild(label);
        const el = document.createElement(f.multiline ? 'textarea' : 'input');
        if (!f.multiline) el.type = f.type || 'text';
        else { el.rows = f.rows || 5; el.style.resize = 'vertical'; }
        el.value = f.value ?? '';
        el.style.cssText += 'width: 100%; box-sizing: border-box; background:#0c1420; color:#e8eef8; border:1px solid #2a3a4a; border-radius:4px; padding:4px; font-family:monospace; font-size:12px;';
        row.appendChild(el);
        inputs[f.key] = el;
        panel.appendChild(row);
    }

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex; gap:8px; justify-content:flex-end; margin-top: 4px;';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = 'padding:5px 12px; background:#333; color:#fff; border:1px solid #555; border-radius:4px; cursor:pointer;';
    cancelBtn.onclick = () => _teardownPyretConfigModal();
    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Save';
    saveBtn.style.cssText = 'padding:5px 12px; background:#0e639c; color:#fff; border:none; border-radius:4px; cursor:pointer;';
    saveBtn.onclick = () => {
        const values = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
        _teardownPyretConfigModal();
        onSave(values);
    };
    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(saveBtn);
    panel.appendChild(btnRow);

    document.body.appendChild(panel);
    _pyretConfigModalEl = panel;
    queueMicrotask(() => { inputs[fields[0]?.key]?.focus(); });
}

/** Double-click (or right-click) a TableFactoryObject — configure its Google Sheet link. */
export function openTableFactoryConfig(factoryObj) {
    if (!factoryObj || factoryObj.type !== 'table-factory') return;
    _openPyretConfigModal(factoryObj, '📊 TableFactory (v1: grab still returns the sample table)', [
        { key: 'sheetId', label: 'Spreadsheet ID', value: factoryObj.sheetId },
        { key: 'sheetName', label: 'Sheet name', value: factoryObj.sheetName },
        { key: 'hasHeaderRow', label: 'Has header row? (y/n)', value: factoryObj.hasHeaderRow ? 'y' : 'n' },
    ], (values) => {
        factoryObj.sheetId = values.sheetId.trim();
        factoryObj.sheetName = values.sheetName.trim();
        factoryObj.hasHeaderRow = /^y/i.test(values.hasHeaderRow.trim());
    });
}

/** Double-click a PyretCodeObject — edit its local param name and Pyret expression body. */
export function openPyretCodeConfig(codeObj) {
    if (!codeObj || codeObj.type !== 'pyret-code') return;
    _openPyretConfigModal(codeObj, 'λ Pyret code', [
        { key: 'paramName', label: 'Local name for the dropped-in value', value: codeObj.paramName },
        { key: 'codeSource', label: 'Pyret expression', value: codeObj.codeSource, multiline: true, rows: 6 },
    ], (values) => {
        const newParamName = values.paramName.trim() || 'my-table';
        if (newParamName !== codeObj.paramName) {
            codeObj.inQueues = { [newParamName]: codeObj.inQueues[codeObj.paramName] ?? null };
            codeObj.paramName = newParamName;
        }
        codeObj.codeSource = values.codeSource;
    });
}

/** Return 'front', 'back', or null if worldPos is over a list slot. */
export function getListSlotAtPos(listObj, worldPos) {
    return typeof listObj?.getSlotAtPos === 'function' ? listObj.getSlotAtPos(worldPos) : null;
}

/** Pop from the given slot ('front'|'back'). Spawns at cursorPos; immunity prevents re-absorption until moved away. */
export function pokeListAtPos(listObj, slot, gameWorld, cursorPos) {
    if (!listObj || !gameWorld) return null;
    const val = slot === 'front' ? listObj.popFront() : listObj.popBack();
    if (val === undefined) return null;
    const spawnPos = cursorPos ? vec2(cursorPos.x, cursorPos.y) : vec2(listObj.pos.x, listObj.pos.y);
    const spawned = spawnValueBoxAtCursor(spawnPos, val, gameWorld);
    if (spawned) {
        const minDist = Math.min(listObj.size.x, listObj.size.y) / 2 + 0.6;
        spawned._listPopImmunity = { list: listObj, spawnPos: vec2(spawnPos.x, spawnPos.y), minDist };
        if (typeof spawned.setSensor === 'function') spawned.setSensor(true);
    }
    return spawned;
}

/** Ditto a list slot: spawn a copy of the front/back value without popping the list. */
export function copyListSlotAtPos(listObj, slot, gameWorld, cursorPos) {
    if (!listObj || !gameWorld) return null;
    const items = listObj.items;
    if (!items?.length) return null;
    const val = slot === 'front' ? items[0] : items[items.length - 1];
    if (val === undefined) return null;
    const spawnPos = cursorPos ? vec2(cursorPos.x, cursorPos.y) : vec2(listObj.pos.x, listObj.pos.y);
    // Mouse replay re-clones from the live list; don't also record a stale 'value' spawn.
    _suppressNextSpawnRecord = true;
    const spawned = spawnValueBoxAtCursor(spawnPos, val, gameWorld);
    if (spawned) {
        applyCopyToolDeferredSolidPhysics(spawned);
        spawned._copyToolSourcePos = vec2(listObj.pos.x, listObj.pos.y);
        // Don't let a ditto fall back into the same Pez before it's been dragged onto `+`.
        const minDist = Math.min(listObj.size.x, listObj.size.y) / 2 + 2;
        spawned._listPopImmunity = { list: listObj, spawnPos: vec2(spawnPos.x, spawnPos.y), minDist };
    }
    return spawned;
}

/**
 * If worldPos is on a list slot, poke (pop) or copy-grab (ditto) that end.
 * `hitSlot` is true even when the slot is empty, so the caller should not drag the list body.
 */
export function interactListAtCursor(listObj, worldPos, gameWorld, { copyGrab, cursorPos } = {}) {
    if (!listObj || listObj.type !== 'list' || !gameWorld) return { hitSlot: false, spawned: null };
    const slot = getListSlotAtPos(listObj, worldPos);
    if (!slot) return { hitSlot: false, spawned: null };
    const at = cursorPos || worldPos;
    const spawned = copyGrab
        ? copyListSlotAtPos(listObj, slot, gameWorld, at)
        : pokeListAtPos(listObj, slot, gameWorld, at);
    return { hitSlot: true, spawned };
}

// ── Module spawn / poke API ───────────────────────────────────────────────────

/** Spawn a module instance at pos. moduleName must be registered; falls back to a 1-in/1-out placeholder. */
export function spawnModuleAtCursor(pos, moduleName, gameWorld) {
    if (!gameWorld?.physicsObjects) return null;
    const level = _moduleLevels().find(l => l.name === moduleName);
    const def = level
        ? { name: level.name, levelId: level.id, inPorts: level.interface.inPorts.slice(), outPorts: level.interface.outPorts.slice(), demo: { ...level.interface.demo } }
        : { name: moduleName || '?', levelId: null, inPorts: ['in'], outPorts: ['out'], demo: {} };
    return _registerSpawnedObject(new LogicalModuleObject(pos, null, def), gameWorld, 'module', moduleName || null);
}

/** Returns { kind:'in'|'out', name } for the port at worldPos on moduleObj, or null. */
export function getModulePortAtPos(moduleObj, worldPos) {
    return typeof moduleObj?.getPortAtPos === 'function' ? moduleObj.getPortAtPos(worldPos) : null;
}

/**
 * Scan all modules in gameWorld and return the first one that has a port at worldPos.
 * Module ports extend outside the physics body, so pointCast alone can't find them.
 */
export function findModuleAtPortPos(worldPos, gameWorld) {
    if (!gameWorld) return null;
    for (const obj of objectRegistry.getAllRenderableObjects(gameWorld) || []) {
        if (obj instanceof LogicalPortedObject && typeof obj.getPortAtPos === 'function') {
            if (obj.getPortAtPos(worldPos)) return obj;
        }
    }
    return null;
}

/** Pop a value from the given out-port name. Spawns at cursorPos with pop-immunity. */
export function pokeModuleOutAtPos(moduleObj, portName, gameWorld, cursorPos) {
    if (!moduleObj || !gameWorld) return null;
    const val = moduleObj.popOut(portName);
    if (val === undefined) return null;
    const spawnPos = cursorPos ? vec2(cursorPos.x, cursorPos.y) : vec2(moduleObj.pos.x, moduleObj.pos.y);
    if (moduleObj.type === 'pyret-code') {
        // val is {ok:true, pyretVarName, displayText} or {ok:false, error} — see
        // collisionSystem.js's _evalPyretCodeAndSpawnResult. Not a plain scalar/string like
        // every other module-out result, so it needs its own spawn path (PyretValueObject),
        // not the generic spawnValueBoxAtCursor below.
        if (!val.ok) {
            reportEvalError('Pyret code evaluation failed: ' + val.error);
            return null;
        }
        const spawnedPyret = spawnPyretValueAtCursor(spawnPos, val.pyretVarName, val.displayText, gameWorld);
        if (spawnedPyret) {
            const minDist = Math.min(moduleObj.size.x, moduleObj.size.y) / 2 + 0.6;
            spawnedPyret._modulePopImmunity = { module: moduleObj, spawnPos: vec2(spawnPos.x, spawnPos.y), minDist };
            if (typeof spawnedPyret.setSensor === 'function') spawnedPyret.setSensor(true);
        }
        return spawnedPyret;
    }
    // Suppress the default 'value' spawn record; we record 'module-out' below so replay re-pops the live value.
    _suppressNextSpawnRecord = true;
    const spawned = spawnValueBoxAtCursor(spawnPos, val, gameWorld);
    if (recordingEnabled && !isReplayingSpawnEvents) {
        mouseRecorderSystem.recordSpawnEvent(spawnPos.x, spawnPos.y, 'module-out', portName, musicTiming.getTotalTime() - _looperRecordingStartTotalTime);
    }
    if (spawned) {
        const minDist = Math.min(moduleObj.size.x, moduleObj.size.y) / 2 + 0.6;
        spawned._modulePopImmunity = { module: moduleObj, spawnPos: vec2(spawnPos.x, spawnPos.y), minDist };
        if (typeof spawned.setSensor === 'function') spawned.setSensor(true);
    }
    return spawned;
}

/** Replay a recorded 'module-out' poke: find the live ported object at `pos` and re-pop.
 *  Spawn on the poke (same point the mouse joint attaches) so the spring is not pre-stretched
 *  by a side offset — that offset made drops miss the destination port. Sensor + pop-immunity
 *  keep the new box from fighting the module body. */
function replayModuleOutAtPos(pos, portName, gameWorld) {
    if (!gameWorld) return null;
    const isPorted = o => o && (o.type === 'module' || o.type === 'function' || o.type === 'pyret-code');
    // Prefer the ported object at this slot even if a value is overlapping the poke
    // (pointCast returns the dynamic value first and would skip the operator).
    const staticHit = LJS.box2d.pointCast(pos, false);
    const dynHit = LJS.box2d.pointCast(pos);
    const hit = findModuleAtPortPos(pos, gameWorld)
        || (isPorted(staticHit) ? staticHit : null)
        || (isPorted(dynHit) ? dynHit : null);
    if (isPorted(hit)) {
        return pokeModuleOutAtPos(hit, portName, gameWorld, pos);
    }
    return null;
}

// ── Module editor open / close ────────────────────────────────────────────────

/** After any world load, refresh each module object's cached ports from world.levels. */
function _reconcileModulesFromWorld(gameWorld) {
    if (!gameWorld) return;
    for (const obj of objectRegistry.getAllRenderableObjects(gameWorld) || []) {
        if (obj.type !== 'module') continue;
        const def = obj.moduleDef;
        const level = def.levelId ? _findLevel(def.levelId) : null;
        if (level?.interface) {
            def.name     = level.name;
            def.inPorts  = level.interface.inPorts.slice();
            def.outPorts = level.interface.outPorts.slice();
            def.demo     = { ...level.interface.demo };
        }
        for (const p of def.inPorts)  if (!(p in obj.inQueues))  obj.inQueues[p]  = null;
        for (const p of def.outPorts) if (!(p in obj.outQueues)) obj.outQueues[p] = [];
    }
}

// ── Module headless synchronous evaluation ────────────────────────────────────
// When ALL in-ports of a module are populated, load the inner world, run the
// physics + recording replay synchronously (invisible to the user), then restore
// the outer world with the captured outputs.

const MODULE_EVAL_DT = 1 / 60; // fixed physics timestep for the headless sim

/**
 * Bring each recording's startTotalTime into [0, loopDuration) by subtracting whole multiples
 * of loopDuration. applySnapshot resets totalTime→0 but recordings keep their original commit
 * timestamps — a recording committed at t=45s in a 9s loop will be silent for 45 real seconds
 * after reload. Modulo-reducing keeps the loop phase identical while making it fire immediately.
 * Also wraps any spawn event timestamps that landed past the end of the loop for the same reason.
 */
function _normalizeRecordingStartTimes() {
    const recs = mouseRecorderSystem.getState().allRecordings;
    if (!recs.length) return;
    let changed = false;
    for (const r of recs) {
        const ld = typeof r.loopDuration === 'number' && r.loopDuration > 0 ? r.loopDuration : null;
        if (typeof r.startTotalTime === 'number' && r.startTotalTime !== 0) {
            if (ld !== null) {
                r.startTotalTime = ((r.startTotalTime % ld) + ld) % ld;
            } else {
                r.startTotalTime = 0;
            }
            changed = true;
        }
        // Spawn timestamps can overshoot the loop end if recorded mid-loop.
        // Wrap them into [0, loopDuration) so they fire on every loop, not just after first lap.
        if (ld !== null && Array.isArray(r.spawnEvents)) {
            for (const ev of r.spawnEvents) {
                if (typeof ev.timestamp === 'number' && ev.timestamp >= ld) {
                    ev.timestamp = ((ev.timestamp % ld) + ld) % ld;
                    changed = true;
                }
            }
        }
    }
    if (changed) mouseRecorderSystem.updateReplayPositions(0);
}

/**
 * Resolve what a replay cursor press should grab. Same rules as the live (headed) replay
 * handler in game.js: in-port poke, list ditto/poke, module-out consume, copy-grab clone,
 * optional grab-nearby. Headless module eval and headed playback must share this.
 */
export function resolveReplayCursorGrab(pos, replayTool, gameWorld) {
    const copyGrab = replayTool === 'copy-grab';
    let object = LJS.box2d.pointCast(pos);
    let grabbedSpawnFresh = false;
    if (gameWorld) {
        {
            const inHit = (object && object.type === 'in')
                ? object
                : LJS.box2d.pointCast(pos, false);
            if (inHit && inHit.type === 'in' && !inHit.cantBePoked) {
                const spawned = spawnInValueBoxAtCursor(pos, inHit, gameWorld);
                if (spawned) { object = spawned; grabbedSpawnFresh = true; }
                else if (!object || object.type === 'in') object = null;
            }
        }
        if (object && object.cantBePoked) object = null;
        if (!object || object.type !== 'list') {
            const listHit = LJS.box2d.pointCast(pos, false);
            if (listHit?.type === 'list') object = listHit;
        }
        if (object?.type === 'list') {
            const listTool = copyGrab || replayTool === 'poke';
            if (listTool) {
                const { hitSlot, spawned } = interactListAtCursor(object, pos, gameWorld, {
                    copyGrab, cursorPos: pos,
                });
                if (hitSlot) {
                    if (spawned) { object = spawned; grabbedSpawnFresh = true; }
                    else object = null;
                }
            }
        }
        if (!object || (object.type !== 'module' && object.type !== 'function' && object.type !== 'pyret-code')) {
            const ported = findModuleAtPortPos(pos, gameWorld);
            if (ported) object = ported;
        }
        if (object?.type === 'module' || object?.type === 'function' || object?.type === 'pyret-code') {
            const port = getModulePortAtPos(object, pos);
            if (port?.kind === 'out') {
                // Spawn-event replay already popped this port — grab that box. A second
                // pokeModuleOut would dump the next queued out (the DMux8Way floor pile).
                const pending = consumePendingReplaySpawnNear(pos);
                if (pending) {
                    object = pending;
                    grabbedSpawnFresh = true;
                } else {
                    const popped = pokeModuleOutAtPos(object, port.name, gameWorld, pos);
                    object = popped || null;
                    if (popped) grabbedSpawnFresh = true;
                }
            } else if (port?.kind === 'in') {
                object = null;
            }
        }
        if (!object && getGrabNull()) {
            object = spawnSmallEmptyValue(pos, gameWorld, true);
            if (object) grabbedSpawnFresh = true;
        }
        if (copyGrab && object && object.type === 'value') {
            if (grabbedSpawnFresh) applyCopyToolDeferredSolidPhysics(object);
            else {
                const clone = spawnGrabbableValueCloneFromSource(object, pos, gameWorld, true);
                if (clone) object = clone;
            }
        }
        if (!object && getReplayGrabNearby()) {
            object = getNearestInteractiveInRadius({ gameWorld }, pos, REPLAY_GRAB_RADIUS);
        }
        if (object && object.cantBePoked) object = null;
    }
    return object;
}

/** Step replay cursors one simulation tick: create/update/destroy Box2D drag joints. */
function _syncEvalStepCursors() {
    const groundObj = Game.groundObject;
    if (!groundObj) return;
    const state    = mouseRecorderSystem.getState();
    const cursors  = state.replayCursors || [];
    const prevHeld = state.previousReplayMouseHeldStates || [];
    const heldArr  = state.replayMouseHeldStates || [];

    for (let i = 0; i < cursors.length; i++) {
        const cursor     = cursors[i];
        const rp         = state.replayPositions[i];
        if (!rp) continue;
        const pos        = vec2(rp.x, rp.y);
        const isHeld     = heldArr[i]  ?? false;
        const wasHeld    = prevHeld[i] ?? false;
        const wasReleased = wasHeld && !isHeld;
        const wasPressed  = !wasHeld && isHeld;

        if (wasReleased && cursor.joint) {
            const obj = cursor.draggedObject;
            if (obj && typeof obj.setLinearDamping === 'function' && obj._preDragLinearDamping != null) {
                obj.setLinearDamping(obj._preDragLinearDamping);
                obj._preDragLinearDamping = null;
            }
            try { cursor.joint.destroy(); } catch (_) {}
            cursor.joint = null;
            if (obj) { obj._dragJointCount = Math.max(0, (obj._dragJointCount | 0) - 1); obj.isDragged = obj._dragJointCount > 0; }
            cursor.draggedObject = null;
        }
        if (wasPressed && !cursor.joint) {
            const replayTool = state.replayPressTools?.[i] ?? getCursorTool();
            const object = resolveReplayCursorGrab(pos, replayTool, w?.gameWorld);
            if (object) {
                // Attach on the body, then pull toward the cursor. A joint built at the
                // click while the box was spawned beside the port baked that gap in as
                // a permanent spring offset (drops missed the destination).
                const grabAt = (object.replaySpawned || object._modulePopImmunity) && object.pos
                    ? vec2(object.pos.x, object.pos.y)
                    : pos;
                const joint = new LJS.Box2dTargetJoint(object, groundObj, grabAt);
                joint.setMaxForce(joint.getMaxForce() * (getMouseJointStrength() ?? 1));
                joint.setDampingRatio(getMouseJointDampingRatio());
                try { joint.setTarget(pos); } catch (_) {}
                if (typeof object.setLinearDamping === 'function' && typeof object.body?.GetLinearDamping === 'function') {
                    object._preDragLinearDamping = object.body.GetLinearDamping();
                    object.setLinearDamping(getDragLinearDamping());
                }
                object._dragJointCount = (object._dragJointCount | 0) + 1;
                object.isDragged = true;
                cursor.joint = joint;
                cursor.draggedObject = object;
            }
        }
        if (isHeld && cursor.joint) {
            try { cursor.joint.setTarget(pos); }
            catch (_) { cursor.joint = null; cursor.draggedObject = null; }
        }
    }
}

/**
 * If any replay cursor is currently dragging `object`, release its joint so the user can take ownership.
 * Call right after creating a user mouseJoint on `object`.
 */
export function stealGrabFromReplayCursors(object) {
    if (!object) return;
    const cursors = mouseRecorderSystem.getState().replayCursors || [];
    for (const cursor of cursors) {
        if (cursor.draggedObject === object && cursor.joint) {
            const obj = cursor.draggedObject;
            if (obj && typeof obj.setLinearDamping === 'function' && obj._preDragLinearDamping != null) {
                obj.setLinearDamping(obj._preDragLinearDamping);
                obj._preDragLinearDamping = null;
            }
            try { cursor.joint.destroy(); } catch (_) {}
            cursor.joint = null;
            if (obj) { obj._dragJointCount = Math.max(0, (obj._dragJointCount | 0) - 1); obj.isDragged = obj._dragJointCount > 0; }
            cursor.draggedObject = null;
        }
    }
}

function _evalBoundChip(moduleObj, inPorts, chipName, evalFn) {
    const inputSet = {};
    for (const p of inPorts) {
        inputSet[p] = moduleObj.inQueues[p];
        if (typeof moduleObj.clearIn === 'function') moduleObj.clearIn(p);
        else moduleObj.inQueues[p] = null;
    }
    let captured = {};
    try {
        captured = evalFn(chipName, inputSet) || {};
    } catch (e) {
        moduleObj._lastEval = { inputSet, error: String(e?.message || e), chip: chipName };
        return true;
    }
    for (const name of moduleObj.moduleDef.outPorts || []) {
        if (captured[name] !== undefined) moduleObj.pushOut(name, captured[name]);
    }
    moduleObj._lastEval = { inputSet, captured, chip: chipName };
    return true;
}

function _startModuleEval(moduleObj) {
    if (!w || !moduleObj.moduleDef?.levelId) return;
    const level = _findLevel(moduleObj.moduleDef.levelId);
    if (!level?.snapshot) return;

    // All in-ports must be populated before eval starts
    const inPorts = moduleObj.moduleDef.inPorts || [];
    if (inPorts.length === 0) return;
    if (!inPorts.every(p => moduleObj.inQueues[p] !== null && moduleObj.inQueues[p] !== undefined)) return;

    const innerRecs = level.snapshot?.recordings?.allRecordings || [];
    const chipName = level.interface?.chip || moduleObj.moduleDef?.name;
    if (chipName && getChipSpec(chipName)) {
        if (_evalBoundChip(moduleObj, inPorts, chipName, evalChip)) return;
    }
    if (chipName && getMimasFn(chipName)) {
        if (_evalBoundChip(moduleObj, inPorts, chipName, evalMimasFn)) return;
    }
    // Recording-based nested eval swaps the whole world — never while a Place is open.
    if (_moduleEditState) return;
    if (_activeLevelId) return;
    if (!innerRecs.length) return;

    // Pop all in-port values (clear slots before saving outer snapshot)
    const inputSet = {};
    for (const p of inPorts) {
        inputSet[p] = moduleObj.inQueues[p];
        if (typeof moduleObj.clearIn === 'function') moduleObj.clearIn(p);
        else moduleObj.inQueues[p] = null;
    }

    // Save outer world (inQueues already cleared so snapshot is consistent)
    // Also capture live musicTiming state — loadSnapshot always resets the clock to 0,
    // so we restore it manually after the outer snapshot comes back.
    const outerSnap       = saveSnapshot();
    const outerTimingState = musicTiming.getState();
    const outerBarDuration = musicTiming.getBarDuration();
    const snapPos    = { x: moduleObj.pos.x, y: moduleObj.pos.y };
    const moduleName = moduleObj.moduleDef.name;
    const prevOnOutput = w.onOutput;

    // Load inner world (transition flag bypasses the module-editor guard in loadSnapshot)
    _moduleEditorTransition = true;
    loadSnapshot(level.snapshot);
    _moduleEditorTransition = false;

    _normalizeRecordingStartTimes();
    const recs = mouseRecorderSystem.getState().allRecordings;

    // Inject actual input values into in-port objects
    for (const obj of objectRegistry.getAllRenderableObjects(w?.gameWorld) || []) {
        if (obj.type === 'in' && inputSet[obj.paramName] !== undefined) obj.inValue = inputSet[obj.paramName];
    }

    // Capture outputs via onOutput callback
    const captured = {};
    w.onOutput = (outObj, value) => { captured[outObj.paramName] = value; };

    // Synchronous headless sim: run physics until all outputs captured or hard timeout.
    // Looping machines (countdown, Pez, etc.) need several cycles; cap at 12 loops of the
    // longest recording so n-driven Places can finish, then break early on capture.
    const maxLoopDuration = recs.reduce((m, r) => {
        const ld = r.loopDuration || 0;
        const st = (typeof r.startTotalTime === 'number' ? r.startTotalTime : 0) + (r.phaseOffset || 0);
        return Math.max(m, st + ld, ld * 12);
    }, 0.5);
    const maxSteps    = Math.ceil((maxLoopDuration + 0.5) / MODULE_EVAL_DT);
    const outPortNames = moduleObj.moduleDef.outPorts.slice();
    let lastSimTime = 0;
    let stepsRan = 0;
    const evalFmCaptures = [];

    for (; stepsRan < maxSteps; stepsRan++) {
        _pendingReplaySpawns = [];
        flushEvalWorldCollisionQueues();
        updateListPopGhosts(w.gameWorld);
        updateModulePopGhosts(w.gameWorld);
        updateCopyGrabDeferredSolid(w.gameWorld, MODULE_EVAL_DT);

        musicTiming.update(MODULE_EVAL_DT);
        const totalTime = musicTiming.getTotalTime();
        const runRecordingReplay = prepareRecordingReplay(w.gameWorld, totalTime);

        const dueSpawns = runRecordingReplay
            ? mouseRecorderSystem.getDueSpawnEvents(lastSimTime, totalTime)
            : [];
        if (dueSpawns.length && w?.gameWorld) {
            isReplayingSpawnEvents = true;
            for (const e of dueSpawns) {
                const pos = vec2(e.x, e.y);
                let spawned = null;
                switch (e.kind) {
                    case 'value':    spawned = spawnValueBoxAtCursor(pos, e.payload, w.gameWorld); break;
                    case 'operator': spawned = spawnOperatorAt(pos, e.payload, w.gameWorld); break;
                    case 'eval':     spawned = spawnFromPaletteArgAt(pos, 'eval', w.gameWorld); break;
                    case 'prism':    spawned = spawnFromPaletteArgAt(pos, 'prism', w.gameWorld); break;
                    case 'gate':     spawned = spawnFromPaletteArgAt(pos, 'gate', w.gameWorld); break;
                    case 'copy':     spawned = spawnFromPaletteArgAt(pos, 'copy', w.gameWorld); break;
                    case 'magnet':   spawned = spawnFromPaletteArgAt(pos, 'magnet', w.gameWorld); break;
                    case 'module-out': {
                        spawned = replayModuleOutAtPos(pos, e.payload, w.gameWorld);
                        break;
                    }
                    case 'fm-note':
                        if (e.payload?.duration != null) evalFmCaptures.push({ kind: 'fm-note', t: totalTime, payload: e.payload });
                        break;
                    default: break;
                }
                if (spawned) rememberReplaySpawn(spawned);
            }
            isReplayingSpawnEvents = false;
        }
        if (runRecordingReplay) {
            lastSimTime = totalTime;
            mouseRecorderSystem.updateReplayPositions(totalTime);
        }
        _syncEvalStepCursors();

        if (LJS.box2d) {
            LJS.box2d.world.Step(MODULE_EVAL_DT, LJS.box2d.velocityIterations, LJS.box2d.positionIterations);
            for (const o of LJS.box2d.objects) {
                if (o.body && !o.destroyed) {
                    o.pos = LJS.box2d.vec2From(o.body.GetPosition());
                    o.angle = -o.body.GetAngle();
                }
            }
        }

        if (outPortNames.every(n => n in captured)) { stepsRan++; break; }
    }

    const missing = outPortNames.filter(n => !(n in captured));
    if (missing.length) {
        console.warn(`[module eval] "${moduleName}" timed out after ${stepsRan}/${maxSteps} steps — missing outputs: ${missing.join(', ')}`, { captured, inputSet });
    } else {
        console.log(`[module eval] "${moduleName}" done in ${stepsRan}/${maxSteps} steps →`, captured);
    }

    const worldDump = (objectRegistry.getAllRenderableObjects(w?.gameWorld) || []).map(o => ({
        type: o.type,
        label: o.label ?? null,
        paramName: o.paramName ?? null,
        value: o.value,
        items: Array.isArray(o.items) ? o.items.slice() : undefined,
        pos: o.pos ? { x: Math.round(o.pos.x * 10) / 10, y: Math.round(o.pos.y * 10) / 10 } : null,
        inQueues: o.inQueues || undefined,
        outQueues: o.outQueues || undefined,
    }));
    const recDump = (mouseRecorderSystem.getState().allRecordings || []).map(r => ({
        loopDuration: r.loopDuration,
        nEvents: (r.mouseEvents || []).length,
        nSpawns: (r.spawnEvents || []).length,
        schedule: r.schedule || null,
        muted: !!r.muted,
        startTotalTime: r.startTotalTime,
    }));

    // Record the last eval for in-editor debugging.
    moduleObj._lastEval = {
        inputSet:  { ...inputSet },
        captured:  { ...captured },
        missing,
        stepsRan,
        maxSteps,
        timedOut:  missing.length > 0,
        worldDump,
        recDump,
        levelSnapshot: level.snapshot,
        timestamp: Date.now(),
    };
    // Also update the "restored module" reference after the outer world comes back (done below).

    // Destroy any remaining drag joints before restoring the outer world
    for (const cursor of (mouseRecorderSystem.getState().replayCursors || [])) {
        if (cursor.joint) {
            try { cursor.joint.destroy(); } catch (_) {}
            cursor.joint = null;
            cursor.draggedObject = null;
        }
    }

    // Restore outer world, then immediately put the clock back where it was.
    // loadSnapshot always resets musicTiming to 0; we bypass that by re-applying the
    // live state we captured before the inner eval started.
    _moduleEditorTransition = true;
    loadSnapshot(outerSnap);
    _moduleEditorTransition = false;
    musicTiming.setBarDuration(outerBarDuration);
    musicTiming.setState(outerTimingState);
    if (w) w.onOutput = prevOnOutput;

    // Push captured outputs to the restored module object
    const allObjs = objectRegistry.getAllRenderableObjects(w?.gameWorld) || [];
    const restoredModule = allObjs.find(o =>
        o.type === 'module' &&
        o.moduleDef?.name === moduleName &&
        Math.abs(o.pos.x - snapPos.x) < 0.5 &&
        Math.abs(o.pos.y - snapPos.y) < 0.5
    );
    if (restoredModule) {
        for (const [name, value] of Object.entries(captured)) restoredModule.pushOut(name, value);
        restoredModule._lastEval = moduleObj._lastEval;
        _renderAndPlayEvalAudio(level, evalFmCaptures, maxLoopDuration);
    }
}

/** Scan for modules with all in-ports populated and run them.
 *  Given-place chips eval instantly and can all run in one tick. Recording-based
 *  modules swap the world, so only one of those starts per tick. */
function _startPendingModuleEvals(gameWorld) {
    if (!gameWorld) return;
    const ready = [...(objectRegistry.getAllRenderableObjects(gameWorld) || [])].filter((obj) => {
        if (obj.type !== 'module') return false;
        const inPorts = obj.moduleDef?.inPorts || [];
        return inPorts.length > 0 && inPorts.every(p => obj.inQueues[p] !== null && obj.inQueues[p] !== undefined);
    });
    const chips = [];
    const recs = [];
    for (const obj of ready) {
        const level = obj.moduleDef?.levelId ? _findLevel(obj.moduleDef.levelId) : null;
        if (getChipSpec(obj.moduleDef?.name) || level?.interface?.chip) chips.push(obj);
        else recs.push(obj);
    }
    for (const obj of chips) _startModuleEval(obj);
    if (_moduleEditState) return;
    if (recs[0]) _startModuleEval(recs[0]);
}

/** Run any ready embedded modules now (tests / given-place chips). */
export function evalPendingModulesNow() {
    _startPendingModuleEvals(w?.gameWorld);
}

/** Evaluate one embedded module immediately (given-place chip or recording). */
export function evalModuleNow(moduleObj) {
    if (!moduleObj) return null;
    _startModuleEval(moduleObj);
    return moduleObj._lastEval || null;
}

/** If a pedal is currently recording inside the module editor, commit it to playing state. */
function _commitRecordingPedalIfActive() {
    const recPedal = looperSystem.getRecordingPedal();
    if (recPedal) tapLooperPedal(recPedal.id);
}

/**
 * Save the current inner-world state into the module def without closing the editor.
 * Safe to call at any time while _moduleEditState is active.
 */
function _saveModuleInPlace() {
    if (!_moduleEditState) return;
    const { moduleObj } = _moduleEditState;
    _commitRecordingPedalIfActive();
    if (_moduleMetaPanelEl) _readPanelIntoModuleDef(moduleObj, _moduleMetaPanelEl);
    _applyDemoStep(moduleObj, 0);
    const def = moduleObj.moduleDef;
    const now = Date.now();
    let level = def.levelId ? _findLevel(def.levelId) : null;
    if (!level) {
        level = {
            id: _newLevelId(),
            name: def.name,
            snapshot: { version: 1, recordings: null, time: {}, objects: [], springs: [] },
            interface: def.demo ? { demo: def.demo } : null,
            createdAt: now, updatedAt: now, thumbnail: null, tag: null,
        };
        def.levelId = level.id;
    }
    const updated = _snapshotAndDeriveLevel(
        { ...level, name: def.name },
        { ...(level.interface || {}), demo: def.demo ?? level.interface?.demo },
    );
    if (!updated) return;
    const derivedInterface = updated.interface;
    // Ports are physically placed now, not panel-declared — refresh def/queues/size from
    // whatever was actually just derived, same bookkeeping _readPanelIntoModuleDef used to do.
    def.inPorts  = derivedInterface?.inPorts  ? derivedInterface.inPorts.slice()  : [];
    def.outPorts = derivedInterface?.outPorts ? derivedInterface.outPorts.slice() : [];
    def.demo     = derivedInterface?.demo ?? def.demo ?? {};
    moduleObj.inQueues  = Object.fromEntries(def.inPorts.map(p  => [p, moduleObj.inQueues[p]  ?? null]));
    moduleObj.outQueues = Object.fromEntries(def.outPorts.map(p => [p, moduleObj.outQueues[p] || []]));
    moduleObj.size = LJS.vec2(portedBodyWidth(3.5), Math.max(1.3, Math.max(def.inPorts.length, def.outPorts.length, 1) * 0.95 + 0.4));
    _upsertLevel({ ...updated, updatedAt: now });
    _buildLevelEvalAudio(_findLevel(updated.id));
    _refreshWorldView();
}

// ── Module appearance editor ──────────────────────────────────────────────────
// Edits the visual representation of an embedded module instance (port positions
// and local drawn strokes) without touching the inner-level logic.

let _appearanceEditState = null;
// {
//   moduleObj,
//   mode: 'ports' | 'draw',
//   draggingPort: null | { side: 'in'|'out', name, startPos },
//   currentStroke: null | { pts: [{lx,ly}] },
//   strokeHue: number,
//   strokeLineWidth: number,
//   hudEl: HTMLElement,
//   keyHandler: function,
// }

export function isAppearanceEditActive() { return _appearanceEditState !== null; }

export function openModuleAppearanceEditor(moduleObj) {
    if (!moduleObj || _moduleEditState || _appearanceEditState) return;
    _closeAppearanceEditor();

    const state = {
        moduleObj,
        mode: 'ports',
        draggingPort: null,
        currentStroke: null,
        strokeHue: 0,
        strokeLineWidth: 0.12,
        hudEl: null,
        keyHandler: null,
    };

    const hud = _buildAppearanceHud(state);
    document.body.appendChild(hud);
    state.hudEl = hud;

    state.keyHandler = e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); _closeAppearanceEditor(); }
    };
    document.addEventListener('keydown', state.keyHandler, true);

    moduleObj._appearanceEditMode = 'ports';
    _appearanceEditState = state;
}

function _closeAppearanceEditor() {
    if (!_appearanceEditState) return;
    const { moduleObj, hudEl, keyHandler } = _appearanceEditState;
    if (moduleObj) moduleObj._appearanceEditMode = null;
    hudEl?.remove();
    if (keyHandler) document.removeEventListener('keydown', keyHandler, true);
    _appearanceEditState = null;
}

function _buildAppearanceHud(state) {
    const el = document.createElement('div');
    Object.assign(el.style, {
        position: 'fixed', bottom: '60px', left: '50%', transform: 'translateX(-50%)',
        background: 'rgba(18,28,18,0.95)', color: '#aea',
        padding: '8px 14px', borderRadius: '8px',
        fontFamily: 'sans-serif', fontSize: '13px',
        border: '1px solid rgba(100,200,100,0.4)',
        zIndex: '19999', display: 'flex', alignItems: 'center', gap: '10px',
        boxShadow: '0 2px 12px rgba(0,0,0,0.6)',
    });

    const label = document.createElement('span');
    label.textContent = `Appearance: "${state.moduleObj.moduleDef.name}"`;
    label.style.marginRight = '4px';

    const mkBtn = (text, active, onclick) => {
        const b = document.createElement('button');
        b.textContent = text;
        Object.assign(b.style, {
            background: active ? 'rgba(80,160,80,0.6)' : 'rgba(40,60,40,0.5)',
            border: `1px solid rgba(120,200,120,${active ? '0.7' : '0.3'})`,
            color: active ? '#cfc' : '#9b9', borderRadius: '4px',
            padding: '3px 10px', cursor: 'pointer', fontSize: '12px',
        });
        b.onclick = onclick;
        return b;
    };

    const portsBtn = mkBtn('⊕ Ports', true, () => {
        state.mode = 'ports';
        state.moduleObj._appearanceEditMode = 'ports';
        state.currentStroke = null;
        portsBtn.style.background = 'rgba(80,160,80,0.6)';
        portsBtn.style.borderColor = 'rgba(120,200,120,0.7)';
        portsBtn.style.color = '#cfc';
        drawBtn.style.background = 'rgba(40,60,40,0.5)';
        drawBtn.style.borderColor = 'rgba(120,200,120,0.3)';
        drawBtn.style.color = '#9b9';
    });
    const drawBtn = mkBtn('✎ Draw', false, () => {
        state.mode = 'draw';
        state.moduleObj._appearanceEditMode = 'draw';
        state.draggingPort = null;
        drawBtn.style.background = 'rgba(80,160,80,0.6)';
        drawBtn.style.borderColor = 'rgba(120,200,120,0.7)';
        drawBtn.style.color = '#cfc';
        portsBtn.style.background = 'rgba(40,60,40,0.5)';
        portsBtn.style.borderColor = 'rgba(120,200,120,0.3)';
        portsBtn.style.color = '#9b9';
    });
    const clearBtn = mkBtn('🗑 Clear drawing', false, () => {
        state.moduleObj.localStrokes = [];
    });
    const doneBtn = mkBtn('✕ Done', false, () => _closeAppearanceEditor());
    doneBtn.style.background = 'rgba(80,40,40,0.5)';
    doneBtn.style.borderColor = 'rgba(200,100,100,0.3)';
    doneBtn.style.color = '#faa';

    el.appendChild(label);
    el.appendChild(portsBtn);
    el.appendChild(drawBtn);
    el.appendChild(clearBtn);
    el.appendChild(doneBtn);
    return el;
}

/**
 * Called from updateEvalWorld each frame while appearance edit is active.
 * Handles port dragging and stroke drawing in world coordinates.
 */
function _tickAppearanceEditor() {
    if (!_appearanceEditState || !w?.gameWorld) return;
    const state = _appearanceEditState;
    const { moduleObj, mode } = state;
    if (!moduleObj || moduleObj.destroyed) { _closeAppearanceEditor(); return; }

    const mp    = LJS.mousePos;
    const down  = LJS.mouseIsDown(0);
    const press = LJS.mouseWasPressed(0);
    const rel   = LJS.mouseWasReleased(0);

    if (mode === 'ports') {
        if (press) {
            // Check if click is on a port circle
            const layout = moduleObj._portLayout();
            const hitR2  = (layout.slotR * 3.5) ** 2;
            let found = null;
            for (const { name, pos } of layout.inSlots) {
                if ((mp.x - pos.x) ** 2 + (mp.y - pos.y) ** 2 < hitR2) { found = { side: 'in', name }; break; }
            }
            if (!found) {
                for (const { name, pos } of layout.outSlots) {
                    if ((mp.x - pos.x) ** 2 + (mp.y - pos.y) ** 2 < hitR2) { found = { side: 'out', name }; break; }
                }
            }
            if (found) state.draggingPort = found;
        }
        if (state.draggingPort && down) {
            const { side, name } = state.draggingPort;
            const key = `${side}:${name}`;
            moduleObj.portPositions[key] = { lx: mp.x - moduleObj.pos.x, ly: mp.y - moduleObj.pos.y };
        }
        if (rel) state.draggingPort = null;
    }

    if (mode === 'draw') {
        if (press) {
            state.currentStroke = { pts: [{ lx: mp.x - moduleObj.pos.x, ly: mp.y - moduleObj.pos.y }], hue: state.strokeHue, lineWidth: state.strokeLineWidth };
            moduleObj.localStrokes.push(state.currentStroke);
        }
        if (down && state.currentStroke) {
            const last = state.currentStroke.pts[state.currentStroke.pts.length - 1];
            const dlx = mp.x - moduleObj.pos.x - last.lx;
            const dly = mp.y - moduleObj.pos.y - last.ly;
            if (dlx * dlx + dly * dly > 0.002) {
                state.currentStroke.pts.push({ lx: mp.x - moduleObj.pos.x, ly: mp.y - moduleObj.pos.y });
            }
        }
        if (rel) state.currentStroke = null;
    }
}

export function getAppearanceEditModuleObj() {
    return _appearanceEditState?.moduleObj ?? null;
}

/**
 * Open the inner-level editor for a module object.
 * Saves the outer world state, loads the module's inner snapshot (or a blank world with pre-placed ports),
 * and shows the meta-config panel.
 */
export function openModuleEditor(moduleObj) {
    if (_moduleEditState || !w) return;
    const outerSnapshot = saveSnapshot();
    _moduleEditState = { moduleObj, outerSnapshot };
    const levelId = moduleObj.moduleDef?.levelId;
    const level = levelId ? _findLevel(levelId) : null;
    const innerSnap = level?.snapshot || { version: 1, recordings: null, time: {}, objects: [], springs: [] };
    _moduleEditorTransition = true;
    loadSnapshot(innerSnap);
    _moduleEditorTransition = false;
    // Shift startTotalTime so all recordings start from t=0. Without this, recordings
    // were committed with a non-zero global time and would be silent for that many seconds.
    _normalizeRecordingStartTimes();
    // Refresh moduleDef.inPorts/outPorts from whatever's actually in this snapshot — ports are
    // physically placed, not panel-declared, so this is what the meta panel's demo section (and
    // anything else reading def.inPorts) should see, not a possibly-stale cached list.
    const def = moduleObj.moduleDef;
    const freshInterface = _deriveInterface(innerSnap.objects, level?.interface || def);
    def.inPorts  = freshInterface?.inPorts  ? freshInterface.inPorts.slice()  : [];
    def.outPorts = freshInterface?.outPorts ? freshInterface.outPorts.slice() : [];
    def.demo     = freshInterface?.demo ?? def.demo ?? {};
    _showModuleMetaPanel(moduleObj);
    _syncModeFrame();
}

export function closeModuleEditor() {
    if (!_moduleEditState) return;
    const { moduleObj, outerSnapshot } = _moduleEditState;

    // Commit any in-progress recording before saving the inner world
    _commitRecordingPedalIfActive();
    // Read everything from the panel DOM into moduleDef (name, ports, demo)
    if (_moduleMetaPanelEl) _readPanelIntoModuleDef(moduleObj, _moduleMetaPanelEl);
    // Sync demo values into port objects so the inner snapshot captures them
    _applyDemoStep(moduleObj, 0);
    // Save inner world state back to the world level
    _saveModuleInPlace();

    // Restore outer world, then refresh cached ports on module instances
    _moduleEditorTransition = true;
    loadSnapshot(outerSnapshot);
    _moduleEditorTransition = false;
    _reconcileModulesFromWorld(w?.gameWorld);

    _moduleEditState = null;
    _hideModuleMetaPanel();
    _syncModeFrame();
}

// ── World view ────────────────────────────────────────────────────────────────
// Full-screen grid of all places (levels + module-levels). Each tile has Load and Embed actions.

export function toggleWorldView(mode = 'load') {
    if (_worldViewEl) { _closeWorldView(); return; }
    _openWorldView(mode);
}

function _closeWorldView() {
    _worldViewEl?.remove();
    _worldViewEl = null;
    if (_worldViewKeyHandler) {
        document.removeEventListener('keydown', _worldViewKeyHandler, true);
        _worldViewKeyHandler = null;
    }
    _syncModeFrame();
}

function _refreshWorldView() {
    _worldViewEl?._rebuild?.();
}

function _openWorldView(mode = 'load') {
    dismissEvalConsole();
    _closeWorldView();

    const overlay = document.createElement('div');
    overlay.id = 'worldView';
    Object.assign(overlay.style, {
        position: 'fixed', inset: '0',
        background: 'rgba(6,6,14,0.94)',
        backdropFilter: 'blur(3px)',
        zIndex: '20001',
        display: 'flex', flexDirection: 'column',
        fontFamily: 'system-ui, sans-serif',
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) _closeWorldView(); });

    // Header
    const header = document.createElement('div');
    Object.assign(header.style, {
        display: 'flex', alignItems: 'center', gap: '10px',
        padding: '16px 20px 8px', flexShrink: '0',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
    });
    const titleEl = document.createElement('span');
    titleEl.textContent = mode === 'embed' ? '⊕ Embed a Level' : '🗺 Navigate To';
    Object.assign(titleEl.style, { fontSize: '20px', fontWeight: '700', color: '#dde', flex: '1' });

    const freshBtn = document.createElement('button');
    if (mode === 'embed') {
        freshBtn.textContent = '✦ Start Fresh (Embed New)';
        freshBtn.title = 'Create a new empty level and place a module chip for it in the current scene';
        _wvBtn(freshBtn, 'rgba(40,80,160,0.8)');
        freshBtn.onclick = () => _createNewPlace();
    } else {
        freshBtn.textContent = '✦ Start Fresh';
        freshBtn.title = 'Create a new empty level and navigate into it as the current place';
        _wvBtn(freshBtn, 'rgba(20,90,60,0.8)');
        freshBtn.onclick = () => _startFresh();
    }

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    _wvBtn(closeBtn, 'rgba(60,60,60,0.6)');
    closeBtn.onclick = () => _closeWorldView();

    header.appendChild(titleEl);
    header.appendChild(freshBtn);
    header.appendChild(closeBtn);
    overlay.appendChild(header);

    // Scrollable grid
    const scroll = document.createElement('div');
    Object.assign(scroll.style, { flex: '1', overflowY: 'auto', padding: '16px 20px 20px' });

    const grid = document.createElement('div');
    Object.assign(grid.style, {
        display: 'flex', flexWrap: 'wrap', gap: '14px', alignContent: 'flex-start',
    });
    scroll.appendChild(grid);
    overlay.appendChild(scroll);

    const rebuild = () => {
        grid.innerHTML = '';
        if (!_world.levels.length) {
            const empty = document.createElement('div');
            empty.textContent = 'No places yet — click "Start Fresh" to begin a new empty level.';
            Object.assign(empty.style, { color: '#555', fontSize: '14px', padding: '8px 2px' });
            grid.appendChild(empty);
        } else {
            for (const level of _world.levels) grid.appendChild(_buildWorldTile(level, rebuild));
        }
    };
    overlay._rebuild = rebuild;
    rebuild();

    document.body.appendChild(overlay);
    _worldViewEl = overlay;
    _syncModeFrame();

    _worldViewKeyHandler = e => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); _closeWorldView(); }
    };
    document.addEventListener('keydown', _worldViewKeyHandler, true);
}

function _wvBtn(btn, bg) {
    Object.assign(btn.style, {
        background: bg, border: '1px solid rgba(255,255,255,0.15)',
        color: '#dde', borderRadius: '5px', padding: '5px 12px',
        cursor: 'pointer', fontSize: '12px', fontFamily: 'inherit',
    });
    btn.onmouseenter = () => btn.style.filter = 'brightness(1.25)';
    btn.onmouseleave = () => btn.style.filter = '';
}

function _buildWorldTile(level, onMutate) {
    const isActive = level.id === _activeLevelId;
    const isBeingEdited = _moduleEditState?.moduleObj?.moduleDef?.levelId === level.id;

    const tile = document.createElement('div');
    Object.assign(tile.style, {
        width: '176px', flexShrink: '0',
        background: isActive ? 'rgba(50,100,200,0.18)' : 'rgba(255,255,255,0.04)',
        border: `1px solid ${isActive ? 'rgba(80,140,255,0.5)' : 'rgba(255,255,255,0.1)'}`,
        borderRadius: '8px', overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
        transition: 'border-color 0.15s',
    });

    // Thumbnail
    const thumb = document.createElement('div');
    Object.assign(thumb.style, { width: '100%', height: '100px', background: '#0d0d18', overflow: 'hidden', position: 'relative' });
    if (level.thumbnail) {
        const img = document.createElement('img');
        img.src = level.thumbnail;
        Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' });
        thumb.appendChild(img);
    } else {
        Object.assign(thumb.style, { display: 'flex', alignItems: 'center', justifyContent: 'center' });
        const ph = document.createElement('span');
        ph.textContent = isBeingEdited ? '✎' : '·';
        Object.assign(ph.style, { fontSize: '28px', color: isBeingEdited ? '#7af' : '#222' });
        thumb.appendChild(ph);
    }
    if (isBeingEdited) {
        const badge = document.createElement('div');
        badge.textContent = 'editing';
        Object.assign(badge.style, {
            position: 'absolute', top: '4px', right: '4px',
            background: 'rgba(50,100,200,0.85)', color: '#9df', fontSize: '9px',
            borderRadius: '3px', padding: '1px 5px', letterSpacing: '0.04em',
        });
        thumb.appendChild(badge);
    }
    tile.appendChild(thumb);

    // Name + port badge
    const nameRow = document.createElement('div');
    Object.assign(nameRow.style, { padding: '6px 8px 2px', display: 'flex', alignItems: 'center', gap: '5px' });
    const nameEl = document.createElement('div');
    nameEl.textContent = level.name;
    nameEl.title = 'Double-click to rename';
    Object.assign(nameEl.style, {
        color: '#ccd', fontSize: '12px', fontWeight: '600', flex: '1',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'text',
    });
    nameEl.ondblclick = (e) => {
        e.stopPropagation();
        const input = document.createElement('input');
        input.type = 'text';
        input.value = level.name;
        Object.assign(input.style, {
            flex: '1', font: 'inherit', fontWeight: '600', color: '#ccd',
            background: 'rgba(0,0,0,0.6)', border: '1px solid rgba(120,160,255,0.5)',
            borderRadius: '3px', padding: '0 2px', minWidth: '0',
        });
        const commit = () => {
            const newName = input.value.trim();
            if (newName && newName !== level.name) {
                level.name = newName;
                _upsertLevel({ ...level, updatedAt: Date.now() });
            }
            onMutate?.();
        };
        input.onblur = commit;
        input.onkeydown = (ke) => {
            if (ke.key === 'Enter') input.blur();
            else if (ke.key === 'Escape') { input.onblur = null; onMutate?.(); }
        };
        nameRow.replaceChild(input, nameEl);
        input.focus();
        input.select();
    };
    nameRow.appendChild(nameEl);
    if (level.interface) {
        const portBadge = document.createElement('div');
        const ins  = level.interface.inPorts.length;
        const outs = level.interface.outPorts.length;
        portBadge.textContent = `${ins}→${outs}`;
        portBadge.title = `in: ${level.interface.inPorts.join(', ') || '—'}  out: ${level.interface.outPorts.join(', ') || '—'}`;
        Object.assign(portBadge.style, {
            fontSize: '10px', color: '#8be', background: 'rgba(40,80,160,0.4)',
            borderRadius: '3px', padding: '1px 4px', flexShrink: '0',
        });
        nameRow.appendChild(portBadge);
    }
    tile.appendChild(nameRow);

    // Action buttons
    const btnRow = document.createElement('div');
    Object.assign(btnRow.style, { display: 'flex', gap: '4px', padding: '4px 8px 8px' });

    const mkBtn = (label, bg, hoverBg, color) => {
        const b = document.createElement('button');
        b.textContent = label;
        Object.assign(b.style, {
            flex: '1', background: bg, border: '1px solid rgba(255,255,255,0.1)',
            color, borderRadius: '4px', padding: '4px 2px',
            cursor: 'pointer', fontSize: '11px', fontFamily: 'inherit',
        });
        b.onmouseenter = () => b.style.background = hoverBg;
        b.onmouseleave = () => b.style.background = bg;
        return b;
    };

    const loadBtn = mkBtn('Load', 'rgba(255,255,255,0.06)', 'rgba(255,255,255,0.14)', '#ccd');
    loadBtn.title = 'Replace the active level with this one';
    loadBtn.onclick = () => {
        if (_moduleEditState) { reportEvalError('Close the module editor first.'); return; }
        loadSnapshot(level.snapshot);
        setCurrentLevelTag(level.tag || '');
        _activeLevelId = level.id;
        _closeWorldView();
        _syncModeFrame();
    };

    const embedBtn = mkBtn('Embed', 'rgba(40,80,160,0.35)', 'rgba(40,80,160,0.6)', '#9cf');
    embedBtn.title = 'Place this as an embedded object in the current level';
    embedBtn.onclick = () => {
        if (!w?.gameWorld) { reportEvalError('No active level to embed into.'); return; }
        _spawnLevelAsModule(level);
        _closeWorldView();
    };

    const delBtn = mkBtn('✕', 'rgba(100,30,30,0.3)', 'rgba(140,40,40,0.6)', '#f99');
    delBtn.style.flex = '0';
    delBtn.style.padding = '4px 7px';
    delBtn.title = 'Delete this place';
    delBtn.onclick = () => { _deleteLevelById(level.id); onMutate?.(); };

    // Overwrite this level with the current scene. Works the same whether or not it currently
    // has ports — its interface is just derived from whatever in/out objects the scene contains.
    const saveBtn = mkBtn('Save', 'rgba(30,100,60,0.3)', 'rgba(30,130,75,0.55)', '#9e9');
    saveBtn.title = 'Overwrite this level with the current scene';
    saveBtn.onclick = () => {
        if (_moduleEditState) { reportEvalError('Close the module editor first.'); return; }
        const updated = _snapshotAndDeriveLevel(level);
        if (!updated) return;
        const now = Date.now();
        _activeLevelId = level.id;
        _commitLevelSnapshot({ ...updated, updatedAt: now }, {
            thumbnailFallback: level.thumbnail,
            onCommitted: () => onMutate?.(),
        });
    };
    btnRow.appendChild(saveBtn);
    btnRow.appendChild(loadBtn);
    btnRow.appendChild(embedBtn);
    btnRow.appendChild(delBtn);
    tile.appendChild(btnRow);

    return tile;
}

/** Create a new place and embed a module chip for it in the current scene. */
function _createNewPlace() {
    const now = Date.now();
    const n = _world.levels.length + 1;
    const newLevel = {
        id: _newLevelId(),
        name: `Place ${n}`,
        snapshot: { version: 1, recordings: null, time: {}, objects: [], springs: [] },
        // No fake declared ports — this level has no physical in/out objects yet, so it has no
        // interface until the user places some (matches _deriveInterface's meaning of `null`).
        interface: null,
        createdAt: now, updatedAt: now, thumbnail: null, tag: null,
    };
    _upsertLevel(newLevel);
    if (w?.gameWorld) _spawnLevelAsModule(newLevel);
    _closeWorldView();
}

/** Save the current scene, create a new empty level, and navigate into it. */
function _startFresh() {
    const now = Date.now();
    const n = _world.levels.length + 1;
    const newLevel = {
        id: _newLevelId(),
        name: `Place ${n}`,
        snapshot: { version: 1, recordings: null, time: {}, objects: [], springs: [] },
        interface: null,
        createdAt: now, updatedAt: now, thumbnail: null, tag: null,
    };
    _upsertLevel(newLevel);
    _activeLevelId = newLevel.id;
    loadSnapshot(newLevel.snapshot);
    _closeWorldView();
    _syncModeFrame();
}

/** Spawn a world level as an embedded module object at the camera center. */
function _spawnLevelAsModule(level) {
    if (!w?.gameWorld) return null;
    // Interface is derived, not declared — if it's never been computed for this level (e.g. it
    // predates this change, or already has stray in/out objects nobody's saved through yet),
    // derive it now from what's actually in the snapshot rather than assuming zero ports.
    if (!level.interface) {
        const derived = _deriveInterface(level.snapshot?.objects, null);
        if (derived) {
            level.interface = derived;
            level.updatedAt = Date.now();
            _saveWorld();
        }
    }
    const iface = level.interface;
    const def = {
        name: level.name,
        levelId: level.id,
        inPorts: iface ? iface.inPorts.slice() : [],
        outPorts: iface ? iface.outPorts.slice() : [],
        demo: iface ? { ...iface.demo } : {},
    };
    const pos = vec2(LJS.cameraPos.x, LJS.cameraPos.y);
    return _registerSpawnedObject(new LogicalModuleObject(pos, null, def), w.gameWorld, 'module', level.name);
}

// ── World button (bottom-right persistent button) ─────────────────────────────
let _worldButtonEl = null;
function _createWorldButton() {
    if (_worldButtonEl) return;
    const btn = document.createElement('button');
    btn.textContent = '⊞ World';
    btn.title = 'Open world view — all places';
    Object.assign(btn.style, {
        position: 'fixed', bottom: '12px', right: '12px',
        background: 'rgba(30,50,90,0.85)', color: '#cce',
        border: '1px solid rgba(100,150,240,0.5)', borderRadius: '7px',
        padding: '6px 12px', cursor: 'pointer', fontSize: '13px',
        fontFamily: 'sans-serif', zIndex: '19998',
        boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
    });
    btn.addEventListener('click', () => toggleWorldView());
    document.body.appendChild(btn);
    _worldButtonEl = btn;
}

/**
 * Ensure the inner world's in/out objects exactly match moduleDef.
 * If the existing port names and counts already match, leave them in place (the user may have
 * repositioned them). Otherwise wipe and re-place at default positions.
 */
function _syncModulePortObjects(moduleDef) {
    if (!w?.gameWorld) return;
    const objs = objectRegistry.getAllRenderableObjects(w.gameWorld) || [];
    const existingIn  = objs.filter(o => o.type === 'in');
    const existingOut = objs.filter(o => o.type === 'out');
    const namesMatch = (existing, wanted) =>
        existing.length === wanted.length &&
        wanted.every((name, i) => existing[i]?.paramName === name);
    if (namesMatch(existingIn, moduleDef.inPorts) && namesMatch(existingOut, moduleDef.outPorts)) return;
    _clearModulePortObjects();
    _prePlaceModulePorts(moduleDef);
}

/** Pre-place named in/out port objects at fixed positions in the current inner world. */
function _prePlaceModulePorts(moduleDef) {
    if (!w?.gameWorld) return;
    const { inPorts, outPorts } = moduleDef;
    const spacing = 2.5;
    inPorts.forEach((name, i) => {
        const y = -(inPorts.length - 1) / 2 * spacing + i * spacing;
        const obj = new LogicalInObject(vec2(-8, y), vec2(1.4, 1.4), name);
        objectRegistry.addObjectToAppropriateCollection(obj, w.gameWorld);
    });
    outPorts.forEach((name, i) => {
        const y = -(outPorts.length - 1) / 2 * spacing + i * spacing;
        const obj = new LogicalOutObject(vec2(8, y), vec2(1.4, 1.4), name);
        objectRegistry.addObjectToAppropriateCollection(obj, w.gameWorld);
    });
}

/** Remove all in/out port objects from the inner world (called before re-placing on config change). */
function _clearModulePortObjects() {
    if (!w?.gameWorld) return;
    const objs = objectRegistry.getAllRenderableObjects(w.gameWorld) || [];
    for (const obj of objs) {
        if (obj.type === 'in' || obj.type === 'out') {
            collisionSystem.removeObject(w, obj, null);
        }
    }
    collisionSystem.flushPendingRemovals();
}

/**
 * Read port config from the meta-panel DOM and update the module definition + inner world.
 * Expects the panel root element so it can query inputs by data attribute.
 */
/** Ports are no longer panel-declared — this now only reads the name + demo values into moduleDef. */
function _readPanelIntoModuleDef(moduleObj, panelEl) {
    const def    = moduleObj.moduleDef;
    const nameEl = panelEl.querySelector('[data-module-name]');
    if (nameEl) def.name = nameEl.value.trim() || '?';
    // Demo inputs — read directly from DOM so close-time values are always captured
    if (!def.demo) def.demo = {};
    panelEl.querySelectorAll('[data-demo-port]').forEach(inp => {
        def.demo[inp.dataset.demoPort] = inp.value;
    });
}

/** Load the Nth demo input set into the inner world's in-port objects' inValue. */
/** Parse one demo field's raw text into a typed value (number/bool/string), same rules everywhere. */
function _parseDemoVal(raw) {
    const s = (raw ?? '').trim();
    if (s === '') return undefined;
    if (s === 'true') return true;
    if (s === 'false') return false;
    return isNaN(Number(s)) ? s : Number(s);
}

/** Demo fields are comma-separated strings; chip Places may still have numbers until rewritten. */
function _demoRawString(v) {
    if (v == null) return '';
    return typeof v === 'string' ? v : String(v);
}

/** Nth comma-separated demo value for a port (falls back to the first if step is out of range). */
function _demoStepRawValue(demo, portName, step) {
    const vals = _demoRawString(demo?.[portName]).split(',').map(s => s.trim()).filter(Boolean);
    return vals[step] ?? vals[0] ?? '';
}

function _demoStepCount(demo, portName) {
    return _demoRawString(demo?.[portName]).split(',').filter(s => s.trim()).length;
}

function _applyDemoStep(moduleObj, step) {
    if (!w?.gameWorld) return;
    const def  = moduleObj.moduleDef;
    const demo = def.demo || {};
    const objs = objectRegistry.getAllRenderableObjects(w.gameWorld) || [];
    for (const portName of def.inPorts) {
        const val = _parseDemoVal(_demoStepRawValue(demo, portName, step));
        const portObj = objs.find(o => o.type === 'in' && o.paramName === portName);
        if (portObj) portObj.inValue = val;
    }
}

function _hideModuleMetaPanel() {
    _moduleMetaPanelDragCleanup?.();
    _moduleMetaPanelDragCleanup = null;
    _moduleMetaPanelEl?.remove();
    _moduleMetaPanelEl = null;
}

/** Drag a fixed overlay by grabbing its chrome (not inputs/buttons). */
function _makeOverlayDraggable(el, onMove) {
    let dragging = false;
    let dx = 0, dy = 0;
    const onDown = (e) => {
        if (e.button != null && e.button !== 0) return;
        if (e.target.closest('input, button, textarea, select, a')) return;
        dragging = true;
        const rect = el.getBoundingClientRect();
        dx = e.clientX - rect.left;
        dy = e.clientY - rect.top;
        el.style.cursor = 'grabbing';
        try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        e.preventDefault();
    };
    const onMovePtr = (e) => {
        if (!dragging) return;
        const left = Math.max(0, Math.min(window.innerWidth - el.offsetWidth, e.clientX - dx));
        const top  = Math.max(0, Math.min(window.innerHeight - el.offsetHeight, e.clientY - dy));
        el.style.left = left + 'px';
        el.style.top = top + 'px';
        onMove?.({ left, top });
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        el.style.cursor = 'grab';
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMovePtr);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    return () => {
        el.removeEventListener('pointerdown', onDown);
        el.removeEventListener('pointermove', onMovePtr);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onUp);
    };
}

// ── Live debug replay ─────────────────────────────────────────────────────────

/**
 * Close the module editor without saving, reload the inner snapshot with the last eval's
 * inputs injected at t=0, and let the game loop run it visibly.
 * Auto-returns to the outer world once all out-ports fire or the timeout elapses.
 */
function _getDemoStepInputSet(moduleObj, step) {
    const def = moduleObj.moduleDef;
    const demo = def.demo || {};
    const inputSet = {};
    for (const portName of def.inPorts) {
        inputSet[portName] = _parseDemoVal(_demoStepRawValue(demo, portName, step));
    }
    return inputSet;
}

function _startModuleDebugReplay(moduleObj, inputSet) {
    if (!_moduleEditState) return;
    if (!inputSet) {
        const lastEval = moduleObj._lastEval;
        if (!lastEval) return;
        inputSet = lastEval.inputSet;
    }
    const { outerSnapshot } = _moduleEditState;

    const level = _findLevel(moduleObj.moduleDef.levelId);
    if (!level?.snapshot) {
        _moduleEditState = null;
        _hideModuleMetaPanel();
        _syncModeFrame();
        _moduleEditorTransition = true;
        loadSnapshot(outerSnapshot);
        _moduleEditorTransition = false;
        return;
    }

    _moduleEditState = null;
    _hideModuleMetaPanel();
    _syncModeFrame();

    const outerTimingState = musicTiming.getState();
    const outerBarDuration = musicTiming.getBarDuration();

    // Same setup as _startModuleEval: load inner snapshot, normalise times, sync ports
    _moduleEditorTransition = true;
    loadSnapshot(level.snapshot);
    _moduleEditorTransition = false;
    _normalizeRecordingStartTimes();
    _syncModulePortObjects(moduleObj.moduleDef);

    // Inject inputs at t=0 before any physics steps run
    for (const obj of objectRegistry.getAllRenderableObjects(w?.gameWorld) || []) {
        if (obj.type === 'in' && inputSet[obj.paramName] !== undefined)
            obj.inValue = inputSet[obj.paramName];
    }

    // Timeout budget matches headless eval — looping Places may need many cycles.
    const innerRecs = level.snapshot?.recordings?.allRecordings || [];
    const maxLoopDuration = innerRecs.reduce((m, r) => {
        const ld = r.loopDuration || 0;
        const st = (typeof r.startTotalTime === 'number' ? r.startTotalTime : 0) + (r.phaseOffset || 0);
        return Math.max(m, st + ld, ld * 12);
    }, 0.5);
    const timeoutMs = (maxLoopDuration + 1.5) * 1000;

    // Track outputs that fire during this replay (not stale values from the loaded snapshot)
    const capturedDuringReplay = {};
    const prevOnOutput = w ? w.onOutput : null;
    if (w) w.onOutput = (outObj, value) => { capturedDuringReplay[outObj.paramName] = value; };

    const hudEl = _buildReplayHud(moduleObj.moduleDef.name, { inputSet }, () => _finishLiveReplay());
    document.body.appendChild(hudEl);

    _liveReplayState = {
        outerSnapshot,
        outerTimingState,
        outerBarDuration,
        outPortNames: moduleObj.moduleDef.outPorts.slice(),
        capturedDuringReplay,
        prevOnOutput,
        timeoutAt: Date.now() + timeoutMs,
        hudEl,
    };
}

function _finishLiveReplay() {
    if (!_liveReplayState) return;
    const { outerSnapshot, outerTimingState, outerBarDuration, prevOnOutput, hudEl } = _liveReplayState;
    _liveReplayState = null;
    hudEl?.remove();
    if (w) w.onOutput = prevOnOutput;
    _moduleEditorTransition = true;
    loadSnapshot(outerSnapshot);
    _moduleEditorTransition = false;
    musicTiming.setBarDuration(outerBarDuration);
    musicTiming.setState(outerTimingState);
}

function _buildReplayHud(moduleName, lastEval, onStop) {
    const el = document.createElement('div');
    Object.assign(el.style, {
        position: 'fixed', bottom: '60px', left: '50%', transform: 'translateX(-50%)',
        background: 'rgba(15,25,45,0.95)', color: '#9cf',
        padding: '8px 16px', borderRadius: '8px',
        fontFamily: 'sans-serif', fontSize: '13px',
        border: '1px solid rgba(80,140,240,0.5)',
        zIndex: '19999', display: 'flex', alignItems: 'center', gap: '12px',
        boxShadow: '0 2px 12px rgba(0,0,0,0.6)',
    });
    const dot = document.createElement('span');
    dot.textContent = '●';
    dot.style.color = '#f55';
    const inputSummary = Object.entries(lastEval.inputSet).map(([k, v]) => `${k}=${v}`).join(', ');
    const label = document.createElement('span');
    label.textContent = `Replaying "${moduleName}"  inputs: ${inputSummary}`;
    const stopBtn = document.createElement('button');
    stopBtn.textContent = 'Stop';
    Object.assign(stopBtn.style, {
        background: 'rgba(80,40,40,0.6)', border: '1px solid rgba(200,100,100,0.4)',
        color: '#fcc', borderRadius: '4px', padding: '3px 10px',
        cursor: 'pointer', fontSize: '12px',
    });
    stopBtn.onclick = () => onStop();
    el.appendChild(dot);
    el.appendChild(label);
    el.appendChild(stopBtn);
    return el;
}

function _showModuleMetaPanel(moduleObj) {
    _hideModuleMetaPanel();
    const def = moduleObj.moduleDef;
    if (!def.demo) def.demo = {};

    const el = document.createElement('div');
    el.id = 'moduleMetaPanel';
    Object.assign(el.style, {
        position: 'fixed',
        top: _moduleMetaPanelPos.top + 'px',
        left: _moduleMetaPanelPos.left + 'px',
        background: 'rgba(18,18,28,0.96)', color: '#eee',
        padding: '6px 8px', borderRadius: '8px', width: 'auto',
        fontFamily: 'sans-serif', fontSize: '13px',
        zIndex: '20000', border: '2px solid rgba(255,180,50,0.9)',
        boxShadow: '0 4px 20px rgba(0,0,0,0.6)', userSelect: 'none',
        cursor: 'grab', display: 'flex', alignItems: 'center', gap: '6px',
    });

    const h = (tag, attrs, ...children) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
            else if (k === 'style') Object.assign(node.style, v);
            else node.setAttribute(k, v);
        }
        for (const c of children) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        return node;
    };

    const inputStyle = { background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.25)', color: '#eee', borderRadius: '4px', padding: '2px 5px', fontSize: '12px', cursor: 'text' };
    const btnStyle   = { background: 'rgba(180,60,60,0.6)', border: '1px solid rgba(120,160,240,0.5)', color: '#eee', borderRadius: '5px', padding: '4px 10px', cursor: 'pointer', fontSize: '12px' };

    el.appendChild(h('span', { style: { color: '#ffcc66', cursor: 'grab' } }, 'Module editor'));
    el.appendChild(h('input', { type: 'text', 'data-module-name': '', value: def.name, style: { ...inputStyle, width: '140px', fontWeight: 'bold', fontSize: '14px' } }));
    el.appendChild(h('button', { style: btnStyle, onclick: () => closeModuleEditor() }, 'Save & Close'));

    document.body.appendChild(el);
    _moduleMetaPanelEl = el;
    _moduleMetaPanelDragCleanup = _makeOverlayDraggable(el, pos => { _moduleMetaPanelPos = pos; });
    _applyDemoStep(moduleObj, 0);
}

// ── Symbol capture / spawn API ────────────────────────────────────────────────

export function isCaptureModeActive() { return _captureMode; }

/**
 * Begin capturing: all subsequently created objects/springs will be added to the capture group.
 * Call cancelCaptureMode() or finishCaptureMode(name) to end.
 */
export function startCaptureMode() {
    _captureMode = true;
    _captureGroupObjects = [];
    _captureGroupSprings = [];
}

/** Discard the current capture session without saving. */
export function cancelCaptureMode() {
    _captureMode = false;
    _captureGroupObjects = [];
    _captureGroupSprings = [];
}

/**
 * Finish capture: serialize captured objects, build a SymbolDef, add to registry, and end capture mode.
 * @param {string} [name] - display name; defaults to "symbol N"
 * @returns {Object|null} the new SymbolDef, or null if nothing was captured
 */
/**
 * Returns the fixed capture zone rect in screen pixels.
 * 2/3 of screen width × 2/3 of available height below toolbar, centered.
 */
function _getCaptureZoneScreenRect() {
    const tbRect = getPassButtonRect();
    const tbBottom = tbRect.top + tbRect.height + 4;
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    const availH = ch - tbBottom;
    const zoneW = cw * 2 / 3;
    const zoneH = availH * 2 / 3;
    const left = (cw - zoneW) / 2;
    const top = tbBottom + (availH - zoneH) / 2;
    return { left, top, width: zoneW, height: zoneH };
}

export function finishCaptureMode(name) {
    if (!_captureMode || !_captureGroupObjects.length) {
        cancelCaptureMode();
        return null;
    }
    const serialized = _captureGroupObjects.map(obj => serializeObject(obj));
    const defaultName = `symbol ${symbolSystem.getSymbols().length + 1}`;
    // Use the fixed capture zone as the canonical origin/dimensions/slices
    const sr = _getCaptureZoneScreenRect();
    const worldTL = LJS.screenToWorld(vec2(sr.left, sr.top));
    const worldBR = LJS.screenToWorld(vec2(sr.left + sr.width, sr.top + sr.height));
    const zoneW = worldBR.x - worldTL.x;
    const zoneH = worldTL.y - worldBR.y; // world Y is up
    const captureOpts = {
        origin: { x: worldTL.x, y: worldBR.y }, // bottom-left in world space
        captureWidth: zoneW,
        captureHeight: zoneH,
        sliceX: [zoneW / 3, zoneW * 2 / 3],
        sliceY: [zoneH / 3, zoneH * 2 / 3],
    };
    const def = captureSymbol(name || defaultName, serialized, _captureGroupSprings, _captureGroupObjects, captureOpts);
    cancelCaptureMode();
    if (def) {
        symbolSystem.addSymbol(def);
        _activeSymbolId = def.id;
        saveSymbolLibrary();
    }
    return def;
}

/** Get the ID of the currently selected symbol (used by symbol-spawn tool). */
export function getActiveSymbolId() { return _activeSymbolId; }

/** Set the active symbol by ID. */
export function setActiveSymbolId(id) { _activeSymbolId = id; }

/** World position where the current symbol-spawn drag started. */
export function getSymbolSpawnDragStart() { return _symbolSpawnDragStart; }
export function setSymbolSpawnDragStart(pos) { _symbolSpawnDragStart = pos; }

export function getSymbolsPanelOpen() { return _symbolsPanelOpen; }

// ── Handwrite tool: recognition helpers ──────────────────────────────────────


// _hwBuildRecognizer imported from ./gestureStore.js as buildRecognizer

// _hwSegmentStrokes imported from ./segmentation.js as segmentStrokes

/** Recognize one character cluster; null if no match. */
function _hwRecognizeCluster(cluster, qRec, trajRec, allow) {
    const pts = [];
    let sid = 1;
    for (const s of cluster) {
        for (const p of s.pts) pts.push(new QDPoint(p.x, p.y, sid));
        sid++;
    }
    if (pts.length < 2) return null;
    const rawPts = pts.map(p => ({ x: p.X, y: p.Y, id: p.ID }));
    const qTop = qRec.RecognizeTopK(pts);
    const trajTop = trajRec.RecognizeTopK(rawPts);
    const name = fuseAllowed(qTop, trajTop, trajRec.distinctCountMatching(allow), allow);
    return _hwPreferDittoName(name, qTop, trajTop, allow);
}

/** If `"` / 〃 is in the top matches, don't lose it to `line` / `I`. */
function _hwPreferDittoName(fused, qTop, trajTop, allow) {
    const ok = (n) => n && n !== 'No match.' && (!allow || allow(n));
    if (ok(fused) && (isQuoteGlyph(fused) || fused === 'copy')) return fused;
    const hit = [...(qTop || []), ...(trajTop || [])]
        .map(m => m?.Name)
        .find(n => ok(n) && (isQuoteGlyph(n) || n === '"' || n === 'copy'));
    if (!hit) return (ok(fused) ? fused : null);
    if (fused && fused.length >= 3 && /[A-Za-z]{3,}/.test(fused)) return fused;
    return hit;
}

/**
 * $Q + trajectory on each character cluster, then px-gap word grouping.
 * Digits are only in the candidate set after a leading # in that word.
 * @returns {Array<{ text: string, strokes: object[], screenCx: number, screenCy: number }>}
 */
function _hwRecognizeWords(strokes) {
    if (strokes.length === 0) return [];
    const qRec = _hwBuildRecognizer();
    const trajRec = new TrajectoryRecognizer();
    const clusters = _hwSegmentStrokes(strokes);
    const words = _hwSegmentWords(clusters);
    return words.map(wordClusters => {
        const names = recognizeWordGlyphs(wordClusters, (c, allow) =>
            _hwRecognizeCluster(c, qRec, trajRec, allow));
        const text = names.filter(Boolean).map(glyphChar).join('');
        const strokesInWord = wordClusters.flat();
        const box = _hwClusterBBox(wordClusters.flatMap(c => c));
        return {
            text,
            strokes: strokesInWord,
            screenCx: (box.minX + box.maxX) / 2,
            screenCy: (box.minY + box.maxY) / 2,
        };
    });
}

// ── Handwrite tool exports ────────────────────────────────────────────────────

export function hwBeginStroke(sx, sy) {
    _hwCurrentPts = [{ x: sx, y: sy, t: performance.now() }];
}

export function hwExtendStroke(sx, sy) {
    if (!_hwCurrentPts) return;
    const p = _hwCurrentPts[_hwCurrentPts.length - 1];
    const dx = sx - p.x, dy = sy - p.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < 4) return;
    const dist = Math.sqrt(distSq);
    const step = 3;
    if (dist > step * 2) {
        const n = Math.min(32, Math.floor(dist / step));
        const now = performance.now();
        for (let i = 1; i < n; i++) {
            const u = i / n;
            _hwCurrentPts.push({ x: p.x + dx * u, y: p.y + dy * u, t: now });
        }
    }
    _hwCurrentPts.push({ x: sx, y: sy, t: performance.now() });
}

export function hwEndStroke(sx, sy) {
    if (!_hwCurrentPts || _hwCurrentPts.length === 0) return;
    _hwStrokes.push({ pts: _hwCurrentPts });
    _hwCurrentPts = null;
    _hwLastEndMs = performance.now();
}

export function hwHasStrokes() { return _hwStrokes.length > 0; }
export function hwGetLastEndMs() { return _hwLastEndMs; }
export function hwIsDrawingStroke() { return _hwCurrentPts !== null; }

export function hwRecognizeAndSpawn(worldPos, gameWorld) {
    if (_hwStrokes.length === 0) return;
    const strokes = _hwStrokes.splice(0);
    const words = _hwRecognizeWords(strokes);
    if (!words.length) return;
    const joined = _hwJoinQuotedPhrase(words);
    for (const word of joined) {
        const pos = (Number.isFinite(word.screenCx) && Number.isFinite(word.screenCy))
            ? LJS.screenToWorld(LJS.vec2(word.screenCx, word.screenCy))
            : worldPos;
        _hwSpawnRecognizedWord(word, pos, gameWorld);
    }
}

function _hwJoinQuotedPhrase(words) {
    const phrase = joinQuotedPhrase(words.map(w => w.text));
    if (!phrase) return words;
    const strokes = words.flatMap(w => w.strokes);
    return [{
        text: phrase,
        strokes,
        screenCx: words.reduce((s, w) => s + w.screenCx, 0) / words.length,
        screenCy: words.reduce((s, w) => s + w.screenCy, 0) / words.length,
    }];
}

function _hwReservedVocab() {
    return [
        ...PALETTE_OBJECT_NAMES,
        ...Object.keys(OPERATOR_REGISTRY),
        'true', 'false', 'null', 'triangle', '"', '〃', 'ditto',
    ];
}

function _hwSpawnRecognizedWord(word, pos, gameWorld) {
    const raw = (word.text || '').trim();
    if (_hwLooksLikeTriangle(word.strokes) && !isDittoInk(raw) && !isQuoteGlyph(raw)) {
        const lowerRaw = raw.toLowerCase();
        // Built-in $Q shapes (six-point star, T, …) must not beat a closed triangle.
        if (!raw || raw.length <= 1 || lowerRaw === 'triangle' || /star|arrowhead|pitchfork|asterisk/i.test(raw)) {
            spawnFromPaletteArgAt(pos, 'prism', gameWorld);
            return;
        }
    }
    if (!raw) return;
    let buffer = stripNumberSigil(raw);
    if (!buffer) return;
    const quoted = unwrapQuoted(buffer);
    if (isDittoInk(buffer) || (quoted.quoted && !quoted.text.trim())) {
        spawnFromPaletteArgAt(pos, 'copy', gameWorld);
        return;
    }
    if (quoted.quoted) {
        spawnValueBoxAtCursor(pos, quoted.text, gameWorld);
        return;
    }
    if (buffer.startsWith("'")) buffer = '`' + buffer.slice(1);
    const tick = buffer.startsWith('`');
    let inner = tick ? buffer.slice(1) : buffer;
    const fixed = autocorrectReserved(inner, _hwReservedVocab());
    if (fixed != null) inner = fixed;
    buffer = tick ? '`' + inner : inner;
    const lower = buffer.replace(/^`/, '').toLowerCase();
    if (lower === 'triangle') {
        spawnFromPaletteArgAt(pos, 'prism', gameWorld);
        return;
    }
    if (OPERATOR_REGISTRY[inner] || OPERATOR_REGISTRY[lower]) {
        spawnOperatorAt(pos, OPERATOR_REGISTRY[inner] ? inner : lower, gameWorld);
        return;
    }
    if (!buffer.startsWith('`') && isPaletteObjectName(inner)) {
        spawnFromPaletteArgAt(pos, canonicalPaletteName(inner), gameWorld);
        return;
    }
    const parsed = parseTypingBufferForSpawn(buffer);
    spawnParsedAt(parsed, pos, gameWorld);
}

// ── FM note tool exports ──────────────────────────────────────────────────────

export function getFmPreset() { return _fmPreset; }
export function setFmPreset(name) { if (fmSynth.PRESETS[name]) _fmPreset = name; }
export function getFmPresetNames() { return fmSynth.getPresetNames(); }

/**
 * Try to handle a press on the FM preset selector bar (shown when fm-note tool is active).
 * Returns true if consumed.
 */
export function tryFmPresetBarPress(screenX, screenY) {
    if (cursorTool !== 'fm-note') return false;
    const presets = fmSynth.getPresetNames();
    const btnW = 64, btnH = 20, btnGap = 3;
    const totalW = presets.length * (btnW + btnGap) - btnGap;
    const startX = (LJS.mainCanvasSize.x - totalW) / 2;
    const startY = getPaintToolbarRowTop() + TOOL_BAR_BUTTON_HEIGHT + 4;
    for (let pi = 0; pi < presets.length; pi++) {
        const px = startX + pi * (btnW + btnGap);
        if (screenX >= px && screenX <= px + btnW && screenY >= startY && screenY <= startY + btnH) {
            _fmPreset = presets[pi];
            return true;
        }
    }
    return false;
}

/** MIDI note number → Hz */
function _midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

/**
 * Begin an FM note from a keyboard key press. Idempotent — ignores key repeat.
 * @param {string} keyCode  e.g. 'KeyA'
 */
export function beginFmNoteKey(keyCode) {
    if (_fmActiveNotes.has(keyCode)) return; // already held
    const semitone = getFmKeyMap()[keyCode];
    if (semitone == null) return;
    const midi = _FM_BASE_MIDI + semitone + _fmOctave * 12;
    const freq = _midiToFreq(midi);
    const ctx = pedalAudio.getAudioContext();
    if (!ctx) return;
    const noteId = fmSynth.playNote(freq, _fmPreset, 0.75, ctx, pedalAudio.getMasterOutput(ctx), null);
    const startTime = musicTiming.getTotalTime() - (_looperRecordingStartTotalTime || 0);
    _fmActiveNotes.set(keyCode, { noteId, startTime, freq });
    if (recordingEnabled) {
        // Buffer for baking into the audio at commit time (not a spawn event)
        _fmNotesBuffer.push({ kind: 'fm-note', t: startTime, keyCode, payload: { preset: _fmPreset, freq, velocity: 0.75, duration: null } });
    }
}

/**
 * End an FM note from a keyboard key release. Duration is filled into the buffer entry.
 * @param {string} keyCode
 */
export function endFmNoteKey(keyCode) {
    const note = _fmActiveNotes.get(keyCode);
    if (!note) return;
    fmSynth.stopNote(note.noteId);
    _fmActiveNotes.delete(keyCode);
    const duration = (musicTiming.getTotalTime() - (_looperRecordingStartTotalTime || 0)) - note.startTime;
    // Fill in duration for the buffered note entry
    const entry = _fmNotesBuffer.findLast?.(e => e.keyCode === keyCode && e.payload.duration === null)
        ?? [..._fmNotesBuffer].reverse().find(e => e.keyCode === keyCode && e.payload.duration === null);
    if (entry) entry.payload.duration = Math.max(0.05, duration);
}

/** Stop all held FM notes (e.g. on tool switch). */
export function endAllFmNotes() {
    for (const [key] of _fmActiveNotes) endFmNoteKey(key);
}

export function getFmOctave() { return _fmOctave; }
export function setFmOctave(v) { _fmOctave = Math.max(-2, Math.min(3, v)); }
export function getFmKeyMap() { return _fmParams.strisoLayout ? _FM_STRISO_KEY_SEMITONE : _FM_KEY_SEMITONE; }
export function getFmStrisoLayout() { return _fmParams.strisoLayout; }
export function setFmStrisoLayout(v) { _fmParams.strisoLayout = !!v; endAllFmNotes(); }
export function isFmKeyActive(keyCode) { return _fmActiveNotes.has(keyCode); }

// Keep old mouse-click entry point for backwards compat (plays middle C)
export function beginFmNote() {
    beginFmNoteKey('KeyA');
}
export function endFmNote() {
    endAllFmNotes();
}
export function toggleSymbolsPanel() {
    _symbolsPanelOpen = !_symbolsPanelOpen;
    _symbolsPanelLayout = null;
}

// ── Pedal composition ─────────────────────────────────────────────────────────

/** Return the live one-shot cursor list so game.js can drive their physics joints. */
export function getOneShotCursors() { return _oneShotCursors; }

/** Advance one-shot cursor positions and prune finished ones. Call from updateEvalWorld. */
function _updateOneShotCursors(totalTime) {
    const finished = [];
    for (const c of _oneShotCursors) {
        c.prevMouseHeld = c.mouseHeld;
        const elapsed = totalTime - c.startTotalTime;
        if (elapsed >= c.loopDuration) { finished.push(c); continue; }
        const events = c.mouseEvents;
        const n = events.length;
        if (!n) { c.mouseHeld = false; continue; }
        const firstTs = events[0].timestamp ?? 0;
        if (elapsed < firstTs) {
            c.x = (events[0].x ?? 0) + (c.pathOffset?.x ?? 0);
            c.y = (events[0].y ?? 0) + (c.pathOffset?.y ?? 0);
            c.mouseHeld = false;
            continue;
        }
        let j = 1;
        while (j < n && (events[j].timestamp ?? 0) <= elapsed) j++;
        let held = false;
        for (let k = 0; k < n && (events[k].timestamp ?? 0) <= elapsed; k++) {
            if (events[k].isPressed) held = true;
            if (events[k].isReleased) held = false;
        }
        const cur = j >= n ? events[n - 1] : events[j - 1];
        c.x = (cur?.x ?? 0) + (c.pathOffset?.x ?? 0);
        c.y = (cur?.y ?? 0) + (c.pathOffset?.y ?? 0);
        c.mouseHeld = held;
    }
    // Clean up finished cursors (release their joints first)
    for (const c of finished) {
        if (c.cursorState?.joint) {
            try { c.cursorState.joint.destroy(); } catch (_) {}
            c.cursorState.joint = null;
            c.cursorState.draggedObject = null;
        }
    }
    if (finished.length) _oneShotCursors = _oneShotCursors.filter(c => !finished.includes(c));
}

/**
 * Trigger a pedal as a one-shot: play its audio immediately and replay its cursor path.
 * If recording is active, the triggered content is composed into the new recording.
 * @param {number} id  pedal id (from getLooperPedals())
 */
export function triggerPedalOneShot(id) {
    const pedal = looperSystem.getPedals().find(p => p.id === id);
    if (!pedal || pedal.state === 'empty' || pedal.state === 'recording') return;

    const now = musicTiming.getTotalTime();
    const audioBuf = pedalAudio.getAudioBuffer(id);

    // Play audio as a one-shot preview
    if (audioBuf) pedalAudio.playOneShotBuffer(audioBuf);

    const idx = pedal.recordingIndex;
    const barRecord = (idx != null) ? mouseRecorderSystem.getState().allRecordings[idx] : null;

    if (!barRecord) return;

    // Always schedule spawn events to fire as a one-shot
    // (if recording, _registerSpawnedObject auto-captures them; if muted/playing they just fire visually)
    for (const e of (barRecord.spawnEvents || [])) {
        _pendingOneShotSpawnEvents.push({ ...e, absoluteTime: now + (e.timestamp ?? 0) });
    }

    // When recording: capture audio offset + inject mouse events into current recording
    if (recordingEnabled) {
        const recOffset = now - _looperRecordingStartTotalTime;
        if (audioBuf) _compositionAudioTriggers.push({ audioBuffer: audioBuf, offset: recOffset });
        // Bake the triggered pedal's cursor path into the new recording's mouse events
        const mrs = mouseRecorderSystem.getState();
        for (const e of (barRecord.mouseEvents || [])) {
            mrs.currentEvents.push({ ...e, timestamp: recOffset + (e.timestamp ?? 0) });
        }
    }

    // Always start a one-shot cursor replay for physics interaction (regardless of recording state)
    const events = barRecord.mouseEvents || [];
    if (events.length) {
        _oneShotCursors.push({
            mouseEvents: events,
            pathOffset: barRecord.pathOffset ?? { x: 0, y: 0 },
            startTotalTime: now,
            loopDuration: barRecord.loopDuration ?? Infinity,
            x: (events[0]?.x ?? 0) + (barRecord.pathOffset?.x ?? 0),
            y: (events[0]?.y ?? 0) + (barRecord.pathOffset?.y ?? 0),
            mouseHeld: false,
            prevMouseHeld: false,
            cursorState: { joint: null, draggedObject: null }
        });
    }
}

// ── Looper pedal exports ──────────────────────────────────────────────────────

export function getLooperPedals() { return looperSystem.getPedals(); }

/**
 * Tap a looper pedal (empty→recording, recording→playing with immediate commit, playing↔muted).
 * Also syncs muted state to barRecords and enables/disables recording.
 */
export function tapLooperPedal(id) {
    const prevState = looperSystem.getPedals().find(p => p.id === id)?.state;
    const p = looperSystem.tapPedal(id);
    if (!p) {
        _pedalRejectedFlash.set(id, performance.now());
        return null;
    }
    _syncPedalMutedState();
    if (prevState === 'empty' && p.state === 'recording') {
        _looperRecordingStartTotalTime = musicTiming.getTotalTime();
        pokeTrailHue = p.hue;
        recordingEnabled = true;
        _fmNotesBuffer = []; // clear any stale notes from a previous cancelled recording
        // Any notes already held when record is pressed get injected at t=0 so
        // the baked buffer starts with them already sounding.
        for (const [keyCode, note] of _fmActiveNotes) {
            _fmNotesBuffer.push({ kind: 'fm-note', t: 0, keyCode, payload: { preset: _fmPreset, freq: note.freq, velocity: 0.75, duration: null } });
            note.startTime = 0; // align endFmNoteKey's duration calc to recording start
        }
        _compositionAudioTriggers = [];
        _pendingOneShotSpawnEvents = [];
        for (const c of _oneShotCursors) {
            if (c.cursorState?.joint) { try { c.cursorState.joint.destroy(); } catch (_) {} c.cursorState.joint = null; }
        }
        _oneShotCursors = [];
        pedalAudio.startRecording(p.id); // async mic request; errors logged internally
    } else if (prevState === 'recording' && p.state === 'playing') {
        const rawLoopDuration = Math.max(0.1, musicTiming.getTotalTime() - _looperRecordingStartTotalTime);
        // First committed loop sets the master clock; subsequent loops quantize to it.
        const _isFirstLoop = !looperSystem.getPedals().some(pp =>
            pp.id !== p.id && (pp.state === 'playing' || pp.state === 'muted')
        );
        let loopDuration;
        if (_isFirstLoop) {
            loopDuration = rawLoopDuration;
            musicTiming.setBarDuration(loopDuration);
            musicTiming.setBarOrigin(_looperRecordingStartTotalTime);
        } else {
            // Auto-quantize: snap to nearest whole-bar multiple if within 15% of a bar boundary
            const _qBarDur = musicTiming.getBarDuration();
            const _qNearestBars = Math.round(rawLoopDuration / _qBarDur);
            const _qSnapped = _qNearestBars * _qBarDur;
            const _qErr = Math.abs(rawLoopDuration - _qSnapped) / _qBarDur;
            loopDuration = (_qNearestBars >= 1 && _qErr < 0.15) ? _qSnapped : rawLoopDuration;
        }
        const recIdx = mouseRecorderSystem.commitLooperRecording(loopDuration, _looperRecordingStartTotalTime);
        recordingEnabled = false;
        // Destroy objects spawned during this recording session so replay re-spawns them cleanly
        if (w?.gameWorld) {
            const allObjs = objectRegistry.getAllRenderableObjects(w.gameWorld);
            for (const obj of allObjs) {
                if (obj.liveRecorded && !obj.destroyed) {
                    obj.destroy();
                    objectRegistry.removeObjectFromCollections(obj, w.gameWorld);
                }
            }
        }
        if (recIdx !== null) {
            looperSystem.setRecordingIndex(p.id, recIdx);
            const allRecs = mouseRecorderSystem.getState().allRecordings;
            if (allRecs[recIdx]) allRecs[recIdx].trailHue = p.hue;
            _lastReplayTotalTime = musicTiming.getTotalTime();
            setEvalWorldCheckpoint(); // saved for manual "Restore Physics" button
        } else {
            looperSystem.deletePedal(p.id);
            _pedalRejectedFlash.set(p.id, performance.now());
        }
        // Commit audio asynchronously; start playback phase-aligned to visual cursor
        const _capturedStartTotalTime = _looperRecordingStartTotalTime;
        const _capturedRecIdx = recIdx;
        const _capturedFmNotes = _fmNotesBuffer;
        _fmNotesBuffer = [];
        const _capturedCompositionTriggers = _compositionAudioTriggers;
        _compositionAudioTriggers = [];
        _pendingOneShotSpawnEvents = [];
        pedalAudio.stopRecording(p.id).then(micBuffer => {
            const isPlaying = !!looperSystem.getPedals().find(pp => pp.id === p.id && pp.state === 'playing');
            if (!isPlaying) return;
            const visualPhase = (musicTiming.getTotalTime() - _capturedStartTotalTime) % loopDuration;
            if (micBuffer) {
                pedalAudio.startPlayback(p.id, loopDuration, visualPhase, { gameSpeed });
                // Lock visual replay clock to audio hardware clock for drift-free sync
                if (_capturedRecIdx !== null) {
                    const allRecs = mouseRecorderSystem.getState().allRecordings;
                    if (allRecs[_capturedRecIdx]) allRecs[_capturedRecIdx].getPhase = () => pedalAudio.getPhase(p.id);
                }
            }
            const ctx = pedalAudio.getAudioContext();
            if (!ctx) return;
            // Bake composition triggers first (synchronous, on top of mic audio if any)
            if (_capturedCompositionTriggers.length) {
                let buf = pedalAudio.getAudioBuffer(p.id);
                for (const trigger of _capturedCompositionTriggers) {
                    buf = _mixAudioBufferAtOffset(buf, trigger.audioBuffer, trigger.offset, ctx);
                }
                if (buf) pedalAudio.replaceAudioBuffer(p.id, buf, loopDuration);
            }
            // Bake FM notes on top (async render; works with or without mic audio)
            const fmNotes = _capturedFmNotes.filter(e => e.payload.duration != null);
            if (fmNotes.length) {
                fmSynth.renderToBuffer(fmNotes, loopDuration, ctx.sampleRate).then(fmBuf => {
                    if (!fmBuf) return;
                    const existingBuf = pedalAudio.getAudioBuffer(p.id);
                    pedalAudio.replaceAudioBuffer(p.id, _mixAudioBuffers(existingBuf, fmBuf, ctx), loopDuration);
                    // If mic wasn't available, start playback now that we have audio to play
                    if (!micBuffer) pedalAudio.startPlayback(p.id, loopDuration, visualPhase, { gameSpeed });
                });
            }
        });
    } else if (prevState === 'playing' && p.state === 'muted') {
        pedalAudio.setMuted(p.id, true);
    } else if (prevState === 'muted' && p.state === 'playing') {
        pedalAudio.setMuted(p.id, false);
    }
    return p;
}

/**
 * Delete a looper pedal (hold gesture). Removes the associated recording.
 */
export function deleteLooperPedal(id) {
    const result = looperSystem.deletePedal(id);
    if (!result) return null;
    pedalAudio.deleteRecording(id);
    if (result.wasActive) {
        recordingEnabled = false;
        mouseRecorderSystem.discardLooperRecording();
    }
    if (result.recordingIndex != null) {
        // Clear the audio-clock getter before removing so nothing reads a stale closure
        const allRecs = mouseRecorderSystem.getState().allRecordings;
        if (allRecs[result.recordingIndex]) delete allRecs[result.recordingIndex].getPhase;
        mouseRecorderSystem.removeRecordingByIndex(result.recordingIndex);
        // Renumber remaining pedal recordingIndex values (removeRecordingByIndex shifts them)
        for (const p of looperSystem.getPedals()) {
            if (p.recordingIndex != null && p.recordingIndex > result.recordingIndex) {
                p.recordingIndex--;
            }
        }
        setEvalWorldCheckpoint();
    }
    // If no loops remain, reset bar clock to default so the playhead is in a known state
    const hasActiveLoops = looperSystem.getPedals().some(p => p.state === 'playing' || p.state === 'muted');
    if (!hasActiveLoops) {
        musicTiming.setBarDuration(musicTiming.getMinBarDuration());
        musicTiming.setBarOrigin(0);
    }
    return result;
}

/** Sync `barRecord.muted` from pedal states (call after any pedal state change). */
function _syncPedalMutedState() {
    const allRecs = mouseRecorderSystem.getState().allRecordings;
    for (const pedal of looperSystem.getPedals()) {
        if (pedal.recordingIndex != null && pedal.recordingIndex < allRecs.length) {
            allRecs[pedal.recordingIndex].muted = pedal.state === 'muted';
        }
    }
}

/** Pedal tap is the mute control; a saved `barRecord.muted` must put the pedal back in muted. */
function _applyRecordingMuteToPedals() {
    const allRecs = mouseRecorderSystem.getState().allRecordings;
    for (const pedal of looperSystem.getPedals()) {
        const br = pedal.recordingIndex != null && pedal.recordingIndex < allRecs.length
            ? allRecs[pedal.recordingIndex]
            : null;
        if (!br) continue;
        if (br.muted && pedal.state === 'playing') pedal.state = 'muted';
    }
    _syncPedalMutedState();
}

/** Play a beat sound: beats 0–2 = TIK, beat 3 = TOK. */
function _playBeatSound(beat, barDuration) {
    try {
        if (!_beatAudioCtx) _beatAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const ctx = _beatAudioCtx;
        const now = ctx.currentTime;
        const isTok = beat === 3;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        if (isTok) {
            // TOK: lower pitched, slightly longer, fuller timbre
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(320, now);
            osc.frequency.exponentialRampToValueAtTime(160, now + 0.08);
            gain.gain.setValueAtTime(0.18, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
        } else {
            // TIK: high, sharp click
            osc.type = 'sine';
            osc.frequency.setValueAtTime(1200, now);
            osc.frequency.exponentialRampToValueAtTime(800, now + 0.03);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
        }
        osc.start(now);
        osc.stop(now + 0.15);
    } catch (e) { /* audio not available */ }
}

const PEDAL_BTN_W = 56;
const PEDAL_BTN_H = 52;
const PEDAL_BTN_GAP = 6;
let _physSnapBtnRect = null;
let _physRestoreBtnRect = null;

/** Compute screen-space rects for each looper pedal button. Wrap onto extra
 *  rows so a Place with many parallel recordings still fits; snap/restore
 *  stay on the first row's right edge. */
function _getPedalRects() {
    const pr = getPassButtonRect(TOOL_BAR_TOP);
    const pedals = looperSystem.getPedals();
    const snapReserve = 8 + 72 + 3 + 72 + 16;
    const maxX = (LJS.mainCanvasSize?.x ?? 1280) - snapReserve;
    let x = pr.left;
    let y = pr.top;
    return pedals.map((pedal) => {
        if (x + PEDAL_BTN_W > maxX && x > pr.left) {
            x = pr.left;
            y += PEDAL_BTN_H + PEDAL_BTN_GAP;
        }
        const r = { id: pedal.id, left: x, top: y, width: PEDAL_BTN_W, height: PEDAL_BTN_H };
        x += PEDAL_BTN_W + PEDAL_BTN_GAP;
        return r;
    });
}

/**
 * Test whether a screen position hits a looper pedal button.
 * Returns the pedal id if hit, or null.
 */
export function looperPedalAtScreenPos(screenX, screenY) {
    for (const r of _getPedalRects()) {
        if (pointInRect(screenX, screenY, r)) return r.id;
    }
    return null;
}

// ── Arrangement panel exports ──────────────────────────────────────────────────

export function isArrangementPanelOpen() { return _arrangementPanelOpen; }

export function toggleArrangementPanel() {
    _arrangementPanelOpen = !_arrangementPanelOpen;
    _arrangementPanelLayout = null;
}

export function setArrangementPanelOpen(open) {
    _arrangementPanelOpen = !!open;
    if (!_arrangementPanelOpen) _arrangementPanelLayout = null;
}

export function setEvalWorldChromeHidden(hidden) {
    _evalWorldChromeHidden = !!hidden;
    _syncModeFrame();
    _syncBackupHud();
}

/**
 * Handle mousedown in the arrangement panel.
 * Returns true if the click was consumed.
 */
export function tryArrangementPanelDown(screenX, screenY) {
    if (!_arrangementPanelOpen || !_arrangementPanelLayout) return false;
    const L = _arrangementPanelLayout;
    if (!pointInRect(screenX, screenY, L.panelRect)) return false;
    // Scroll / close buttons
    if (L.scrollLeftRect && pointInRect(screenX, screenY, L.scrollLeftRect)) {
        _arrangementScrollBar = Math.max(0, _arrangementScrollBar - 4);
        return true;
    }
    if (L.scrollRightRect && pointInRect(screenX, screenY, L.scrollRightRect)) {
        _arrangementScrollBar += 4;
        return true;
    }
    if (L.closeRect && pointInRect(screenX, screenY, L.closeRect)) {
        _arrangementPanelOpen = false;
        _arrangementPanelLayout = null;
        return true;
    }
    // Track rows — drag shifts phaseOffset (moves all repeating tiles for that recording)
    if (L.trackRects) {
        for (let i = 0; i < L.trackRects.length; i++) {
            if (pointInRect(screenX, screenY, L.trackRects[i])) {
                const allRecs = mouseRecorderSystem.getState().allRecordings;
                if (i >= allRecs.length) return true;
                const barRecord = allRecs[i];
                _arrangementDrag = {
                    type: 'phase', idx: i,
                    grabX: screenX,
                    initialPhaseOffset: barRecord.phaseOffset || 0
                };
                return true;
            }
        }
    }
    return true; // absorb click within panel
}

/** Per-frame update: forward mouse move to spectrogram editor brush. */
export function updateSpectrogramEditorDrag(screenX, screenY) {
    spectrogramEditor.handlePointerMove(screenX, screenY);
}

/** On mouse release: end spectrogram brush stroke. */
export function endSpectrogramEditorDrag() {
    spectrogramEditor.handlePointerUp();
}

export function isSpectrogramOpen() { return spectrogramEditor.isOpen(); }
export function spectrogramHandlePinch(currentDist, prevDist, centerClientX) {
    spectrogramEditor.handlePinch(currentDist, prevDist, centerClientX);
}

/** Per-frame update: drag shifts phaseOffset for the arrangement row being dragged. */
export function updateArrangementDrag(screenX) {
    if (!_arrangementDrag || !_arrangementPanelLayout) return;
    if (_arrangementDrag.type !== 'phase') return;
    const L = _arrangementPanelLayout;
    const allRecs = mouseRecorderSystem.getState().allRecordings;
    const i = _arrangementDrag.idx;
    if (i < 0 || i >= allRecs.length) return;
    const barRecord = allRecs[i];
    const dx = screenX - _arrangementDrag.grabX;
    const barDurSec = Math.max(0.01, musicTiming.getBarDuration());
    const dxSec = (dx / L.barPx) * barDurSec;
    barRecord.phaseOffset = _arrangementDrag.initialPhaseOffset + dxSec;
    _resyncLooperPlaybackForRecordingIndex(i, barRecord, { force: false, wireGetPhase: false });
}

/** Call on mouse release to commit arrangement drag. */
export function endArrangementDrag() {
    if (_arrangementDrag?.type === 'phase') {
        const allRecs = mouseRecorderSystem.getState().allRecordings;
        const i = _arrangementDrag.idx;
        if (i >= 0 && i < allRecs.length) {
            _resyncLooperPlaybackForRecordingIndex(i, allRecs[i], { force: true, wireGetPhase: true });
        }
    }
    _arrangementDrag = null;
}

/**
 * Handle right-click in arrangement panel: resets phaseOffset for the clicked recording.
 * Returns true if consumed.
 */
export function tryArrangementPanelRightClick(screenX, screenY) {
    if (!_arrangementPanelOpen || !_arrangementPanelLayout) return false;
    const L = _arrangementPanelLayout;
    if (!pointInRect(screenX, screenY, L.panelRect)) return false;
    if (L.trackRects) {
        for (let i = 0; i < L.trackRects.length; i++) {
            if (pointInRect(screenX, screenY, L.trackRects[i])) {
                const allRecs = mouseRecorderSystem.getState().allRecordings;
                if (i < allRecs.length) {
                    allRecs[i].phaseOffset = 0;
                    _resyncLooperPlaybackForRecordingIndex(i, allRecs[i], { force: true, wireGetPhase: true });
                }
                return true;
            }
        }
    }
    return true;
}

/**
 * Spawn the active (or first available) symbol into the rect defined by two world points.
 * Pushes a single undo entry for the whole group.
 * @param {Vector2} p1 - one corner
 * @param {Vector2} p2 - opposite corner
 * @param {Object} gameWorld
 * @returns {Array} created objects
 */
/**
 * Restore a symbol's embedded recordings as new active pedals.
 * Each recording becomes a new playing pedal with its mouse events and audio loaded.
 * @param {Object} sym
 * @param {number[]} [createdPedalIds] - if given, each pedal's id is pushed here as soon as it's
 *   created (synchronously, before its audio load), so a caller can hold onto this same array
 *   reference and read it later (e.g. from an undo closure) to find every pedal this call made —
 *   even ones created after the caller's own code has already moved on.
 */
async function _spawnSymbolRecordings(sym, createdPedalIds) {
    const recs = Array.isArray(sym.recordings) ? sym.recordings : [];
    if (!recs.length) return;
    const now = musicTiming.getTotalTime();
    for (const rec of recs) {
        // Build a barRecord and insert into mouseRecorderSystem
        const mouseEvents = (rec.mouseEvents || []).map(e => ({ ...e }));
        const spawnEvents = (rec.spawnEvents || []).map(e => ({ ...e }));
        const loopDuration = rec.loopDuration ?? 4;
        const barRecord = {
            mouseEvents,
            spawnEvents,
            timeline: { offset: 0, scale: 1 },
            pathOffset: { x: 0, y: 0 },
            loopDuration,
            sourceDuration: loopDuration,
            startTotalTime: now,
        };
        const state = mouseRecorderSystem.getState();
        state.allRecordings.push(barRecord);
        const recIdx = state.allRecordings.length - 1;
        // Rebuild replay state so new recording gets a cursor slot
        mouseRecorderSystem.rebuildReplayState();
        // Add a playing pedal wired to this recording
        const pedal = looperSystem.addPlayingPedal(rec.hue ?? 0, recIdx);
        if (!pedal) continue;
        createdPedalIds?.push(pedal.id);
        // Lock visual replay clock to audio clock once audio is ready
        barRecord.getPhase = () => pedalAudio.getPhase(pedal.id);
        // Load and start audio
        if (rec.audioDataUrl) {
            await pedalAudio.loadFromDataUrl(pedal.id, rec.audioDataUrl, loopDuration);
            pedalAudio.startPlayback(pedal.id, loopDuration, 0, { gameSpeed });
            barRecord.getPhase = () => pedalAudio.getPhase(pedal.id);
        }
    }
    _syncPedalMutedState();
}

export function spawnActiveSymbolAt(p1, p2, gameWorld) {
    if (!p1 || !p2 || !gameWorld) return [];
    const syms = symbolSystem.getSymbols();
    const sym = _activeSymbolId
        ? symbolSystem.getSymbolById(_activeSymbolId)
        : (syms.length > 0 ? syms[0] : null);
    if (!sym) return [];

    const spawnW = _snapSymbolDim(Math.abs(p2.x - p1.x), sym.captureWidth).value;
    const spawnH = _snapSymbolDim(Math.abs(p2.y - p1.y), sym.captureHeight).value;
    // Keep the drag-start corner as the anchor so snap doesn't shift the origin
    const spawnX = p2.x >= p1.x ? p1.x : p1.x - spawnW;
    const spawnY = p2.y >= p1.y ? p1.y : p1.y - spawnH;
    if (spawnW < 0.1 || spawnH < 0.1) return [];

    const created = spawnSymbol(
        sym, spawnX, spawnY, spawnW, spawnH, gameWorld,
        (entry, ljs) => deserializeObject(entry, ljs),
        (obj, gw) => objectRegistry.addObjectToAppropriateCollection(obj, gw),
        createSpringConstraint,
        LJS
    );

    if (created.length) {
        const gw = gameWorld;
        // Filled in (possibly after this turn, since audio loads async) by _spawnSymbolRecordings.
        // undo() below reads it lazily, at undo time, so it always sees whatever pedals exist by then.
        const spawnedPedalIds = [];
        pushUndo({
            undo() {
                for (const obj of created) {
                    if (!obj || obj.destroyed) continue;
                    if (obj.destroy) obj.destroy();
                    objectRegistry.removeObjectFromCollections(obj, gw);
                }
                for (const pedalId of spawnedPedalIds) {
                    deleteLooperPedal(pedalId);
                }
            }
        });
        // Restore embedded recordings as new pedals (async, fire-and-forget)
        _spawnSymbolRecordings(sym, spawnedPedalIds);
    }
    return created;
}

/**
 * If typing buffer starts with backtick, treat the rest as operator name (code); otherwise value.
 * @param {string} buffer - current typing buffer
 * @returns {{ isOperator: boolean, operatorName?: string, value?: string }}
 */
const PALETTE_OBJECT_NAMES = ['eval', 'prism', 'gate', 'copy', 'list', 'magnet', 'in', 'out', 'module'];
const PALETTE_ALIASES = { '"': 'copy', '〃': 'copy', ditto: 'copy' };
function isPaletteObjectName(name) {
    const raw = name || '';
    const lower = raw.toLowerCase();
    return PALETTE_OBJECT_NAMES.includes(lower) || PALETTE_ALIASES[raw] != null || PALETTE_ALIASES[lower] != null;
}
function canonicalPaletteName(name) {
    const raw = name || '';
    return PALETTE_ALIASES[raw] || PALETTE_ALIASES[raw.toLowerCase()] || raw.toLowerCase();
}

function spawnParsedAt(parsed, pos, gameWorld) {
    if (parsed.isOperator) {
        const name = parsed.operatorName;
        if (isDittoInk(name) || isPaletteObjectName(name)) {
            return spawnFromPaletteArgAt(pos, isDittoInk(name) ? 'copy' : canonicalPaletteName(name), gameWorld);
        }
        return spawnOperatorAt(pos, name, gameWorld);
    }
    if (parsed.value === '') return null;
    if (isDittoInk(parsed.value)) {
        return spawnFromPaletteArgAt(pos, 'copy', gameWorld);
    }
    return spawnValueBoxAtCursor(pos, parseSpawnValueArg(parsed.value), gameWorld);
}

function flushEvalWorldCollisionQueues() {
    if (typeof collisionSystem.tickGates === 'function') collisionSystem.tickGates(w);
    collisionSystem.flushPendingRemovals();
    if (typeof collisionSystem.flushPendingCopies === 'function') collisionSystem.flushPendingCopies();
    if (typeof collisionSystem.flushPendingListAbsorbs === 'function') collisionSystem.flushPendingListAbsorbs();
    if (typeof collisionSystem.flushPendingModuleAbsorbs === 'function') collisionSystem.flushPendingModuleAbsorbs();
    if (typeof collisionSystem.flushPendingGateControlAbsorbs === 'function') collisionSystem.flushPendingGateControlAbsorbs();
    if (typeof collisionSystem.flushPendingEvalResultSpawns === 'function') collisionSystem.flushPendingEvalResultSpawns();
}

function parseTypingBufferForSpawn(buffer) {
    const s = (buffer ?? '').trim();
    if (s === '') return { isOperator: false, value: '' };
    if (isDittoInk(s) || s === '"' || s === '`"') {
        return { isOperator: true, operatorName: '"' };
    }
    if (s.startsWith('`')) {
        const name = s.slice(1).trim();
        return name ? { isOperator: true, operatorName: name } : { isOperator: false, value: s };
    }
    return { isOperator: false, value: s };
}

/**
 * Spawn an operator (LogicalFunctionObject) at pos by name. Name must be in OPERATOR_REGISTRY.
 * @param {Vector2} pos
 * @param {string} operatorName - e.g. "="
 * @param {Object} gameWorld
 * @returns {LogicalFunctionObject|null}
 */
export function spawnOperatorAt(pos, operatorName, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects) return null;
    if (isDittoInk(operatorName) || isPaletteObjectName(operatorName)) {
        const kind = isDittoInk(operatorName) ? 'copy' : canonicalPaletteName(operatorName);
        if (kind === 'copy' || PALETTE_OBJECT_NAMES.includes(kind)) {
            return spawnFromPaletteArgAt(pos, kind, gameWorld);
        }
    }
    const config = OPERATOR_REGISTRY[operatorName];
    if (!config) {
        const supported = Object.keys(OPERATOR_REGISTRY).join(', ');
        reportEvalError(`Unknown operator "${operatorName}". Supported: ${supported}`);
        return null;
    }
    const obj = new LogicalFunctionObject(
        pos,
        OPERATOR_SPAWN_SIZE,
        config.params,
        config.jsFuncName,
        config.label
    );
    return _registerSpawnedObject(obj, gameWorld, 'operator', operatorName);
}

function parseSpawnValueArg(raw) {
    const s = (raw ?? '').trim();
    if (s === '') return undefined;
    const lower = s.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
    if (lower === 'null') return null;
    if (lower === 'undefined' || lower === '?') return undefined;
    if (/^[+-]?\d+(\.\d+)?$/.test(s)) return Number(s);
    // Lightweight JSON support for quoted strings/objects/arrays.
    if (/^[\[{"]/.test(s)) {
        try { return JSON.parse(s); } catch (_) {}
    }
    return s;
}

/**
 * Spawn a logical object at pos from a short "kind" string.
 * Used by the SPC command palette spawn command (e.g. "spawn true", "spawn eval", "spawn prism").
 * @param {Vector2} pos
 * @param {string} kindOrValue
 * @param {Object} gameWorld
 * @returns {Object|null} the created object, or null if invalid / unknown
 */
export function spawnFromPaletteArgAt(pos, kindOrValue, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects) return null;
    const raw = (kindOrValue ?? '').trim();
    const kind = PALETTE_ALIASES[raw] || PALETTE_ALIASES[raw.toLowerCase()] || raw.toLowerCase();

    if (kind === 'eval') {
        const obj = new LogicalEvalObject(pos, vec2(1.5, 1));
        obj.color = hsl(0.55, 0.5, 0.7);
        return _registerSpawnedObject(obj, gameWorld, 'eval', null);
    }
    if (kind === 'prism') {
        return _registerSpawnedObject(new LogicalPrismObject(pos, vec2(2, 2 * 1.618)), gameWorld, 'prism', null);
    }
    if (kind === 'gate') {
        return _registerSpawnedObject(new LogicalGateObject(pos, vec2(2.4, 1.8)), gameWorld, 'gate', null);
    }
    if (kind === 'copy') {
        return _registerSpawnedObject(new LogicalCopyObject(pos, vec2(1.8, 1.2)), gameWorld, 'copy', null);
    }
    if (kind === 'list') {
        return spawnListAtCursor(pos, gameWorld);
    }
    if (kind === 'magnet') {
        const obj = new LogicalMagnetObject(pos, vec2(1.2, 1), 80, 10);
        obj.color = hsl(0.65, 0.7, 0.5);
        return _registerSpawnedObject(obj, gameWorld, 'magnet', null);
    }
    if (kind === 'in') {
        return _registerSpawnedObject(new LogicalInObject(pos, vec2(1.4, 1.4)), gameWorld, 'in', null);
    }
    if (kind === 'out') {
        return _registerSpawnedObject(new LogicalOutObject(pos, vec2(1.4, 1.4)), gameWorld, 'out', null);
    }
    if (kind === 'module') {
        const def = { name: '?', inPorts: ['in'], outPorts: ['out'] };
        return _registerSpawnedObject(new LogicalModuleObject(pos, null, def), gameWorld, 'module', null);
    }

    // Default: treat as a value spawn (boolean/number/string/etc).
    const value = parseSpawnValueArg(raw);
    return spawnValueBoxAtCursor(pos, value, gameWorld);
}

/** Size for spawned image objects (same approximate size as eval object). */
const IMAGE_OBJECT_SIZE = vec2(1.5, 1);

/**
 * Spawn an image object at the given position. Used after user selects an image from the upload dialog.
 * @param {Vector2} pos - world position to spawn at
 * @param {HTMLImageElement} image - loaded image element
 * @param {Object} gameWorld
 * @returns {Object|null} the created LogicalImageObject, or null if invalid
 */
export function spawnImageAt(pos, image, gameWorld) {
    if (!gameWorld || !gameWorld.physicsObjects || !image) return null;
    const obj = new LogicalImageObject(pos, IMAGE_OBJECT_SIZE.copy(), image);
    objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
    pushUndo(_makeSpawnUndoCmd(obj, gameWorld));
    return obj;
}

/** Last image successfully loaded via add-image (for SPC SPC repeat: insert same image again). */
let lastSpawnedImage = null;

/**
 * Whether we have a last image to insert (for repeat add-image without file picker).
 * @returns {boolean}
 */
export function hasLastImage() {
    return lastSpawnedImage != null;
}

/**
 * Spawn the last added image at the current cursor position. No-op if no last image or not in Eval World.
 * @param {number} [currentScene] - current scene index; if provided, only runs when this is Eval World
 * @returns {boolean} true if an image was spawned
 */
export function spawnLastImageAtCursor(currentScene) {
    const w = getEvalWorldContext();
    if (!w?.gameWorld || !lastSpawnedImage) return false;
    if (currentScene != null && !isEvalWorldScene(currentScene)) return false;
    spawnImageAt(LJS.mousePos, lastSpawnedImage, w.gameWorld);
    return true;
}

/**
 * Open the browser file dialog to choose an image. When the user selects a file and it loads,
 * spawn an image object at the current cursor position (in Eval World). No-op if not in Eval World.
 * @param {number} [currentScene] - current scene index; if provided, dialog only runs when this is Eval World
 */
export function requestImageSpawnAtCursor(currentScene) {
    const w = getEvalWorldContext();
    if (!w?.gameWorld) return;
    if (currentScene != null && !isEvalWorldScene(currentScene)) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = () => {
        const file = input.files?.[0];
        if (!file) {
            document.body.removeChild(input);
            return;
        }
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            lastSpawnedImage = img;
            const pos = LJS.mousePos;
            spawnImageAt(pos, img, w.gameWorld);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
        };
        img.src = url;
        document.body.removeChild(input);
    };
    input.click();
}

/**
 * Update Eval World: music timing, bar advance (start new recording), mouse recorder, replay positions.
 * Call from gameUpdate() when Scenes.scene === EVAL_SCENE_INDEX.
 */
/**
 * Sample physics motion (sum of speed over all physics objects) and update smoothed oscillation level 0–1.
 * Call from updateEvalWorld so oscillation drives visual waves when force cap is off.
 */
function updateOscillationMeter(gameWorld) {
    if (!gameWorld?.physicsObjects?.length) {
        oscillationSmoothed = oscillationSmoothed * (1 - OSCILLATION_SMOOTH);
        return;
    }
    let sumSpeed = 0;
    for (const obj of gameWorld.physicsObjects) {
        if (obj.destroyed || !obj.body) continue;
        const getSpeed = obj.getSpeed ?? (() => (obj.getLinearVelocity ? obj.getLinearVelocity().length() : 0));
        if (typeof getSpeed === 'function') sumSpeed += getSpeed.call(obj);
    }
    const raw = Math.min(1, sumSpeed / OSCILLATION_SPEED_SCALE);
    oscillationSmoothed = oscillationSmoothed + (raw - oscillationSmoothed) * OSCILLATION_SMOOTH;
}

export function getOscillationLevel() {
    return oscillationSmoothed;
}

/**
 * S key: snap bar clock to the start of the current bar, reset spawn-replay cursor so events replay from t=0,
 * seek the yellow playhead to the first note, and snap replay (ghost) cursor paths to bar time 0.
 */
export function restartPlayheadAtBarStart() {
    if (!w?.gameWorld) return;
    const barNumber = musicTiming.getBarNumber();
    const barDuration = musicTiming.getBarDuration();
    if (!Number.isFinite(barDuration) || barDuration <= 0) return;
    const newTotalTime = musicTiming.getBarOrigin() + barNumber * barDuration;
    musicTiming.setState({
        barNumber,
        currentBarTime: 0,
        totalTime: newTotalTime
    });
    _lastReplayTotalTime = newTotalTime;
    if (typeof playheadGranular.isPlayheadGranularInitialized === 'function' && playheadGranular.isPlayheadGranularInitialized()) {
        playheadGranular.seekPlayheadToFirstNote(w.gameWorld);
    }
    mouseRecorderSystem.updateReplayPositions(newTotalTime);
}

function getActiveRvaECursorInputs() {
    // Only include cursors that are currently held down (mouseHeld === true).
    // Replay cursor indices correspond to their recording index for stable per-track instrument identity.
    const state = mouseRecorderSystem.getState();
    const replayPositions = mouseRecorderSystem.getCurrentReplayPositions();
    const active = [];

    for (let i = 0; i < replayPositions.length && active.length < rvaeMaxCursors; i++) {
        const rp = replayPositions[i];
        if (rp?.mouseHeld) {
            active.push({ cursorId: i, worldX: rp.x, worldY: rp.y });
        }
    }
    if (rvaeIncludeLiveCursor && state?.isMouseHeld && active.length < rvaeMaxCursors) {
        active.push({
            cursorId: replayPositions.length,
            worldX: state.lastMousePos?.x ?? 0,
            worldY: state.lastMousePos?.y ?? 0
        });
    }
    return active;
}

function rememberReplaySpawn(spawned) {
    if (!spawned) return;
    spawned.replaySpawned = true;
    spawned._pendingSpawnTime = musicTiming.getTotalTime();
    _pendingReplaySpawns.push(spawned);
}

function prunePendingReplaySpawns() {
    const now = musicTiming.getTotalTime();
    _pendingReplaySpawns = _pendingReplaySpawns.filter((o) => {
        if (!o || o.destroyed) return false;
        return (now - (o._pendingSpawnTime ?? now)) < 0.4;
    });
}

/** Called by replay cursor handler in game.js when cursor lands on an operator — grabs the value box the spawn event just created. */
export function consumePendingReplaySpawnNear(pos, maxDist = 3.2) {
    let best = null, bestDist = maxDist;
    for (const o of _pendingReplaySpawns) {
        if (!o || o.destroyed) continue;
        const d = Math.hypot((o.pos?.x ?? 0) - pos.x, (o.pos?.y ?? 0) - pos.y);
        if (d < bestDist) { bestDist = d; best = o; }
    }
    if (best) _pendingReplaySpawns = _pendingReplaySpawns.filter(o => o !== best);
    return best;
}

/**
 * Named in-ports with no plugged value: don't run Place recordings until a caller or demo occupies them.
 * Worlds with no named in-ports (Pez CAD, generators) replay immediately.
 */
function inPortHasPluggedValue(obj) {
    return obj && obj.inValue !== undefined && obj.inValue !== null;
}

function shouldHoldReplayForEmptyInPorts(gameWorld) {
    const ins = (objectRegistry.getAllRenderableObjects(gameWorld) || [])
        .filter(o => o.type === 'in' && (o.paramName || '').trim());
    if (!ins.length) return false;
    return ins.some(o => !inPortHasPluggedValue(o));
}

function releaseReplayCursors() {
    const state = mouseRecorderSystem.getState();
    state.previousReplayMouseHeldStates = [...(state.replayMouseHeldStates || [])];
    const n = (state.allRecordings || []).length;
    for (let i = 0; i < n; i++) {
        if (state.replayPositions[i])
            state.replayPositions[i] = { ...state.replayPositions[i], mouseHeld: false };
        if (state.replayMouseHeldStates) state.replayMouseHeldStates[i] = false;
    }
}

function rebaseRecordingsToNow(totalTime) {
    const recs = mouseRecorderSystem.getState().allRecordings || [];
    for (const r of recs) r.startTotalTime = totalTime;
    _lastReplayTotalTime = totalTime;
    mouseRecorderSystem.updateReplayPositions(totalTime);
}

/** @returns {boolean} true if recording replay (cursors + spawn events) should run this frame */
function prepareRecordingReplay(gameWorld, totalTime) {
    if (shouldHoldReplayForEmptyInPorts(gameWorld)) {
        _replayHeldForEmptyInPorts = true;
        releaseReplayCursors();
        return false;
    }
    if (_replayHeldForEmptyInPorts) {
        _replayHeldForEmptyInPorts = false;
        rebaseRecordingsToNow(totalTime);
    }
    return true;
}

export function updateEvalWorld() {
    if (!w) return;
    prunePendingReplaySpawns();
    // Process removals queued during contact callbacks (Box2D forbids DestroyBody while world is locked).
    flushEvalWorldCollisionQueues();
    const baseDt = _simDtOverride ?? LJS.timeDelta ?? 1 / 60;
    // Pause (and scan's waitFrames blit) must not advance recordings while
    // Box2D is frozen via timeScale 0 — that left cursors ahead of the boxes.
    const dt = baseDt * getGameSpeed();

    // Appearance editor input (port drag / local stroke drawing)
    if (_appearanceEditState) _tickAppearanceEditor();

    // Live replay: check if all out-ports have fired during this run, or timeout elapsed
    if (_liveReplayState) {
        const { outPortNames, capturedDuringReplay, timeoutAt } = _liveReplayState;
        const allFired = outPortNames.length > 0 &&
            outPortNames.every(n => n in capturedDuringReplay);
        if (allFired || Date.now() > timeoutAt) _finishLiveReplay();
    }

    if (dt > 0) _startPendingModuleEvals(w.gameWorld);
    if (clipRecording) {
        clipAcc += dt;
        const interval = 1 / CLIP_FPS;
        while (clipAcc >= interval) {
            clipAcc -= interval;
            const frame = captureClipFrame();
            if (frame) clipFrames.push(frame);
            if (clipFrames.length >= CLIP_FPS * CLIP_MAX_SECONDS) {
                stopClipRecording();
                break;
            }
        }
    }
    updateListPopGhosts(w.gameWorld);
    updateModulePopGhosts(w.gameWorld);
    updateCopyGrabDeferredSolid(w.gameWorld, dt);
    updateMagnetism(w.gameWorld, getGameSpeed());
    updateOscillationMeter(w.gameWorld);
    musicTiming.update(dt);
    const totalTime = musicTiming.getTotalTime();
    const runRecordingReplay = prepareRecordingReplay(w.gameWorld, totalTime);
    // Replay spawn events due in this frame window
    const dueSpawns = runRecordingReplay
        ? mouseRecorderSystem.getDueSpawnEvents(_lastReplayTotalTime, totalTime)
        : [];
    if (dueSpawns.length && w?.gameWorld) {
        isReplayingSpawnEvents = true;
        for (const e of dueSpawns) {
            const pos = vec2(e.x, e.y);
            let spawned = null;
            switch (e.kind) {
                case 'value':
                    spawned = spawnValueBoxAtCursor(pos, e.payload, w.gameWorld);
                    break;
                case 'operator':
                    spawned = spawnOperatorAt(pos, e.payload, w.gameWorld);
                    break;
                case 'eval':
                    spawned = spawnFromPaletteArgAt(pos, 'eval', w.gameWorld);
                    break;
                case 'prism':
                    spawned = spawnFromPaletteArgAt(pos, 'prism', w.gameWorld);
                    break;
                case 'gate':
                    spawned = spawnFromPaletteArgAt(pos, 'gate', w.gameWorld);
                    break;
                case 'copy':
                    spawned = spawnFromPaletteArgAt(pos, 'copy', w.gameWorld);
                    break;
                case 'magnet':
                    spawned = spawnFromPaletteArgAt(pos, 'magnet', w.gameWorld);
                    break;
                case 'in':
                    spawned = spawnFromPaletteArgAt(pos, 'in', w.gameWorld);
                    break;
                case 'out':
                    spawned = spawnFromPaletteArgAt(pos, 'out', w.gameWorld);
                    break;
                case 'module':
                    spawned = e.payload ? spawnModuleAtCursor(pos, e.payload, w.gameWorld) : spawnFromPaletteArgAt(pos, 'module', w.gameWorld);
                    break;
                case 'table-factory':
                    spawned = spawnTableFactoryAtCursor(pos, w.gameWorld);
                    break;
                case 'pyret-code':
                    spawned = spawnPyretCodeAtCursor(pos, w.gameWorld);
                    break;
                // Note: 'pyret-value' (grabbed from a TableFactory, or popped from a
                // PyretCodeObject's out-port) is deliberately not replayed — doing so would need
                // to re-run the Pyret round trip during replay, out of scope for v1.
                case 'module-out': {
                    // Re-pop the live value from the operator/module at this position rather than replaying the stale recorded value.
                    spawned = replayModuleOutAtPos(pos, e.payload, w.gameWorld);
                    break;
                }
                default:
                    break;
            }
            if (spawned) rememberReplaySpawn(spawned);
        }
        isReplayingSpawnEvents = false;
    }
    // Fire pending one-shot spawn events from pedal composition triggers (recorded live)
    if (runRecordingReplay && _pendingOneShotSpawnEvents.length && w?.gameWorld) {
        const due = _pendingOneShotSpawnEvents.filter(e => e.absoluteTime <= totalTime);
        _pendingOneShotSpawnEvents = _pendingOneShotSpawnEvents.filter(e => e.absoluteTime > totalTime);
        for (const e of due) {
            const pos = vec2(e.x, e.y);
            let spawned = null;
            switch (e.kind) {
                case 'value':    spawned = spawnValueBoxAtCursor(pos, e.payload, w.gameWorld); break;
                case 'operator': spawned = spawnOperatorAt(pos, e.payload, w.gameWorld); break;
                case 'eval':     spawned = spawnFromPaletteArgAt(pos, 'eval', w.gameWorld); break;
                case 'prism':    spawned = spawnFromPaletteArgAt(pos, 'prism', w.gameWorld); break;
                case 'gate':     spawned = spawnFromPaletteArgAt(pos, 'gate', w.gameWorld); break;
                case 'copy':     spawned = spawnFromPaletteArgAt(pos, 'copy', w.gameWorld); break;
                case 'magnet':   spawned = spawnFromPaletteArgAt(pos, 'magnet', w.gameWorld); break;
                case 'in':       spawned = spawnFromPaletteArgAt(pos, 'in', w.gameWorld); break;
                case 'out':      spawned = spawnFromPaletteArgAt(pos, 'out', w.gameWorld); break;
                case 'module':   spawned = e.payload ? spawnModuleAtCursor(pos, e.payload, w.gameWorld) : spawnFromPaletteArgAt(pos, 'module', w.gameWorld); break;
                case 'table-factory': spawned = spawnTableFactoryAtCursor(pos, w.gameWorld); break;
                case 'pyret-code':    spawned = spawnPyretCodeAtCursor(pos, w.gameWorld); break;
                default: break;
            }
            if (spawned) spawned.replaySpawned = true;
        }
    }
    if (runRecordingReplay) {
        _updateOneShotCursors(totalTime);
        _lastReplayTotalTime = totalTime;
        mouseRecorderSystem.updateReplayPositions(totalTime);
    }
    rvaeDrums.updateCursorsAndSchedule(getActiveRvaECursorInputs(), {
        barNumber: musicTiming.getBarNumber(),
        currentBarTime: musicTiming.getCurrentBarTime(),
        barDuration: musicTiming.getBarDuration()
    });
    updateFluidSim(w.gameWorld, dt);
    updateLavaParticles(w.gameWorld, dt);
    const _barDuration = Math.max(0.01, musicTiming.getBarDuration());
    const normalizedBarTime = musicTiming.getCurrentBarTime() / _barDuration;
    playheadGranular.updatePlayheadGranular(dt, w.gameWorld, getGameSpeed(), normalizedBarTime);
    spawnPlayheadTriggerBursts();
    const trailNoteTriggers = shapeMelody.consumePendingTrailTriggerEffects();
    for (const p of trailNoteTriggers) {
        spawnTriggerBurstAtWorld(vec2(p.x, p.y));
    }
    updateTriggerBurstParticles(dt);
    paintPulseTime += dt * Math.max(0.05, getGameSpeed() || 1);
}

/**
 * Draw Eval World UI: recorder info, replay trails, replay cursors.
 * Call from gameRenderPost() when Scenes.scene === EVAL_SCENE_INDEX.
 */
/**
 * Draw screen-space fluid particles (emitted from moving physics objects, advected by velocity grid).
 */
function renderFluidParticles() {
    if (fluidParticles.length === 0) return;
    const ctx = LJS.mainContext;
    if (!ctx) return;
    ctx.save();
    for (const p of fluidParticles) {
        const alpha = Math.min(1, p.life / Math.max(0.01, p.lifeMax));
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = LJS.hsl(0.55, 0.6, 0.7).toString();
        ctx.beginPath();
        ctx.arc(p.x, p.y, FLUID_PARTICLE_RADIUS, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

/** Draw playhead-trigger burst particles (warm glow when playhead hits a value). */
function renderTriggerBurstParticles() {
    if (triggerBurstParticles.length === 0) return;
    const ctx = LJS.mainContext;
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const p of triggerBurstParticles) {
        const alpha = (p.life / Math.max(0.01, p.lifeMax)) * 0.9;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = LJS.hsl(0.12, 0.7, 0.85).toString();
        ctx.beginPath();
        ctx.arc(p.x, p.y, TRIGGER_BURST_PARTICLE_RADIUS, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

/** Duration (ms) to show prism impulse arrows. */
const PRISM_IMPULSE_ARROW_DURATION_MS = 1000;
/** World-space length of the impulse arrow shaft. */
const PRISM_IMPULSE_ARROW_LENGTH = 2.5;
/** World-space size of arrowhead. */
const PRISM_IMPULSE_ARROW_HEAD_SIZE = 0.5;
/** Arrow line width in world units. */
const PRISM_IMPULSE_ARROW_WIDTH = 0.12;

function renderPrismImpulseArrows() {
    if (!w || !w.prismImpulseArrows || w.prismImpulseArrows.length === 0) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    // Scale duration by 1/gameSpeed so arrows last ~1 game second regardless of speed
    const durationMs = PRISM_IMPULSE_ARROW_DURATION_MS / Math.max(0.01, gameSpeed);
    const { drawLine, rgb } = LJS;
    const lineWidth = PRISM_IMPULSE_ARROW_WIDTH;
    const shaftLen = PRISM_IMPULSE_ARROW_LENGTH;
    const headSize = PRISM_IMPULSE_ARROW_HEAD_SIZE;
    const headAngle = Math.PI * 0.75; // angle from shaft to each head wing
    for (let i = w.prismImpulseArrows.length - 1; i >= 0; i--) {
        const entry = w.prismImpulseArrows[i];
        const age = now - entry.spawnTime;
        if (age >= durationMs) {
            w.prismImpulseArrows.splice(i, 1);
            continue;
        }
        const len = Math.sqrt(entry.dir.x * entry.dir.x + entry.dir.y * entry.dir.y);
        if (len < 1e-6) continue;
        const nx = entry.dir.x / len;
        const ny = entry.dir.y / len;
        const tip = vec2(entry.pos.x + nx * shaftLen, entry.pos.y + ny * shaftLen);
        const alpha = 1 - age / durationMs;
        const color = rgb(1, 0.85, 0.2, alpha);
        drawLine(entry.pos, tip, lineWidth, color);
        const backX = -nx * headSize;
        const backY = -ny * headSize;
        const cosA = Math.cos(headAngle);
        const sinA = Math.sin(headAngle);
        const leftX = backX * cosA - backY * sinA + tip.x;
        const leftY = backX * sinA + backY * cosA + tip.y;
        const rightX = backX * cosA + backY * sinA + tip.x;
        const rightY = -backX * sinA + backY * cosA + tip.y;
        drawLine(tip, vec2(leftX, leftY), lineWidth * 1.2, color);
        drawLine(tip, vec2(rightX, rightY), lineWidth * 1.2, color);
    }
}

const BRUSH_SAMPLE_DIST = 0.07;
/** When the cursor jumps farther than BRUSH_SAMPLE_DIST, insert samples this often along the chord (fast moves). */
const BRUSH_INTERP_STEP = 0.032;
/** World-units per second for particles traveling along stroke polyline (beginning → end, looping). */
const PAINT_FLOW_SPEED_WORLD = 2.4;
/** Fewer trail samples along each flow head (was 5 — canvas fill per sample, every frame per stroke). */
const PAINT_FLOW_TRAIL_OFFSETS_WORLD = [0, 0.38, 0.78];
/** Raster bake: pixels per world unit (capped so large doodles stay bounded). */
const PAINT_BAKE_PX_PER_WORLD = 80;
const PAINT_BAKE_MAX_PIXEL_DIM = 2048;
const PAINT_BAKE_PAD_WORLD = 0.6;
const PAINT_LINE_WIDTH_BASE = 0.14;
const PAINT_HIT_DIST_WORLD = 0.52;

function getBrushWidthWorld(sizeMul) {
    const m = typeof sizeMul === 'number' && sizeMul > 0 ? sizeMul : 1;
    return PAINT_LINE_WIDTH_BASE * m;
}

function eraserTangentAngles(path) {
    const n = path.length;
    const angles = new Array(n);
    for (let i = 0; i < n; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(n - 1, i + 1);
        const dx = path[i1].x - path[i0].x;
        const dy = path[i1].y - path[i0].y;
        angles[i] = Math.atan2(dy, dx);
    }
    return angles;
}

function pointHitByEraser(px, py, eraserPath, tangents, mode, sizeMul) {
    const rw = getBrushWidthWorld(sizeMul);
    for (let i = 0; i < eraserPath.length; i++) {
        const ex = eraserPath[i].x;
        const ey = eraserPath[i].y;
        if (mode === 'hard') {
            if (Math.hypot(px - ex, py - ey) <= rw * 0.62) return true;
        } else if (mode === 'oval') {
            const a = rw * 0.78;
            const b = rw * 0.32;
            const ang = tangents[i] + Math.PI / 4;
            const dx = px - ex;
            const dy = py - ey;
            const ca = Math.cos(-ang);
            const sa = Math.sin(-ang);
            const xl = dx * ca - dy * sa;
            const yl = dx * sa + dy * ca;
            if ((xl * xl) / (a * a) + (yl * yl) / (b * b) <= 1) return true;
        } else {
            // soft, mypaint-*: generous circular hit radius (matches their soft/wide falloff)
            if (Math.hypot(px - ex, py - ey) <= rw * 0.98) return true;
        }
    }
    return false;
}

function applyPaintErasePathToLayer(layer, eraserPathLocal, mode, sizeMul) {
    if (!layer || !eraserPathLocal || eraserPathLocal.length < 1) return;
    const tangents = eraserTangentAngles(eraserPathLocal);
    const newStrokes = [];
    for (const stroke of layer.strokes || []) {
        const pts = stroke.points || [];
        if (pts.length < 2) continue;
        let run = [];
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const hit = pointHitByEraser(p.x, p.y, eraserPathLocal, tangents, mode, sizeMul);
            if (hit) {
                if (run.length >= 2) newStrokes.push(cloneStrokeForUndo({ ...stroke, points: run.slice() }));
                run = [];
            } else {
                run.push({ x: p.x, y: p.y });
            }
        }
        if (run.length >= 2) newStrokes.push(cloneStrokeForUndo({ ...stroke, points: run }));
    }
    layer.strokes = newStrokes;
    invalidatePaintLayerBake(layer);
}
const LAYER_ROW_DOUBLE_CLICK_MS = 420;
const PAINT_LAYER_PANEL_DRAG_THRESHOLD_PX = 7;
const LAYERS_PANEL_DRAG_HANDLE_W = 18;

function drawLayersPanelDragHandle(ctx, handleRect, rowInnerH) {
    ctx.fillStyle = 'rgba(0.22,0.24,0.28,0.9)';
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.fillRect(handleRect.left, handleRect.top, handleRect.width, handleRect.height);
    ctx.strokeRect(handleRect.left + 0.5, handleRect.top + 0.5, handleRect.width - 1, handleRect.height - 1);
    ctx.fillStyle = 'rgba(200,205,215,0.85)';
    ctx.textAlign = 'center';
    ctx.font = '13px sans-serif';
    ctx.fillText('⋮', handleRect.left + handleRect.width / 2, handleRect.top + rowInnerH / 2);
    ctx.textAlign = 'left';
}

function buildPaintLayerDisplayRows() {
    ensurePaintLayersHydrated();
    const n = paintLayers.length;
    const k = Math.max(0, Math.min(firstPaintLayerAbovePhysics, n));
    const rows = [];
    for (let li = n - 1; li >= k; li--) rows.push({ kind: 'layer', layer: paintLayers[li] });
    rows.push({ kind: 'world' });
    for (let li = k - 1; li >= 0; li--) rows.push({ kind: 'layer', layer: paintLayers[li] });
    return rows;
}

function applyPaintLayerDisplayRows(rows) {
    const wi = rows.findIndex(r => r.kind === 'world');
    if (wi < 0) return;
    const above = rows.slice(0, wi).filter(r => r.kind === 'layer').map(r => r.layer);
    const below = rows.slice(wi + 1).filter(r => r.kind === 'layer').map(r => r.layer);
    const kNew = below.length;
    const newLayers = [];
    for (let i = below.length - 1; i >= 0; i--) newLayers.push(below[i]);
    for (let i = above.length - 1; i >= 0; i--) newLayers.push(above[i]);
    const refActive = paintLayers[activePaintLayerIndex];
    const refBrushLayer = brushStrokeActive ? paintLayers[brushStrokeActive.layerIndex] : null;
    paintLayers = newLayers;
    firstPaintLayerAbovePhysics = kNew;
    activePaintLayerIndex = Math.max(0, paintLayers.indexOf(refActive));
    if (brushStrokeActive && refBrushLayer) brushStrokeActive.layerIndex = Math.max(0, paintLayers.indexOf(refBrushLayer));
    ensurePaintLayersHydrated();
}

/**
 * Layers panel: drag-and-drop reorder (grab ⋮⋮ handle). Call from gameUpdate each frame when Eval World is active.
 */
export function tickPaintLayersPanelInput(screenX, screenY, mousePressed0, mouseReleased0, mouseDown0) {
    if (!layersMenuOpen) {
        paintLayerRowDrag = null;
        paintLayerDragInsertBefore = null;
        paintWorldDividerDrag = null;
        paintWorldDividerSlot = null;
        return;
    }
    const L = layersPanelLayout;
    if (!L || typeof L.listAreaTop !== 'number' || typeof L.rowHeight !== 'number') return;
    const rowH = L.rowHeight;
    const top = L.listAreaTop;
    const n = paintLayers.length;

    if (mouseReleased0) {
        if (paintWorldDividerDrag?.phase === 'dragging') {
            let ins = Math.floor((screenY - top) / rowH + 0.35);
            ins = Math.max(0, Math.min(ins, n));
            firstPaintLayerAbovePhysics = n - ins;
            ensurePaintLayersHydrated();
        } else if (paintLayerRowDrag?.phase === 'dragging' && paintLayerRowDrag.layer) {
            let rows = buildPaintLayerDisplayRows();
            const fromIdx = rows.findIndex(r => r.kind === 'layer' && r.layer === paintLayerRowDrag.layer);
            if (fromIdx >= 0) {
                rows.splice(fromIdx, 1);
                let ins = Math.floor((screenY - top) / rowH + 0.35);
                ins = Math.max(0, Math.min(ins, rows.length));
                rows.splice(ins, 0, { kind: 'layer', layer: paintLayerRowDrag.layer });
                applyPaintLayerDisplayRows(rows);
            }
        }
        paintLayerRowDrag = null;
        paintLayerDragInsertBefore = null;
        paintWorldDividerDrag = null;
        paintWorldDividerSlot = null;
        return;
    }

    if (mouseDown0 && paintWorldDividerDrag?.phase === 'pending') {
        const d = Math.hypot(screenX - paintWorldDividerDrag.sx, screenY - paintWorldDividerDrag.sy);
        if (d >= PAINT_LAYER_PANEL_DRAG_THRESHOLD_PX) paintWorldDividerDrag = { phase: 'dragging' };
    }
    if (mouseDown0 && paintLayerRowDrag?.phase === 'pending') {
        const d = Math.hypot(screenX - paintLayerRowDrag.sx, screenY - paintLayerRowDrag.sy);
        if (d >= PAINT_LAYER_PANEL_DRAG_THRESHOLD_PX) paintLayerRowDrag = { phase: 'dragging', layer: paintLayerRowDrag.layer };
    }

    if (paintWorldDividerDrag?.phase === 'dragging') {
        let ins = Math.floor((screenY - top) / rowH + 0.35);
        ins = Math.max(0, Math.min(ins, n));
        paintWorldDividerSlot = ins;
        paintLayerDragInsertBefore = null;
    } else if (paintLayerRowDrag?.phase === 'dragging') {
        let rows = buildPaintLayerDisplayRows();
        const fromIdx = rows.findIndex(r => r.kind === 'layer' && r.layer === paintLayerRowDrag.layer);
        if (fromIdx >= 0) rows.splice(fromIdx, 1);
        let ins = Math.floor((screenY - top) / rowH + 0.35);
        ins = Math.max(0, Math.min(ins, rows.length));
        paintLayerDragInsertBefore = ins;
        paintWorldDividerSlot = null;
    } else {
        paintLayerDragInsertBefore = null;
        paintWorldDividerSlot = null;
    }
}

function resetPaintLayersToDefault() {
    paintLayers = [{ name: 'Layer 1', offset: { x: 0, y: 0 }, strokes: [] }];
    activePaintLayerIndex = 0;
    firstPaintLayerAbovePhysics = 0;
}

function ensurePaintLayersHydrated() {
    ensureMypaintBrushesLoading();
    if (!Array.isArray(paintLayers) || paintLayers.length === 0) resetPaintLayersToDefault();
    activePaintLayerIndex = Math.max(0, Math.min(activePaintLayerIndex, paintLayers.length - 1));
    firstPaintLayerAbovePhysics = Math.max(0, Math.min(firstPaintLayerAbovePhysics, paintLayers.length));
}

function countPaintStrokesInLayerRange(startLi, endEx) {
    ensurePaintLayersHydrated();
    let c = 0;
    for (let li = startLi; li < endEx; li++) {
        const layer = paintLayers[li];
        c += (layer?.strokes || []).length;
    }
    return c;
}

function layerWorldToLocal(layer, wx, wy) {
    const ox = layer?.offset?.x ?? 0;
    const oy = layer?.offset?.y ?? 0;
    return { x: wx - ox, y: wy - oy };
}

function layerLocalToWorld(layer, lx, ly) {
    const ox = layer?.offset?.x ?? 0;
    const oy = layer?.offset?.y ?? 0;
    return { x: lx + ox, y: ly + oy };
}

function getBrushSampleAlpha() {
    const base = typeof brushParams.paintOpacity === 'number' ? brushParams.paintOpacity : 0.9;
    const clampedBase = Math.max(0.02, Math.min(1, base));
    const f = typeof brushPointerPressureFactor === 'number' ? brushPointerPressureFactor : 1;
    return Math.max(0.03, Math.min(1, clampedBase * f));
}

function ensureBrushPointerListener() {
    if (brushPointerListenerInstalled) return;
    const canvas = LJS.mainContext?.canvas;
    if (!canvas) return;
    brushPointerListenerInstalled = true;
    const syncPressure = (e) => {
        if (e && e.pointerType === 'pen' && typeof e.pressure === 'number' && e.pressure > 0)
            brushPointerPressureFactor = Math.min(1, Math.max(0.06, e.pressure));
        else
            brushPointerPressureFactor = 1;
    };
    canvas.addEventListener('pointermove', syncPressure, { passive: true });
    canvas.addEventListener('pointerdown', syncPressure, { passive: true });
}

export function isBrushStrokeActive() {
    return !!(brushStrokeActive && brushStrokeActive.points && brushStrokeActive.points.length > 0);
}

export function beginBrushStroke(worldPos) {
    ensurePaintLayersHydrated();
    if (!worldPos || !paintLayers[activePaintLayerIndex]) return;
    const layer = paintLayers[activePaintLayerIndex];
    const loc = layerWorldToLocal(layer, worldPos.x, worldPos.y);
    const a = getBrushSampleAlpha();
    const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const bm = normalizeBrushMode(paintBrushMode);
    brushStrokeActive = {
        layerIndex: activePaintLayerIndex,
        hue: pokeTrailHue,
        points: [{ x: loc.x, y: loc.y, a }],
        startedAtMs: nowMs,
        flowAnchorTotalTime: musicTiming.getTotalTime(),
        brushMode: bm,
        brushSizeMul: paintBrushSizeMul
    };
}

function appendInterpolatedBrushSamples(pts, x1, y1, a1, step) {
    const last = pts[pts.length - 1];
    if (!last) {
        pts.push({ x: x1, y: y1, a: a1 });
        return;
    }
    const x0 = last.x, y0 = last.y;
    const a0 = typeof last.a === 'number' ? last.a : a1;
    const dx = x1 - x0, dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) {
        last.a = (a0 + a1) * 0.5;
        return;
    }
    const nx = dx / dist, ny = dy / dist;
    let traveled = step;
    for (; traveled < dist; traveled += step) {
        const t = traveled / dist;
        pts.push({
            x: x0 + nx * traveled,
            y: y0 + ny * traveled,
            a: a0 + (a1 - a0) * t
        });
    }
    pts.push({ x: x1, y: y1, a: a1 });
}

function appendInterpolatedEraseSamples(pts, x1, y1, step) {
    const last = pts[pts.length - 1];
    if (!last) {
        pts.push({ x: x1, y: y1 });
        return;
    }
    const x0 = last.x, y0 = last.y;
    const dx = x1 - x0, dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) return;
    const nx = dx / dist, ny = dy / dist;
    let traveled = step;
    for (; traveled < dist; traveled += step) {
        pts.push({ x: x0 + nx * traveled, y: y0 + ny * traveled });
    }
    pts.push({ x: x1, y: y1 });
}

export function extendBrushStroke(worldPos) {
    if (!brushStrokeActive || !worldPos) return;
    const layer = paintLayers[brushStrokeActive.layerIndex];
    if (!layer) return;
    const loc = layerWorldToLocal(layer, worldPos.x, worldPos.y);
    const pts = brushStrokeActive.points;
    const last = pts[pts.length - 1];
    const a = getBrushSampleAlpha();
    if (last && Math.hypot(loc.x - last.x, loc.y - last.y) < BRUSH_SAMPLE_DIST) {
        last.a = (last.a + a) * 0.5;
        return;
    }
    appendInterpolatedBrushSamples(pts, loc.x, loc.y, a, BRUSH_INTERP_STEP);
}

export function finishBrushStroke(worldPos) {
    if (!brushStrokeActive) return;
    if (worldPos) extendBrushStroke(worldPos);
    const pts = brushStrokeActive.points;
    const layer = paintLayers[brushStrokeActive.layerIndex];
    const hue = brushStrokeActive.hue;
    const startMs = brushStrokeActive.startedAtMs ?? ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const bm = normalizeBrushMode(brushStrokeActive.brushMode);
    const bsz = typeof brushStrokeActive.brushSizeMul === 'number' && brushStrokeActive.brushSizeMul > 0
        ? brushStrokeActive.brushSizeMul
        : paintBrushSizeMul;
    const bsaRef = brushStrokeActive;
    teardownBrushStrokeLiveBake(bsaRef);
    brushStrokeActive = null;
    if (!layer || !pts || pts.length < 2) return;
    let sumA = 0;
    for (const p of pts) sumA += typeof p.a === 'number' ? p.a : getBrushSampleAlpha();
    const opacity = Math.max(0.04, Math.min(1, sumA / pts.length));
    const points = pts.map(p => ({ x: p.x, y: p.y }));
    const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const drawSec = Math.max(0.08, Math.min(120, (nowMs - startMs) / 1000));
    const stroke = {
        hue,
        opacity,
        points,
        drawDurationSec: drawSec,
        flowTimeAnchor: musicTiming.getTotalTime(),
        brushMode: bm,
        brushSizeMul: bsz
    };
    const layerIndex = paintLayers.indexOf(layer);
    layer.strokes.push(stroke);
    invalidatePaintLayerBake(layer);
    pushUndo({ type: 'paint-add-stroke', layerIndex, stroke });
}

export function beginPaintEraseStroke(worldPos) {
    ensurePaintLayersHydrated();
    if (!worldPos || !paintLayers[activePaintLayerIndex]) return;
    const layer = paintLayers[activePaintLayerIndex];
    const loc = layerWorldToLocal(layer, worldPos.x, worldPos.y);
    const bm = normalizeBrushMode(paintBrushMode);
    paintEraseStrokeActive = {
        layerIndex: activePaintLayerIndex,
        brushMode: bm,
        brushSizeMul: paintBrushSizeMul,
        points: [{ x: loc.x, y: loc.y }]
    };
}

export function extendPaintEraseStroke(worldPos) {
    if (!paintEraseStrokeActive || !worldPos) return;
    const layer = paintLayers[paintEraseStrokeActive.layerIndex];
    if (!layer) return;
    const loc = layerWorldToLocal(layer, worldPos.x, worldPos.y);
    const pts = paintEraseStrokeActive.points;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(loc.x - last.x, loc.y - last.y) < BRUSH_SAMPLE_DIST) return;
    appendInterpolatedEraseSamples(pts, loc.x, loc.y, BRUSH_INTERP_STEP);
}

export function finishPaintEraseStroke(worldPos) {
    if (!paintEraseStrokeActive) return;
    if (worldPos) extendPaintEraseStroke(worldPos);
    const pts = paintEraseStrokeActive.points;
    const layerIndex = paintEraseStrokeActive.layerIndex;
    const mode = normalizeBrushMode(paintEraseStrokeActive.brushMode);
    const sizeMul = typeof paintEraseStrokeActive.brushSizeMul === 'number' && paintEraseStrokeActive.brushSizeMul > 0
        ? paintEraseStrokeActive.brushSizeMul
        : 1;
    paintEraseStrokeActive = null;
    if (!pts || pts.length < 1) return;
    const L = paintLayers[layerIndex];
    if (!L) return;
    const before = cloneStrokeListForUndo(L.strokes);
    applyPaintErasePathToLayer(L, pts, mode, sizeMul);
    pushUndo({ type: 'paint-replace-strokes', layerIndex, before });
}

export function isPaintEraseStrokeActive() {
    return !!(paintEraseStrokeActive && paintEraseStrokeActive.points && paintEraseStrokeActive.points.length > 0);
}

export function serializePaintLayersForSnapshot() {
    ensurePaintLayersHydrated();
    return paintLayers.map((L, i) => ({
        name: typeof L.name === 'string' ? L.name : `Layer ${i + 1}`,
        offset: { x: L.offset?.x ?? 0, y: L.offset?.y ?? 0 },
        strokes: (L.strokes || []).map(s => {
            const entry = {
                hue: typeof s.hue === 'number' ? s.hue : 0,
                opacity: typeof s.opacity === 'number' ? s.opacity : 0.9,
                points: (s.points || []).map(p => ({
                    x: typeof p.x === 'number' ? p.x : 0,
                    y: typeof p.y === 'number' ? p.y : 0
                }))
            };
            if (typeof s.drawDurationSec === 'number') entry.drawDurationSec = s.drawDurationSec;
            if (typeof s.flowTimeAnchor === 'number') entry.flowTimeAnchor = s.flowTimeAnchor;
            if (PAINT_BRUSH_MODES.includes(s.brushMode)) entry.brushMode = s.brushMode;
            if (typeof s.brushSizeMul === 'number') entry.brushSizeMul = s.brushSizeMul;
            return entry;
        })
    }));
}

function loadPaintLayersFromSnapshot(data) {
    if (!Array.isArray(data) || data.length === 0) {
        resetPaintLayersToDefault();
        return;
    }
    paintLayers = data.map((L, i) => {
        const strokesIn = Array.isArray(L.strokes) ? L.strokes : [];
        const strokes = strokesIn.map(s => {
            const st = {
                hue: typeof s.hue === 'number' ? s.hue : 0,
                opacity: typeof s.opacity === 'number' ? Math.max(0, Math.min(1, s.opacity)) : 0.9,
                points: Array.isArray(s.points)
                    ? s.points
                        .map(p => ({
                            x: typeof p.x === 'number' ? p.x : 0,
                            y: typeof p.y === 'number' ? p.y : 0
                        }))
                        .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
                    : []
            };
            if (typeof s.drawDurationSec === 'number') st.drawDurationSec = s.drawDurationSec;
            if (typeof s.flowTimeAnchor === 'number') st.flowTimeAnchor = s.flowTimeAnchor;
            if (PAINT_BRUSH_MODES.includes(s.brushMode)) st.brushMode = s.brushMode;
            if (typeof s.brushSizeMul === 'number' && s.brushSizeMul > 0) st.brushSizeMul = s.brushSizeMul;
            return st;
        }).filter(s => s.points.length >= 2);
        return {
            name: typeof L.name === 'string' ? L.name : `Layer ${i + 1}`,
            offset: {
                x: typeof L.offset?.x === 'number' ? L.offset.x : 0,
                y: typeof L.offset?.y === 'number' ? L.offset.y : 0
            },
            strokes
        };
    });
    activePaintLayerIndex = 0;
    invalidateAllPaintLayerBakes();
}

function paintSegmentDistanceWorld(layer, ax, ay, bx, by, px, py) {
    const wx1 = (layer.offset?.x ?? 0) + ax;
    const wy1 = (layer.offset?.y ?? 0) + ay;
    const wx2 = (layer.offset?.x ?? 0) + bx;
    const wy2 = (layer.offset?.y ?? 0) + by;
    return mouseRecorderSystem.pointToLineDistance(px, py, wx1, wy1, wx2, wy2);
}

function findNearestPaintStrokeHit(worldX, worldY, maxDist) {
    ensurePaintLayersHydrated();
    let best = null;
    let bestD = maxDist;
    for (let li = paintLayers.length - 1; li >= 0; li--) {
        const layer = paintLayers[li];
        const strokes = layer.strokes || [];
        for (const stroke of strokes) {
            const pts = stroke.points || [];
            for (let i = 0; i < pts.length - 1; i++) {
                const a = pts[i];
                const b = pts[i + 1];
                const d = paintSegmentDistanceWorld(layer, a.x, a.y, b.x, b.y, worldX, worldY);
                if (d < bestD) {
                    bestD = d;
                    best = { layerIndex: li, stroke };
                }
            }
        }
    }
    return best;
}

/** Erase one paint stroke under the cursor (topmost layer wins). */
export function erasePaintStrokeAtCursor(worldX, worldY) {
    ensurePaintLayersHydrated();
    const hit = findNearestPaintStrokeHit(worldX, worldY, PAINT_HIT_DIST_WORLD);
    if (!hit) return false;
    const L = paintLayers[hit.layerIndex];
    const idx = L.strokes.indexOf(hit.stroke);
    if (idx < 0) return false;
    const removed = L.strokes.splice(idx, 1)[0];
    invalidatePaintLayerBake(L);
    pushUndo({ type: 'paint-remove-stroke', layerIndex: hit.layerIndex, stroke: removed, index: idx });
    return true;
}

function cloneStrokeForUndo(s) {
    if (!s) return null;
    const o = {
        hue: typeof s.hue === 'number' ? s.hue : 0,
        opacity: typeof s.opacity === 'number' ? s.opacity : 0.9,
        points: (s.points || []).map(p => ({ x: p.x, y: p.y }))
    };
    if (typeof s.drawDurationSec === 'number') o.drawDurationSec = s.drawDurationSec;
    if (typeof s.flowTimeAnchor === 'number') o.flowTimeAnchor = s.flowTimeAnchor;
    if (PAINT_BRUSH_MODES.includes(s.brushMode)) o.brushMode = s.brushMode;
    if (typeof s.brushSizeMul === 'number') o.brushSizeMul = s.brushSizeMul;
    return o;
}

function cloneStrokeListForUndo(strokes) {
    return (strokes || []).map(cloneStrokeForUndo).filter(Boolean);
}

function clonePaintLayerForUndo(L) {
    if (!L) return null;
    return {
        name: typeof L.name === 'string' ? L.name : 'Layer',
        offset: { x: L.offset?.x ?? 0, y: L.offset?.y ?? 0 },
        strokes: cloneStrokeListForUndo(L.strokes)
    };
}

function strokePolylineLength(pts) {
    if (!pts || pts.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        total += Math.hypot(dx, dy);
    }
    return total;
}

/** Point on polyline in layer-local space at arc distance from start [0, total]. */
function strokePointAtArcDistanceLocal(pts, distFromStart) {
    if (!pts || pts.length < 2) return null;
    let remain = Math.max(0, distFromStart);
    for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i].x;
        const ay = pts[i].y;
        const bx = pts[i + 1].x;
        const by = pts[i + 1].y;
        const dx = bx - ax;
        const dy = by - ay;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 1e-8) continue;
        if (remain <= segLen) {
            const t = remain / segLen;
            return { x: ax + t * dx, y: ay + t * dy };
        }
        remain -= segLen;
    }
    const last = pts[pts.length - 1];
    return { x: last.x, y: last.y };
}

function teardownLayerRenameInput() {
    if (layerRenameInputEl) {
        layerRenameInputEl.remove();
        layerRenameInputEl = null;
    }
}

function screenRectToClientViewport(left, top, width, height) {
    const canvas = LJS.mainContext?.canvas;
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    if (!canvas || cw <= 0 || ch <= 0) return { left, top, width, height };
    const br = canvas.getBoundingClientRect();
    return {
        left: br.left + (left / cw) * br.width,
        top: br.top + (top / ch) * br.height,
        width: Math.max(1, (width / cw) * br.width),
        height: Math.max(1, (height / ch) * br.height)
    };
}

function openLayerRenameAtIndex(layerIndex, nameRectScreen) {
    teardownLayerRenameInput();
    ensurePaintLayersHydrated();
    const L = paintLayers[layerIndex];
    if (!L || !nameRectScreen) return;
    const r = screenRectToClientViewport(nameRectScreen.left, nameRectScreen.top, nameRectScreen.width, nameRectScreen.height);
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = L.name || `Layer ${layerIndex + 1}`;
    inp.setAttribute('data-eval-layer-rename', '1');
    inp.dataset.evalLayerRename = '1';
    inp.style.position = 'fixed';
    inp.style.left = `${r.left}px`;
    inp.style.top = `${r.top}px`;
    inp.style.width = `${r.width}px`;
    inp.style.height = `${r.height}px`;
    inp.style.zIndex = '99999';
    inp.style.boxSizing = 'border-box';
    inp.style.fontSize = '12px';
    let committed = false;
    const commit = () => {
        if (committed) return;
        committed = true;
        const v = (inp.value || '').trim();
        if (v && paintLayers[layerIndex]) paintLayers[layerIndex].name = v.slice(0, 80);
        teardownLayerRenameInput();
    };
    const cancel = () => {
        if (committed) return;
        committed = true;
        teardownLayerRenameInput();
    };
    inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            commit();
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
        }
    });
    inp.addEventListener('blur', () => { commit(); });
    document.body.appendChild(inp);
    layerRenameInputEl = inp;
    queueMicrotask(() => {
        if (layerRenameInputEl === inp) {
            inp.focus();
            inp.select();
        }
    });
}

function teardownPortRenameInput() {
    if (portRenameInputEl) {
        portRenameInputEl.remove();
        portRenameInputEl = null;
    }
}

/**
 * Open a floating text input anchored to a LogicalInObject/LogicalOutObject's world position to
 * rename it. This works anywhere — a port is just a named object, not something tied to a
 * separate "editing a module" mode — its name is the interface entry it represents.
 */
export function openPortRenameInput(portObj) {
    if (!portObj || (portObj.type !== 'in' && portObj.type !== 'out')) return;
    teardownPortRenameInput();
    const scr = LJS.worldToScreen(portObj.pos);
    const boxW = 90, boxH = 22;
    const r = screenRectToClientViewport(scr.x - boxW / 2, scr.y - boxH / 2, boxW, boxH);
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = portObj.paramName || '';
    inp.setAttribute('data-eval-port-rename', '1');
    inp.dataset.evalPortRename = '1';
    inp.style.position = 'fixed';
    inp.style.left = `${r.left}px`;
    inp.style.top = `${r.top}px`;
    inp.style.width = `${r.width}px`;
    inp.style.height = `${r.height}px`;
    inp.style.zIndex = '99999';
    inp.style.boxSizing = 'border-box';
    inp.style.fontSize = '12px';
    inp.style.textAlign = 'center';
    let committed = false;
    const commit = () => {
        if (committed) return;
        committed = true;
        portObj.setParamName(inp.value);
        teardownPortRenameInput();
    };
    const cancel = () => {
        if (committed) return;
        committed = true;
        teardownPortRenameInput();
    };
    inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    inp.addEventListener('blur', () => { commit(); });
    document.body.appendChild(inp);
    portRenameInputEl = inp;
    queueMicrotask(() => {
        if (portRenameInputEl === inp) {
            inp.focus();
            inp.select();
        }
    });
}

function getPaintFlowEffectStrength() {
    const s = typeof brushParams.flowEffectStrength === 'number' ? brushParams.flowEffectStrength : 1;
    return Math.max(0, Math.min(5, s));
}

function getPaintFlowTimeMode() {
    const m = brushParams.paintFlowTime;
    if (m === 'bar' || m === 'stroke' || m === 'world') return m;
    return 'bar';
}

/**
 * Two head positions (arc length along stroke) for the dual-pulse effect.
 * @param {boolean} isPreview - in-flight brush stroke (stroke timing uses bar until committed)
 */
function getPaintFlowHeadDistances(pathLen, flowId, paintPulseTime, mode, stroke, isPreview) {
    const barDur = Math.max(0.01, musicTiming.getBarDuration());
    const barT = musicTiming.getCurrentBarTime();
    const totalT = musicTiming.getTotalTime();
    const desync = (flowId % 19) * 0.019;

    const barPair = () => {
        const p = (barT / barDur + desync) % 1;
        return [p * pathLen, ((p + 0.5) % 1) * pathLen];
    };

    if (mode === 'bar') return barPair();
    if (mode === 'world') {
        const travel = paintPulseTime * PAINT_FLOW_SPEED_WORLD + flowId * 0.91;
        return [
            ((travel % pathLen) + pathLen) % pathLen,
            (((travel + pathLen * 0.5) % pathLen) + pathLen) % pathLen
        ];
    }
    // stroke: loop period = draw duration; phase anchored when stroke was finished
    if (isPreview) return barPair();
    const hasMeta = typeof stroke.drawDurationSec === 'number' && typeof stroke.flowTimeAnchor === 'number';
    if (!hasMeta) return barPair();
    const period = Math.max(0.08, Math.min(120, stroke.drawDurationSec));
    const anchor = stroke.flowTimeAnchor;
    const phase = ((totalT - anchor) % period + period) % period / period;
    const p = (phase + desync) % 1;
    return [p * pathLen, ((p + 0.5) % 1) * pathLen];
}

function renderPaintFlowForStroke(ctx, layer, stroke, flowId, paintPulseTime, strength, isPreview) {
    const pts = stroke.points;
    if (!pts || pts.length < 2) return;
    const ox = layer.offset?.x ?? 0;
    const oy = layer.offset?.y ?? 0;
    const pathLen = strokePolylineLength(pts);
    if (pathLen < 0.04) return;
    const hue = typeof stroke.hue === 'number' ? stroke.hue : 0;
    const mode = getPaintFlowTimeMode();
    const headDists = getPaintFlowHeadDistances(pathLen, flowId, paintPulseTime, mode, stroke, isPreview);
    const sizeScale = 0.72 + 0.28 * strength;
    for (const headDist of headDists) {
        for (let ti = 0; ti < PAINT_FLOW_TRAIL_OFFSETS_WORLD.length; ti++) {
            const back = PAINT_FLOW_TRAIL_OFFSETS_WORLD[ti];
            const d = Math.max(0, headDist - back);
            const loc = strokePointAtArcDistanceLocal(pts, d);
            if (!loc) continue;
            const world = vec2(loc.x + ox, loc.y + oy);
            const scr = LJS.worldToScreen(world);
            const baseAlpha = (1 - ti * 0.17) * 0.92;
            const alpha = Math.min(1, Math.max(0, baseAlpha * strength));
            if (alpha < 0.02) continue;
            const brushMul = typeof stroke.brushSizeMul === 'number' && stroke.brushSizeMul > 0 ? stroke.brushSizeMul : 1;
            const baseRad = ti === 0 ? 2.6 : 1.35 + (1 - ti * 0.12) * 0.5;
            const rad = baseRad * sizeScale * (0.55 + 0.45 * Math.sqrt(brushMul));
            const c = LJS.hsl(hue, 0.72, 0.58, alpha);
            ctx.globalAlpha = alpha;
            ctx.fillStyle = c.toString();
            ctx.beginPath();
            ctx.arc(scr.x, scr.y, rad, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

function renderPaintFlowAlongStrokesRange(startLi, endEx, paintPulseTime, startFlowId) {
    ensurePaintLayersHydrated();
    const strength = getPaintFlowEffectStrength();
    if (strength <= 0) return startFlowId;
    const ctx = LJS.mainContext;
    if (!ctx) return startFlowId;
    ctx.save();
    let flowId = startFlowId;
    for (let li = Math.max(0, startLi); li < endEx; li++) {
        const layer = paintLayers[li];
        if (!layer) continue;
        for (const stroke of layer.strokes || []) {
            renderPaintFlowForStroke(ctx, layer, stroke, flowId++, paintPulseTime, strength, false);
        }
    }
    // In-progress brush: no flow preview here (long paths made canvas work scale with stroke length).
    ctx.restore();
    return flowId;
}

/**
 * One stamp per polyline vertex (not per segment with many sub-stamps). Interpolation keeps spacing
 * under brush diameter so circles overlap; avoids O(segments x passes x stamps) draw calls each frame.
 */
/**
 * Real .myb brush shape for one dab, normalized so radiusMul === 1 at full pressure — our own size
 * slider (brushSizeMul) stays the primary size control; the brush only contributes how radius responds
 * to lighter pressure, edge hardness, and a fixed per-preset opacity ceiling.
 *
 * Opacity is evaluated at pressure=1 (not the live pressureLike) rather than re-run through the .myb
 * curve each dab: mypaint's opacity curves are additive on top of base_value (e.g. charcoal's is
 * base 0.4 + up to 0.4 more from its pressure curve), tuned for real stylus pressure sweeping 0..1.
 * Our synthetic "pressure" (mouse users have none, so it's a near-constant ~0.9 from getBrushSampleAlpha)
 * sits near the curve's high end, which washed low-opacity presets like charcoal up toward ~0.8 —
 * defeating the transparency that's supposed to distinguish them. Using the brush's fixed full-press
 * opacity as a ceiling, multiplied by our own live per-vertex alpha for the actual pressure response,
 * keeps each preset's designed transparency visible.
 */
function getMypaintDabParams(brush, pressureLike) {
    const p = Math.max(0, Math.min(1, pressureLike));
    const rFull = brush.getRadius({ pressure: 1 });
    const rNow = brush.getRadius({ pressure: p });
    const radiusMul = rFull > 1e-6 ? Math.max(0.15, rNow / rFull) : 1;
    const opacity = brush.getOpacity({ pressure: 1 });
    const hardness = Math.max(0, Math.min(1, brush.getHardness()));
    return { radiusMul, opacity, hardness };
}

function drawPaintStrokeSegments(layer, stroke, pulsePhase) {
    const pts = stroke.points || [];
    if (pts.length < 2) return;
    const ox = layer.offset?.x ?? 0;
    const oy = layer.offset?.y ?? 0;
    const hue = typeof stroke.hue === 'number' ? stroke.hue : 0;
    const baseOp = typeof stroke.opacity === 'number' ? stroke.opacity : 0.9;
    const mode = normalizeBrushMode(stroke.brushMode);
    const sizeMul = typeof stroke.brushSizeMul === 'number' && stroke.brushSizeMul > 0 ? stroke.brushSizeMul : 1;
    const n = pts.length;

    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const wpos = vec2(p.x + ox, p.y + oy);
        const pa = typeof p.a === 'number' ? p.a : baseOp;
        const pulse = 0.88 + 0.12 * Math.sin(pulsePhase * 2.8 + i * 0.65 + hue * 6.28);
        const alpha = Math.max(0.04, Math.min(1, pa * pulse));
        const wP = (0.94 + 0.06 * Math.sin(pulsePhase * 2.2 + i * 0.4)) * sizeMul;
        const baseW = PAINT_LINE_WIDTH_BASE * wP;

        if (mode === 'hard') {
            LJS.drawCircle(wpos, baseW, hsl(hue, 1, 0.68, alpha));
            continue;
        }
        if (mode === 'soft') {
            LJS.drawCircle(wpos, baseW * 1.26, hsl(hue, 1, 0.65, alpha * 0.3));
            LJS.drawCircle(wpos, baseW * 0.64, hsl(hue, 1, 0.72, alpha * 0.9));
            continue;
        }
        if (MYPAINT_MODES.includes(mode)) {
            const brush = getMypaintBrushForMode(mode);
            if (!brush) {
                LJS.drawCircle(wpos, baseW, hsl(hue, 1, 0.68, alpha));
                continue;
            }
            const { radiusMul, opacity, hardness } = getMypaintDabParams(brush, pa);
            const rad = baseW * radiusMul;
            const a2 = Math.max(0.02, Math.min(1, alpha * opacity));
            const softness = 1 - hardness;
            if (softness < 0.08) {
                LJS.drawCircle(wpos, rad, hsl(hue, 1, 0.68, a2));
            } else {
                LJS.drawCircle(wpos, rad * (1 + softness * 0.7), hsl(hue, 1, 0.65, a2 * (0.15 + 0.35 * softness)));
                LJS.drawCircle(wpos, rad * (1 - softness * 0.35), hsl(hue, 1, 0.72, a2 * (1 - 0.3 * softness)));
            }
            continue;
        }
        let tang;
        if (i === 0) {
            tang = Math.atan2(pts[1].y - p.y, pts[1].x - p.x);
        } else if (i === n - 1) {
            tang = Math.atan2(p.y - pts[n - 2].y, p.x - pts[n - 2].x);
        } else {
            tang = Math.atan2(pts[i + 1].y - pts[i - 1].y, pts[i + 1].x - pts[i - 1].x);
        }
        const ellAng = tang + Math.PI / 4;
        const diamMinor = Math.max(baseW * 0.55, 0.018);
        const diamMajor = Math.max(baseW * 1.5, 0.028);
        LJS.drawEllipse(wpos, vec2(diamMajor, diamMinor), hsl(hue, 1, 0.68, alpha), ellAng);
    }
}

function paintLayerBakeSupported() {
    return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function invalidatePaintLayerBake(layer) {
    if (layer?.paintBake) layer.paintBake.dirty = true;
}

function invalidateAllPaintLayerBakes() {
    ensurePaintLayersHydrated();
    for (const L of paintLayers) invalidatePaintLayerBake(L);
}

function teardownPaintLayerBake(layer) {
    const pk = layer?.paintBake;
    if (!pk) return;
    try {
        if (pk.textureInfo) pk.textureInfo.destroyWebGLTexture();
    } catch (_) { /* ignore */ }
    layer.paintBake = null;
}

function computePaintLayerLocalBounds(layer) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let any = false;
    for (const st of layer.strokes || []) {
        const mul = typeof st.brushSizeMul === 'number' ? st.brushSizeMul : 1;
        const padR = PAINT_LINE_WIDTH_BASE * mul * 1.55;
        for (const p of st.points || []) {
            any = true;
            minX = Math.min(minX, p.x - padR);
            minY = Math.min(minY, p.y - padR);
            maxX = Math.max(maxX, p.x + padR);
            maxY = Math.max(maxY, p.y + padR);
        }
    }
    if (!any) return null;
    const p = PAINT_BAKE_PAD_WORLD;
    return { minX: minX - p, minY: minY - p, maxX: maxX + p, maxY: maxY + p };
}

/** strokeLike: { hue, opacity, brushMode, brushSizeMul } — layer-local points. */
function rasterizePaintStrokeVertexToCanvas2d(ctx, pts, i, strokeLike, pulsePhase, minX, minY, worldW, worldH, pixW, pixH) {
    const n = pts.length;
    const hue = typeof strokeLike.hue === 'number' ? strokeLike.hue : 0;
    const baseOp = typeof strokeLike.opacity === 'number' ? strokeLike.opacity : 0.9;
    const mode = normalizeBrushMode(strokeLike.brushMode);
    const sizeMul = typeof strokeLike.brushSizeMul === 'number' && strokeLike.brushSizeMul > 0 ? strokeLike.brushSizeMul : 1;
    const sx = pixW / worldW;
    const sy = pixH / worldH;
    const scaleU = Math.min(sx, sy);
    const toCx = (lx) => (lx - minX) * sx;
    const toCy = (ly) => pixH - (ly - minY) * sy;

    const p = pts[i];
    const pa = typeof p.a === 'number' ? p.a : baseOp;
    const pulse = 0.88 + 0.12 * Math.sin(pulsePhase * 2.8 + i * 0.65 + hue * 6.28);
    const alpha = Math.max(0.04, Math.min(1, pa * pulse));
    const wP = (0.94 + 0.06 * Math.sin(pulsePhase * 2.2 + i * 0.4)) * sizeMul;
    const baseW = PAINT_LINE_WIDTH_BASE * wP;
    const cx = toCx(p.x);
    const cy = toCy(p.y);
    const rPx = (baseW * 0.5) * scaleU;

    if (mode === 'hard') {
        ctx.fillStyle = hsl(hue, 1, 0.68, alpha).toString();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, rPx), 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    if (mode === 'soft') {
        ctx.fillStyle = hsl(hue, 1, 0.65, alpha * 0.3).toString();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, rPx * 1.26), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = hsl(hue, 1, 0.72, alpha * 0.9).toString();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, rPx * 0.64), 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    if (MYPAINT_MODES.includes(mode)) {
        const brush = getMypaintBrushForMode(mode);
        if (!brush) {
            ctx.fillStyle = hsl(hue, 1, 0.68, alpha).toString();
            ctx.beginPath();
            ctx.arc(cx, cy, Math.max(0.5, rPx), 0, Math.PI * 2);
            ctx.fill();
            return;
        }
        const { radiusMul, opacity, hardness } = getMypaintDabParams(brush, pa);
        const rad = Math.max(0.5, rPx * radiusMul);
        const a2 = Math.max(0.02, Math.min(1, alpha * opacity));
        const core = hsl(hue, 1, 0.68, a2).toString();
        const edge = hsl(hue, 1, 0.68, 0).toString();
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        grad.addColorStop(0, core);
        grad.addColorStop(Math.max(0.02, Math.min(0.98, hardness)), core);
        grad.addColorStop(1, edge);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    let tang;
    if (i === 0) {
        tang = Math.atan2(pts[1].y - p.y, pts[1].x - p.x);
    } else if (i === n - 1) {
        tang = Math.atan2(p.y - pts[n - 2].y, p.x - pts[n - 2].x);
    } else {
        tang = Math.atan2(pts[i + 1].y - pts[i - 1].y, pts[i + 1].x - pts[i - 1].x);
    }
    const ellAng = tang + Math.PI / 4;
    const diamMinor = Math.max(baseW * 0.55, 0.018);
    const diamMajor = Math.max(baseW * 1.5, 0.028);
    const rx = (diamMajor * 0.5) * sx;
    const ry = (diamMinor * 0.5) * sy;
    ctx.fillStyle = hsl(hue, 1, 0.68, alpha).toString();
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), ellAng, 0, Math.PI * 2);
    ctx.fill();
}

/**
 * Same look as drawPaintStrokeSegments, but into a 2D canvas (layer-local coords, Y flipped to match screen).
 */
function rasterizePaintStrokeToCanvas2d(ctx, stroke, pulsePhase, minX, minY, worldW, worldH, pixW, pixH) {
    const pts = stroke.points || [];
    if (pts.length < 2) return;
    const strokeLike = {
        hue: stroke.hue,
        opacity: typeof stroke.opacity === 'number' ? stroke.opacity : 0.9,
        brushMode: stroke.brushMode,
        brushSizeMul: stroke.brushSizeMul
    };
    for (let i = 0; i < pts.length; i++) {
        rasterizePaintStrokeVertexToCanvas2d(ctx, pts, i, strokeLike, pulsePhase, minX, minY, worldW, worldH, pixW, pixH);
    }
}

function boundsForBrushPointList(pts, sizeMul, brushMode) {
    if (!pts || pts.length === 0) return null;
    const mul = typeof sizeMul === 'number' && sizeMul > 0 ? sizeMul : 1;
    let pad = PAINT_LINE_WIDTH_BASE * mul * 1.65;
    if (brushMode === 'soft') pad *= 1.32;
    if (brushMode === 'oval') pad *= 1.38;
    if (MYPAINT_MODES.includes(brushMode)) pad *= 1.32;
    pad += PAINT_BAKE_PAD_WORLD;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
        minX = Math.min(minX, p.x - pad);
        minY = Math.min(minY, p.y - pad);
        maxX = Math.max(maxX, p.x + pad);
        maxY = Math.max(maxY, p.y + pad);
    }
    return { minX, minY, maxX, maxY };
}

function teardownBrushStrokeLiveBake(bsa) {
    if (!bsa?.liveBake) return;
    try {
        if (bsa.liveBake.textureInfo) bsa.liveBake.textureInfo.destroyWebGLTexture();
    } catch (_) { /* ignore */ }
    bsa.liveBake = null;
}

/**
 * Rasterize in-progress brush to a texture: full redraw when bbox grows, otherwise only new vertices (cheap per frame).
 */
function syncBrushStrokeLiveBake(pulsePhase) {
    const bsa = brushStrokeActive;
    if (!bsa || !paintLayerBakeSupported()) return;
    const pts = bsa.points;
    if (pts.length < 2) {
        teardownBrushStrokeLiveBake(bsa);
        return;
    }
    const b = boundsForBrushPointList(pts, bsa.brushSizeMul, bsa.brushMode);
    if (!b) return;

    const strokeLike = {
        hue: bsa.hue,
        opacity: getBrushSampleAlpha(),
        brushMode: bsa.brushMode,
        brushSizeMul: bsa.brushSizeMul
    };

    const worldW = Math.max(0.04, b.maxX - b.minX);
    const worldH = Math.max(0.04, b.maxY - b.minY);
    let pixW = Math.ceil(worldW * PAINT_BAKE_PX_PER_WORLD);
    let pixH = Math.ceil(worldH * PAINT_BAKE_PX_PER_WORLD);
    const maxD = Math.max(pixW, pixH);
    if (maxD > PAINT_BAKE_MAX_PIXEL_DIM) {
        const s = PAINT_BAKE_MAX_PIXEL_DIM / maxD;
        pixW = Math.max(2, Math.ceil(pixW * s));
        pixH = Math.max(2, Math.ceil(pixH * s));
    }

    let lb = bsa.liveBake;
    const fullRebuild = !lb || !lb.textureInfo
        || b.minX < lb.bakeMinX - 1e-5
        || b.minY < lb.bakeMinY - 1e-5
        || b.maxX > lb.bakeMaxX + 1e-5
        || b.maxY > lb.bakeMaxY + 1e-5;

    if (fullRebuild) {
        if (lb?.textureInfo) {
            try {
                lb.textureInfo.destroyWebGLTexture();
            } catch (_) { /* ignore */ }
        }
        if (!lb) {
            lb = bsa.liveBake = { canvas: document.createElement('canvas') };
        }
        lb.canvas.width = pixW;
        lb.canvas.height = pixH;
        const ctx = lb.canvas.getContext('2d', { alpha: true });
        if (!ctx) {
            teardownBrushStrokeLiveBake(bsa);
            return;
        }
        ctx.clearRect(0, 0, pixW, pixH);
        for (let i = 0; i < pts.length; i++) {
            rasterizePaintStrokeVertexToCanvas2d(ctx, pts, i, strokeLike, pulsePhase, b.minX, b.minY, worldW, worldH, pixW, pixH);
        }
        try {
            lb.textureInfo = new LJS.TextureInfo(lb.canvas);
            lb.tileInfo = new LJS.TileInfo(vec2(0, 0), vec2(lb.canvas.width, lb.canvas.height), lb.textureInfo, 0, 0);
        } catch (_) {
            teardownBrushStrokeLiveBake(bsa);
            return;
        }
        lb.bakeMinX = b.minX;
        lb.bakeMinY = b.minY;
        lb.bakeMaxX = b.maxX;
        lb.bakeMaxY = b.maxY;
        lb.minX = b.minX;
        lb.minY = b.minY;
        lb.maxX = b.maxX;
        lb.maxY = b.maxY;
        lb.worldW = worldW;
        lb.worldH = worldH;
        lb.pixW = pixW;
        lb.pixH = pixH;
        lb.drawnCount = pts.length;
        return;
    }

    const ctx = lb.canvas.getContext('2d', { alpha: true });
    if (!ctx) {
        teardownBrushStrokeLiveBake(bsa);
        return;
    }
    for (let i = lb.drawnCount; i < pts.length; i++) {
        rasterizePaintStrokeVertexToCanvas2d(ctx, pts, i, strokeLike, pulsePhase, lb.bakeMinX, lb.bakeMinY, lb.worldW, lb.worldH, lb.pixW, lb.pixH);
    }
    lb.drawnCount = pts.length;
    try {
        lb.textureInfo.createWebGLTexture();
    } catch (_) { /* ignore */ }
}

function tryDrawBrushStrokeLiveBake(pulsePhase, startLi, endEx) {
    if (!brushStrokeActive || brushStrokeActive.points.length < 2) return false;
    const li = brushStrokeActive.layerIndex;
    if (li < startLi || li >= endEx) return false;
    if (!paintLayerBakeSupported()) return false;
    syncBrushStrokeLiveBake(pulsePhase);
    const lb = brushStrokeActive.liveBake;
    if (!lb?.tileInfo) return false;
    const layer = paintLayers[li];
    if (!layer) return false;
    const ox = layer.offset?.x ?? 0;
    const oy = layer.offset?.y ?? 0;
    const cx = (lb.minX + lb.maxX) * 0.5 + ox;
    const cy = (lb.minY + lb.maxY) * 0.5 + oy;
    LJS.drawTile(vec2(cx, cy), vec2(lb.worldW, lb.worldH), lb.tileInfo, LJS.WHITE);
    return true;
}

function rebuildPaintLayerBake(layer, pulsePhase) {
    if (!paintLayerBakeSupported()) return null;
    ensurePaintLayersHydrated();
    const strokes = layer.strokes || [];
    if (strokes.length === 0) {
        teardownPaintLayerBake(layer);
        return null;
    }
    const b = computePaintLayerLocalBounds(layer);
    if (!b) {
        teardownPaintLayerBake(layer);
        return null;
    }
    const worldW = Math.max(0.04, b.maxX - b.minX);
    const worldH = Math.max(0.04, b.maxY - b.minY);
    let pixW = Math.ceil(worldW * PAINT_BAKE_PX_PER_WORLD);
    let pixH = Math.ceil(worldH * PAINT_BAKE_PX_PER_WORLD);
    const maxD = Math.max(pixW, pixH);
    if (maxD > PAINT_BAKE_MAX_PIXEL_DIM) {
        const s = PAINT_BAKE_MAX_PIXEL_DIM / maxD;
        pixW = Math.max(2, Math.ceil(pixW * s));
        pixH = Math.max(2, Math.ceil(pixH * s));
    }
    let pk = layer.paintBake;
    if (!pk) {
        pk = { dirty: true, canvas: document.createElement('canvas') };
        layer.paintBake = pk;
    }
    if (pk.textureInfo) {
        try {
            pk.textureInfo.destroyWebGLTexture();
        } catch (_) { /* ignore */ }
        pk.textureInfo = null;
        pk.tileInfo = null;
    }

    const canvas = pk.canvas;
    canvas.width = pixW;
    canvas.height = pixH;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
        teardownPaintLayerBake(layer);
        return null;
    }
    ctx.clearRect(0, 0, pixW, pixH);

    for (const stroke of strokes) {
        rasterizePaintStrokeToCanvas2d(ctx, stroke, pulsePhase, b.minX, b.minY, worldW, worldH, pixW, pixH);
    }

    try {
        pk.textureInfo = new LJS.TextureInfo(canvas);
        pk.tileInfo = new LJS.TileInfo(vec2(0, 0), vec2(canvas.width, canvas.height), pk.textureInfo, 0, 0);
    } catch (_) {
        teardownPaintLayerBake(layer);
        return null;
    }
    pk.minX = b.minX;
    pk.minY = b.minY;
    pk.maxX = b.maxX;
    pk.maxY = b.maxY;
    pk.worldW = worldW;
    pk.worldH = worldH;
    pk.dirty = false;
    return pk;
}

function ensurePaintLayerBake(layer, pulsePhase) {
    if (!paintLayerBakeSupported()) return null;
    const strokes = layer.strokes || [];
    if (strokes.length === 0) {
        teardownPaintLayerBake(layer);
        return null;
    }
    const pk = layer.paintBake;
    if (pk?.dirty || !pk?.tileInfo) return rebuildPaintLayerBake(layer, pulsePhase);
    return pk;
}

/** @returns {boolean} true if baked quad was drawn (committed strokes only). */
function tryDrawPaintLayerBake(layer, pulsePhase) {
    const pk = ensurePaintLayerBake(layer, pulsePhase);
    if (!pk?.tileInfo) return false;
    const ox = layer.offset?.x ?? 0;
    const oy = layer.offset?.y ?? 0;
    const cx = (pk.minX + pk.maxX) * 0.5 + ox;
    const cy = (pk.minY + pk.maxY) * 0.5 + oy;
    LJS.drawTile(vec2(cx, cy), vec2(pk.worldW, pk.worldH), pk.tileInfo, LJS.WHITE);
    return true;
}

function drawPaintLayersWorldRange(startLi, endEx, pulsePhase) {
    ensurePaintLayersHydrated();
    for (let li = Math.max(0, startLi); li < endEx; li++) {
        const layer = paintLayers[li];
        if (!layer) continue;
        const baked = tryDrawPaintLayerBake(layer, pulsePhase);
        if (!baked) {
            for (const stroke of layer.strokes || []) {
                drawPaintStrokeSegments(layer, stroke, pulsePhase);
            }
        }
    }
    if (brushStrokeActive && brushStrokeActive.points?.length > 1) {
        const li = brushStrokeActive.layerIndex;
        if (li >= startLi && li < endEx) {
            const layer = paintLayers[li];
            if (layer) {
                if (!tryDrawBrushStrokeLiveBake(pulsePhase, startLi, endEx)) {
                    const preview = {
                        hue: brushStrokeActive.hue,
                        opacity: getBrushSampleAlpha(),
                        points: brushStrokeActive.points,
                        brushMode: brushStrokeActive.brushMode,
                        brushSizeMul: brushStrokeActive.brushSizeMul
                    };
                    drawPaintStrokeSegments(layer, preview, pulsePhase);
                }
            }
        }
    }
}

/**
 * Draw futuristic dark background + grid for the Eval World scene.
 * Call from gameRender() before physics objects are rendered.
 */
export function renderEvalWorldBackground() {
    const ctx = LJS.mainContext;
    if (!ctx) return;
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;

    // Grid overlaid on WebGL scene (no fill — dark bg comes from WebGL clear color)
    ctx.save();

    const cs = LJS.cameraScale;
    const cp = LJS.cameraPos;
    const major = 4;
    const minor = 1;

    const worldLeft  = cp.x - cw / (2 * cs);
    const worldRight = cp.x + cw / (2 * cs);
    const worldTop   = cp.y + ch / (2 * cs);
    const worldBot   = cp.y - ch / (2 * cs);

    const toSx = wx => (wx - cp.x) * cs + cw / 2;
    const toSy = wy => -(wy - cp.y) * cs + ch / 2;

    // Minor grid
    ctx.strokeStyle = 'rgba(0,140,220,0.14)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    const x0 = Math.ceil(worldLeft / minor) * minor;
    for (let wx = x0; wx <= worldRight + minor; wx += minor) {
        const sx = toSx(wx);
        ctx.moveTo(sx, 0); ctx.lineTo(sx, ch);
    }
    const y0 = Math.ceil(worldBot / minor) * minor;
    for (let wy = y0; wy <= worldTop + minor; wy += minor) {
        const sy = toSy(wy);
        ctx.moveTo(0, sy); ctx.lineTo(cw, sy);
    }
    ctx.stroke();

    // Major grid
    ctx.strokeStyle = 'rgba(0,200,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const mx0 = Math.ceil(worldLeft / major) * major;
    for (let wx = mx0; wx <= worldRight + major; wx += major) {
        const sx = toSx(wx);
        ctx.moveTo(sx, 0); ctx.lineTo(sx, ch);
    }
    const my0 = Math.ceil(worldBot / major) * major;
    for (let wy = my0; wy <= worldTop + major; wy += major) {
        const sy = toSy(wy);
        ctx.moveTo(0, sy); ctx.lineTo(cw, sy);
    }
    ctx.stroke();

    // Origin cross-hair
    const ox = toSx(0), oy = toSy(0);
    ctx.strokeStyle = 'rgba(0,255,200,0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox - 12, oy); ctx.lineTo(ox + 12, oy);
    ctx.moveTo(ox, oy - 12); ctx.lineTo(ox, oy + 12);
    ctx.stroke();

    ctx.restore();
}

/**
 * Draw brush layers that sit behind Box2D bodies. Call from gameRender() after field debug draws.
 */
export function renderEvalWorldPaintBehindPhysics() {
    if (!w) return;
    ensurePaintLayersHydrated();
    const k = firstPaintLayerAbovePhysics;
    if (k <= 0) return;
    drawPaintLayersWorldRange(0, k, paintPulseTime);
    renderPaintFlowAlongStrokesRange(0, k, paintPulseTime, 0);
}

function deletePaintLayerAtIndex(i) {
    ensurePaintLayersHydrated();
    if (paintLayers.length <= 1 || i < 0 || i >= paintLayers.length) return false;
    const removed = paintLayers[i];
    teardownPaintLayerBake(removed);
    const snapshot = clonePaintLayerForUndo(removed);
    pushUndo({ type: 'paint-layer-removed', index: i, layer: snapshot });
    paintLayers.splice(i, 1);
    if (i < firstPaintLayerAbovePhysics) firstPaintLayerAbovePhysics--;
    firstPaintLayerAbovePhysics = Math.max(0, Math.min(firstPaintLayerAbovePhysics, paintLayers.length));
    if (activePaintLayerIndex === i) {
        activePaintLayerIndex = Math.min(i, paintLayers.length - 1);
    } else if (activePaintLayerIndex > i) {
        activePaintLayerIndex--;
    }
    ensurePaintLayersHydrated();
    return true;
}

/** Toggle layers panel, pick active layer, add a layer (⊕), delete (⊖), or double-click name to rename. Returns true if the click was consumed. */
export function tryPaintLayersMenuAtScreenPos(screenX, screenY) {
    const layersBtn = getLayersMenuButtonRect(TOOL_BAR_TOP);
    if (pointInRect(screenX, screenY, layersBtn)) {
        if (layersMenuOpen) {
            teardownLayerRenameInput();
            layerRowLastClick = null;
        }
        layersMenuOpen = !layersMenuOpen;
        if (layersMenuOpen) recordingsMenuOpen = false;
        return true;
    }
    if (layersMenuOpen && layersPanelLayout) {
        if (layersPanelLayout.newLayerRect && pointInRect(screenX, screenY, layersPanelLayout.newLayerRect)) {
            layerRowLastClick = null;
            const n = paintLayers.length + 1;
            paintLayers.push({ name: `Layer ${n}`, offset: { x: 0, y: 0 }, strokes: [] });
            activePaintLayerIndex = paintLayers.length - 1;
            return true;
        }
        if (layersPanelLayout.worldDragHandleRect && pointInRect(screenX, screenY, layersPanelLayout.worldDragHandleRect)) {
            layerRowLastClick = null;
            paintLayerRowDrag = null;
            paintLayerDragInsertBefore = null;
            paintWorldDividerDrag = { phase: 'pending', sx: screenX, sy: screenY };
            return true;
        }
        if (layersPanelLayout.dragHandleRects) {
            for (let i = 0; i < layersPanelLayout.dragHandleRects.length; i++) {
                const hr = layersPanelLayout.dragHandleRects[i];
                if (hr && pointInRect(screenX, screenY, hr)) {
                    layerRowLastClick = null;
                    paintWorldDividerDrag = null;
                    paintWorldDividerSlot = null;
                    const L = paintLayers[i];
                    if (L) paintLayerRowDrag = { phase: 'pending', layer: L, sx: screenX, sy: screenY };
                    return true;
                }
            }
        }
        if (layersPanelLayout.layerDeleteRects) {
            for (let i = 0; i < layersPanelLayout.layerDeleteRects.length; i++) {
                const dr = layersPanelLayout.layerDeleteRects[i];
                if (dr && pointInRect(screenX, screenY, dr)) {
                    layerRowLastClick = null;
                    if (paintLayers.length > 1) deletePaintLayerAtIndex(i);
                    return true;
                }
            }
        }
        if (layersPanelLayout.nameRects) {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            for (let i = 0; i < layersPanelLayout.nameRects.length; i++) {
                const nr = layersPanelLayout.nameRects[i];
                if (nr && pointInRect(screenX, screenY, nr)) {
                    if (layerRowLastClick && layerRowLastClick.index === i && (now - layerRowLastClick.t) < LAYER_ROW_DOUBLE_CLICK_MS) {
                        layerRowLastClick = null;
                        openLayerRenameAtIndex(i, nr);
                        return true;
                    }
                    layerRowLastClick = { index: i, t: now };
                    activePaintLayerIndex = i;
                    return true;
                }
            }
        }
        if (layersPanelLayout.panelRect && pointInRect(screenX, screenY, layersPanelLayout.panelRect)) {
            return true;
        }
    }
    return false;
}

function drawMouseTrail(events, color, ox = 0, oy = 0) {
    if (!events || events.length < 2) return;
    for (let j = 0; j < events.length - 1; j++) {
        const a = events[j];
        const b = events[j + 1];
        // only draw segment where cursor was held down (mouseHeld is state after that event)
        if (a && b && a.mouseHeld === true && b.mouseHeld === true) {
            LJS.drawLine(vec2(a.x + ox, a.y + oy), vec2(b.x + ox, b.y + oy), 0.20, color);
        }
    }
}

// ── Symbol Editor ─────────────────────────────────────────────────────────────

/**
 * Draw a symbol's content scaled into a screen-space rect, showing how the 9-piece
 * transform deforms it to the given target world dimensions (targetW × targetH).
 */
function _drawSymbolPreviewInRect(ctx, sym, rect, targetW, targetH) {
    if (!sym || sym.captureWidth <= 0 || sym.captureHeight <= 0) return;
    const pad = 6;
    const drawW = rect.width - pad * 2;
    const drawH = rect.height - pad * 2;
    if (drawW < 4 || drawH < 4) return;
    const ox = rect.left + pad;
    const oy = rect.top + pad;

    // Map from target-world coords → screen pixels
    const sx = drawW / targetW;
    const sy = drawH / targetH;

    const np = (sym.sliceX && sym.sliceY) ? {
        sliceX: sym.sliceX, sliceY: sym.sliceY,
        capW: sym.captureWidth, capH: sym.captureHeight
    } : null;

    const mapX = wx => ox + (np
        ? apply9piece(wx, np.sliceX[0], np.sliceX[1], np.capW, targetW) * sx
        : (wx / sym.captureWidth) * drawW);
    const mapY = wy => oy + drawH - (np
        ? apply9piece(wy, np.sliceY[0], np.sliceY[1], np.capH, targetH) * sy
        : (wy / sym.captureHeight) * drawH);

    // Background + border
    ctx.fillStyle = 'rgba(8,12,20,0.85)';
    ctx.fillRect(ox, oy, drawW, drawH);
    ctx.strokeStyle = 'rgba(80,100,140,0.5)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(ox + 0.5, oy + 0.5, drawW - 1, drawH - 1);

    // Object ghosts
    ctx.strokeStyle = 'rgba(100,210,255,0.75)';
    ctx.lineWidth = 1;
    for (const e of sym.objects) {
        if (e.worldP1 && e.worldP2) {
            ctx.beginPath();
            ctx.moveTo(mapX(e.worldP1.x), mapY(e.worldP1.y));
            ctx.lineTo(mapX(e.worldP2.x), mapY(e.worldP2.y));
            ctx.stroke();
        } else if (e.pos) {
            const scx = np ? apply9pieceScale(e.pos.x, np.sliceX[0], np.sliceX[1], np.capW, targetW) : (targetW / sym.captureWidth);
            const scy = np ? apply9pieceScale(e.pos.y, np.sliceY[0], np.sliceY[1], np.capH, targetH) : (targetH / sym.captureHeight);
            const sw = Math.max(2, (e.size?.x ?? 0.7) * scx * sx);
            const sh = Math.max(2, (e.size?.y ?? 0.5) * scy * sy);
            ctx.strokeRect(mapX(e.pos.x) - sw / 2, mapY(e.pos.y) - sh / 2, sw, sh);
        }
    }

    // Slice lines
    if (np) {
        ctx.strokeStyle = 'rgba(255,145,40,0.55)';
        ctx.lineWidth = 0.75;
        ctx.setLineDash([3, 3]);
        const lx0 = mapX(np.sliceX[0]), lx1 = mapX(np.sliceX[1]);
        const ly0 = mapY(np.sliceY[0]), ly1 = mapY(np.sliceY[1]);
        ctx.beginPath(); ctx.moveTo(lx0, oy); ctx.lineTo(lx0, oy + drawH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(lx1, oy); ctx.lineTo(lx1, oy + drawH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ox, ly0); ctx.lineTo(ox + drawW, ly0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ox, ly1); ctx.lineTo(ox + drawW, ly1); ctx.stroke();
        ctx.setLineDash([]);
    }
}

/** Capture current pedal recordings (playing + muted) and attach to symbol. */
function _captureCurrentRecordingsForSymbol(symId) {
    const recordings = [];
    const pedals = looperSystem.getPedals();
    for (const pedal of pedals) {
        if (pedal.state === 'empty' || pedal.state === 'recording') continue;
        const idx = pedal.recordingIndex;
        const barRecord = (idx != null) ? mouseRecorderSystem.getState().allRecordings[idx] : null;
        if (!barRecord) continue;
        const audioDataUrl = pedalAudio.getDataUrl(pedal.id);
        recordings.push({
            hue: pedal.hue ?? 0,
            audioDataUrl: audioDataUrl ?? null,
            ...mouseRecorderSystem.clonePersistedBarRecord(barRecord),
            loopDuration: barRecord.loopDuration ?? 4,
        });
    }
    symbolSystem.attachRecordingsToSymbol(symId, recordings);
    saveSymbolLibrary();
}

/** Draw the dedicated Symbol Editor panel. */
function _drawSymbolEditor(ctx, toolBarTop) {
    const PAD = 8;
    const ROW_H = 22;
    const HEADER_H = 28;
    const LEFT_W = 230;       // symbol list + recording controls column
    const RIGHT_W = 350;      // previews column
    const PANEL_W = LEFT_W + RIGHT_W + PAD * 3;

    // Two preview windows (tall/narrow + wide/short)
    const PRV1_W = 120, PRV1_H = 210;  // tall / narrow
    const PRV2_W = 210, PRV2_H = 120;  // wide / short
    const PANEL_H = HEADER_H + Math.max(
        PAD * 2 + PRV1_H + PAD + PRV2_H + PAD,   // right column min height
        HEADER_H + 6 * ROW_H + PAD * 4           // left column min height
    );

    const panelLeft = Math.max(4, Math.round((LJS.mainCanvasSize.x - PANEL_W) / 2));
    const panelTop = Math.max(4, Math.round((LJS.mainCanvasSize.y - PANEL_H) / 2));

    const syms = symbolSystem.getSymbols();
    const activeSym = syms.find(s => s.id === _activeSymbolId) ?? null;

    // Build layout
    _symbolsPanelLayout = {
        panelRect: { left: panelLeft, top: panelTop, width: PANEL_W, height: PANEL_H },
        rowRects: [],
        deleteRects: [],
        captureRecordingsRect: null,
        recDeleteRects: [],
    };

    ctx.save();
    ctx.fillStyle = 'rgba(10,14,22,0.97)';
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.fillRect(panelLeft, panelTop, PANEL_W, PANEL_H);
    ctx.strokeRect(panelLeft, panelTop, PANEL_W, PANEL_H);

    // ── Header ────────────────────────────────────────────────────────────────
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = 'rgba(200,215,255,0.95)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Symbol Editor', panelLeft + PAD, panelTop + HEADER_H / 2);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = 'rgba(130,145,175,0.7)';
    ctx.textAlign = 'right';
    ctx.fillText('SPC › symbol-start · symbol-save [name]', panelLeft + PANEL_W - PAD, panelTop + HEADER_H / 2);

    // Divider under header
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(panelLeft, panelTop + HEADER_H); ctx.lineTo(panelLeft + PANEL_W, panelTop + HEADER_H); ctx.stroke();

    // ── Left column ───────────────────────────────────────────────────────────
    const leftX = panelLeft + PAD;
    let ly = panelTop + HEADER_H + PAD;

    // Section label
    ctx.font = '11px sans-serif';
    ctx.fillStyle = 'rgba(150,165,200,0.7)';
    ctx.textAlign = 'left';
    ctx.fillText('Library', leftX, ly + ROW_H / 2 - 2);
    ly += ROW_H;

    if (syms.length === 0) {
        ctx.fillStyle = 'rgba(120,130,155,0.65)';
        ctx.fillText('(no symbols yet)', leftX, ly + ROW_H / 2);
        ly += ROW_H;
    } else {
        for (let i = 0; i < syms.length; i++) {
            const sym = syms[i];
            const isActive = sym.id === _activeSymbolId;
            const DEL_W = 42;
            const rowRect = { left: leftX, top: ly, width: LEFT_W - DEL_W - PAD, height: ROW_H };
            const delRect = { left: leftX + LEFT_W - DEL_W - PAD, top: ly, width: DEL_W, height: ROW_H };
            _symbolsPanelLayout.rowRects.push(rowRect);
            _symbolsPanelLayout.deleteRects.push(delRect);

            ctx.fillStyle = isActive ? 'rgba(50,85,150,0.85)' : 'rgba(25,30,48,0.6)';
            ctx.fillRect(rowRect.left, rowRect.top, rowRect.width, rowRect.height);
            ctx.strokeStyle = isActive ? 'rgba(100,165,255,0.7)' : 'rgba(70,80,115,0.45)';
            ctx.lineWidth = 0.75;
            ctx.strokeRect(rowRect.left + 0.5, rowRect.top + 0.5, rowRect.width - 1, rowRect.height - 1);
            ctx.fillStyle = isActive ? '#fff' : 'rgba(190,205,230,0.85)';
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'left';
            const recCount = Array.isArray(sym.recordings) ? sym.recordings.length : 0;
            const recTag = recCount > 0 ? ` ♪${recCount}` : '';
            ctx.fillText(`${sym.name}  ${sym.captureWidth.toFixed(1)}×${sym.captureHeight.toFixed(1)}${recTag}`, rowRect.left + PAD, rowRect.top + ROW_H / 2);

            ctx.fillStyle = 'rgba(80,22,22,0.85)';
            ctx.strokeStyle = 'rgba(180,55,55,0.55)';
            ctx.fillRect(delRect.left, delRect.top, delRect.width, delRect.height);
            ctx.strokeRect(delRect.left + 0.5, delRect.top + 0.5, delRect.width - 1, delRect.height - 1);
            ctx.fillStyle = 'rgba(255,95,95,0.95)';
            ctx.textAlign = 'center';
            ctx.fillText('Del', delRect.left + delRect.width / 2, delRect.top + ROW_H / 2);
            ly += ROW_H;
        }
    }

    // ── Recordings section (for active symbol) ────────────────────────────────
    ly += PAD;
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 0.75;
    ctx.beginPath(); ctx.moveTo(leftX, ly); ctx.lineTo(leftX + LEFT_W - PAD, ly); ctx.stroke();
    ly += PAD;

    if (activeSym) {
        const recs = Array.isArray(activeSym.recordings) ? activeSym.recordings : [];
        ctx.font = '11px sans-serif';
        ctx.fillStyle = 'rgba(150,165,200,0.7)';
        ctx.textAlign = 'left';
        ctx.fillText(`Recordings (${recs.length}) — attached to "${activeSym.name}"`, leftX, ly + ROW_H / 2 - 2);
        ly += ROW_H;

        for (let ri = 0; ri < recs.length; ri++) {
            const rec = recs[ri];
            const hue = rec.hue ?? 0;
            const DEL_W = 30;
            const rowW = LEFT_W - DEL_W - PAD * 2;
            const delRect = { left: leftX + rowW + PAD, top: ly, width: DEL_W, height: ROW_H - 2 };
            _symbolsPanelLayout.recDeleteRects.push({ ...delRect, recIndex: ri });

            // Color swatch + info
            const swatchColor = `hsl(${Math.round(hue * 360)},70%,55%)`;
            ctx.fillStyle = swatchColor;
            ctx.fillRect(leftX, ly + 4, 8, ROW_H - 8);
            ctx.fillStyle = 'rgba(180,195,225,0.8)';
            ctx.fillText(`${rec.loopDuration?.toFixed(1) ?? '?'}s  ·  ${rec.mouseEvents?.length ?? 0} ev  ·  ${rec.audioDataUrl ? '♪ audio' : 'no audio'}`, leftX + 12, ly + ROW_H / 2);

            ctx.fillStyle = 'rgba(70,18,18,0.85)';
            ctx.strokeStyle = 'rgba(160,50,50,0.55)';
            ctx.fillRect(delRect.left, delRect.top, delRect.width, delRect.height);
            ctx.strokeRect(delRect.left + 0.5, delRect.top + 0.5, delRect.width - 1, delRect.height - 1);
            ctx.fillStyle = 'rgba(255,90,90,0.9)';
            ctx.textAlign = 'center';
            ctx.fillText('×', delRect.left + delRect.width / 2, delRect.top + (ROW_H - 2) / 2);
            ly += ROW_H;
        }

        // "Capture current pedals" button
        const capBtn = { left: leftX, top: ly + 2, width: LEFT_W - PAD, height: ROW_H - 2 };
        _symbolsPanelLayout.captureRecordingsRect = capBtn;
        ctx.fillStyle = 'rgba(30,60,40,0.85)';
        ctx.strokeStyle = 'rgba(70,160,90,0.6)';
        ctx.lineWidth = 1;
        ctx.fillRect(capBtn.left, capBtn.top, capBtn.width, capBtn.height);
        ctx.strokeRect(capBtn.left + 0.5, capBtn.top + 0.5, capBtn.width - 1, capBtn.height - 1);
        ctx.fillStyle = 'rgba(120,230,150,0.95)';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('⊕ Snap current pedals into symbol', capBtn.left + capBtn.width / 2, capBtn.top + (ROW_H - 2) / 2);
    }

    // ── Divider between columns ───────────────────────────────────────────────
    const divX = panelLeft + PAD + LEFT_W + PAD;
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(divX, panelTop + HEADER_H); ctx.lineTo(divX, panelTop + PANEL_H); ctx.stroke();

    // ── Right column: previews ────────────────────────────────────────────────
    const rightX = divX + PAD;
    let ry = panelTop + HEADER_H + PAD;

    if (activeSym) {
        // Target dimensions for each preview: show symbol at different aspect ratios
        const capW = activeSym.captureWidth, capH = activeSym.captureHeight;
        const tw1 = capW * 0.5, th1 = capH * 1.2;  // tall / narrow
        const tw2 = capW * 1.5, th2 = capH * 0.6;  // wide / short

        // Preview 1 (tall/narrow)
        const prv1Label = `${(tw1).toFixed(1)} × ${(th1).toFixed(1)} (tall)`;
        ctx.font = '10px sans-serif';
        ctx.fillStyle = 'rgba(140,155,185,0.7)';
        ctx.textAlign = 'left';
        ctx.fillText(prv1Label, rightX, ry + 7);
        ry += 12;
        const prv1Rect = { left: rightX, top: ry, width: PRV1_W, height: PRV1_H };
        _drawSymbolPreviewInRect(ctx, activeSym, prv1Rect, tw1, th1);
        ry += PRV1_H + PAD * 2;

        // Preview 2 (wide/short)
        const prv2Label = `${(tw2).toFixed(1)} × ${(th2).toFixed(1)} (wide)`;
        ctx.font = '10px sans-serif';
        ctx.fillStyle = 'rgba(140,155,185,0.7)';
        ctx.textAlign = 'left';
        ctx.fillText(prv2Label, rightX, ry + 7);
        ry += 12;
        const prv2Rect = { left: rightX, top: ry, width: PRV2_W, height: PRV2_H };
        _drawSymbolPreviewInRect(ctx, activeSym, prv2Rect, tw2, th2);
    } else {
        ctx.font = '11px sans-serif';
        ctx.fillStyle = 'rgba(120,130,155,0.6)';
        ctx.textAlign = 'left';
        ctx.fillText('Select a symbol to preview', rightX, ry + ROW_H / 2);
    }

    ctx.restore();
}

export function renderEvalWorldPost() {
    if (!w) return;
    _syncModeFrame();
    // Paused banner
    if (_isPaused && !_evalWorldChromeHidden) {
        const cs = LJS.mainCanvasSize;
        LJS.drawTextScreen('⏸ PAUSED  (F = unpause · grab any value = unpause)', vec2(cs.x / 2, 44), 20, LJS.hsl(0.12, 1, 0.85), 2, LJS.hsl(0, 0, 0), 'center');
    }
    renderPrismImpulseArrows();
    renderFluidParticles();
    renderLavaParticles();
    renderTriggerBurstParticles();
    playheadGranular.renderPlayheadGranular();
    const state = mouseRecorderSystem.getState();
    let y = TOOL_BAR_TOP;

    function drawText(text, size = 24) {
        LJS.drawTextScreen(text, vec2(20, y), size, LJS.WHITE, size * 0.08, undefined, 'left');
        y += size + 4;
    }

    const ctx = LJS.mainContext;
    const toolBarTop = TOOL_BAR_TOP;
    const skipChrome = _evalWorldChromeHidden;
    if (!skipChrome) {
    // First row: tool icons only (record / undo / recordings on second row so they stay on-screen)
    const rects = getToolBarRects(toolBarTop);
    rects.forEach((r) => {
        const tool = TOOLS.find(t => t.id === r.id);
        const isActive = cursorTool === r.id;
        ctx.save();
        ctx.fillStyle = isActive ? 'rgba(0,40,70,0.92)' : 'rgba(4,10,20,0.88)';
        ctx.strokeStyle = isActive ? 'rgba(0,220,255,0.95)' : 'rgba(0,140,200,0.45)';
        ctx.lineWidth = isActive ? 2 : 1;
        if (isActive) { ctx.shadowBlur = 10; ctx.shadowColor = 'rgba(0,200,255,0.7)'; }
        ctx.fillRect(r.left, r.top, r.width, r.height);
        ctx.shadowBlur = 0;
        ctx.strokeRect(r.left, r.top, r.width, r.height);
        ctx.fillStyle = isActive ? 'rgba(100,230,255,0.95)' : 'rgba(180,220,240,0.85)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (tool.icon === 'spring') {
            drawSpringIcon(ctx, r.left, r.top, r.width, r.height);
        } else {
            ctx.font = tool.iconFont || '16px sans-serif';
            ctx.fillText(tool.icon, r.left + r.width / 2, r.top + r.height / 2);
        }
        ctx.restore();
    });
    // Second row: paint tools (brush, hard / soft / oval, draggable size, 🥑 eraser, layers)
    if (ctx) {
        for (const r of getPaintBarLayout(toolBarTop)) {
            const isLayers = r.id === 'paint-layers';
            const isBrush = r.id === 'paint-brush';
            const isEraser = r.id === 'paint-eraser';
            const isSize = r.id === 'paint-size';
            const isFmNote = r.id === 'fm-note';
            const modeOn = (r.id === 'paint-mode-hard' && paintBrushMode === 'hard')
                || (r.id === 'paint-mode-soft' && paintBrushMode === 'soft')
                || (r.id === 'paint-mode-oval' && paintBrushMode === 'oval')
                || (r.id === 'paint-mode-mypaint-pen' && paintBrushMode === 'mypaint-pen')
                || (r.id === 'paint-mode-mypaint-charcoal' && paintBrushMode === 'mypaint-charcoal')
                || (r.id === 'paint-mode-mypaint-blur' && paintBrushMode === 'mypaint-blur');
            let isActive = (isBrush && cursorTool === 'brush') || (isEraser && cursorTool === 'paint-erase')
                || (isSize && brushSizeScreenDrag != null) || modeOn
                || (isFmNote && cursorTool === 'fm-note');
            ctx.save();
            if (isLayers) {
                ctx.fillStyle = layersMenuOpen ? 'rgba(30,20,0,0.92)' : 'rgba(4,10,20,0.88)';
                ctx.strokeStyle = layersMenuOpen ? 'rgba(255,180,0,0.9)' : 'rgba(0,140,200,0.45)';
                if (layersMenuOpen) { ctx.shadowBlur = 8; ctx.shadowColor = 'rgba(255,160,0,0.6)'; }
            } else {
                ctx.fillStyle = isActive ? 'rgba(0,40,70,0.92)' : 'rgba(4,10,20,0.88)';
                ctx.strokeStyle = isActive ? 'rgba(0,220,255,0.95)' : 'rgba(0,140,200,0.45)';
                if (isActive) { ctx.shadowBlur = 8; ctx.shadowColor = 'rgba(0,200,255,0.6)'; }
            }
            ctx.lineWidth = (isActive || layersMenuOpen) ? 2 : 1;
            ctx.fillRect(r.left, r.top, r.width, r.height);
            ctx.shadowBlur = 0;
            ctx.strokeRect(r.left, r.top, r.width, r.height);
            ctx.fillStyle = (isActive || layersMenuOpen) ? 'rgba(120,230,255,0.95)' : 'rgba(180,220,240,0.85)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            if (r.id === 'paint-mode-hard' || r.id === 'paint-mode-soft' || r.id === 'paint-mode-oval'
                || r.id === 'paint-mode-mypaint-pen' || r.id === 'paint-mode-mypaint-charcoal' || r.id === 'paint-mode-mypaint-blur') {
                ctx.fillStyle = 'rgba(255,255,255,0.06)';
                ctx.fillRect(r.left + 1, r.top + 1, r.width - 2, r.height - 2);
                if (r.id === 'paint-mode-hard') {
                    drawHardBrushIcon(ctx, r);
                } else if (r.id === 'paint-mode-soft') {
                    drawSoftBrushIcon(ctx, r);
                } else if (r.id === 'paint-mode-oval') {
                    drawOvalBrushIcon(ctx, r);
                } else if (r.id === 'paint-mode-mypaint-pen') {
                    drawMypaintPenIcon(ctx, r);
                } else if (r.id === 'paint-mode-mypaint-charcoal') {
                    drawMypaintCharcoalIcon(ctx, r);
                } else {
                    drawMypaintBlurIcon(ctx, r);
                }
            } else if (isBrush) {
                ctx.font = '16px sans-serif';
                ctx.fillStyle = LJS.WHITE.toString();
                ctx.fillText('🖌️', r.left + r.width / 2, r.top + r.height / 2);
            } else if (isSize) {
                ctx.font = '15px sans-serif';
                ctx.fillStyle = 'rgba(220,230,245,0.95)';
                ctx.fillText('⤡', r.left + r.width / 2, r.top + r.height / 2);
            } else if (isEraser) {
                ctx.font = '16px sans-serif';
                ctx.fillText('🥑', r.left + r.width / 2, r.top + r.height / 2);
            } else if (isLayers) {
                ctx.font = '16px sans-serif';
                ctx.fillText('🥞', r.left + r.width / 2, r.top + r.height / 2);
            } else if (isFmNote) {
                ctx.font = '16px sans-serif';
                ctx.fillText('🎹', r.left + r.width / 2, r.top + r.height / 2);
            }
            ctx.restore();
        }
    }
    // Third row: clip Record (camera), Undo, Recordings, Guide
    const recordRect = getRecordButtonRect(toolBarTop);
    if (ctx) {
        const cx = recordRect.left + recordRect.width / 2;
        const cy = recordRect.top + recordRect.height / 2;
        const r = recordRect.width / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = clipRecording ? 'rgba(220,30,30,0.95)' : 'rgba(140,20,20,0.88)';
        ctx.fill();
        ctx.strokeStyle = clipRecording ? 'rgba(255,120,120,1)' : 'rgba(255,80,80,0.7)';
        ctx.lineWidth = clipRecording ? 2.5 : 1.5;
        if (clipRecording) { ctx.shadowBlur = 12; ctx.shadowColor = 'rgba(255,40,40,0.9)'; }
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#fff';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(clipRecording ? '■' : '●', cx, cy);
        ctx.restore();
    }
    // Undo button (↩ icon)
    const undoRect = getUndoButtonRect(toolBarTop);
    if (ctx) {
        ctx.save();
        const hasUndo = getUndoStackLength() > 0 || !!evalWorldCheckpointSnapshot;
        ctx.fillStyle = hasUndo ? 'rgba(20,12,0,0.92)' : 'rgba(4,10,20,0.88)';
        ctx.strokeStyle = hasUndo ? 'rgba(255,180,0,0.85)' : 'rgba(0,140,200,0.45)';
        if (hasUndo) { ctx.shadowBlur = 8; ctx.shadowColor = 'rgba(255,160,0,0.6)'; }
        ctx.lineWidth = hasUndo ? 2 : 1;
        ctx.fillRect(undoRect.left, undoRect.top, undoRect.width, undoRect.height);
        ctx.shadowBlur = 0;
        ctx.strokeRect(undoRect.left, undoRect.top, undoRect.width, undoRect.height);
        ctx.fillStyle = hasUndo ? 'rgba(255,210,80,0.95)' : 'rgba(100,140,160,0.6)';
        ctx.font = '16px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('↩', undoRect.left + undoRect.width / 2, undoRect.top + undoRect.height / 2);
        ctx.restore();
    }
    // Recordings button (opens list to view/delete recordings)
    const recordingsBtnRect = getRecordingsButtonRect(toolBarTop);
    if (ctx) {
        ctx.save();
        ctx.fillStyle = recordingsMenuOpen ? 'rgba(0,30,55,0.92)' : 'rgba(4,10,20,0.88)';
        ctx.strokeStyle = recordingsMenuOpen ? 'rgba(0,220,255,0.95)' : 'rgba(0,140,200,0.45)';
        if (recordingsMenuOpen) { ctx.shadowBlur = 10; ctx.shadowColor = 'rgba(0,200,255,0.7)'; }
        ctx.lineWidth = recordingsMenuOpen ? 2 : 1;
        ctx.fillRect(recordingsBtnRect.left, recordingsBtnRect.top, recordingsBtnRect.width, recordingsBtnRect.height);
        ctx.shadowBlur = 0;
        ctx.strokeRect(recordingsBtnRect.left, recordingsBtnRect.top, recordingsBtnRect.width, recordingsBtnRect.height);
        ctx.fillStyle = recordingsMenuOpen ? 'rgba(100,230,255,0.95)' : 'rgba(160,210,240,0.8)';
        ctx.font = '14px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Recordings', recordingsBtnRect.left + recordingsBtnRect.width / 2, recordingsBtnRect.top + recordingsBtnRect.height / 2);
        ctx.restore();
    }
    const guideBtnRect = getGuideButtonRect(toolBarTop);
    if (ctx) {
        ctx.save();
        ctx.fillStyle = 'rgba(4,10,20,0.88)';
        ctx.strokeStyle = 'rgba(0,140,200,0.45)';
        ctx.lineWidth = 1;
        ctx.fillRect(guideBtnRect.left, guideBtnRect.top, guideBtnRect.width, guideBtnRect.height);
        ctx.strokeRect(guideBtnRect.left, guideBtnRect.top, guideBtnRect.width, guideBtnRect.height);
        ctx.fillStyle = 'rgba(160,210,240,0.8)';
        ctx.font = '14px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Guide', guideBtnRect.left + guideBtnRect.width / 2, guideBtnRect.top + guideBtnRect.height / 2);
        ctx.restore();
    }
    // Handwrite calibration button
    const calibrateBtnRect = getCalibrateButtonRect(toolBarTop);
    if (ctx) {
        const hwActive = cursorTool === 'handwrite';
        ctx.save();
        ctx.fillStyle = hwActive ? 'rgba(30,20,60,0.92)' : 'rgba(4,10,20,0.88)';
        ctx.strokeStyle = hwActive ? 'rgba(120,80,255,0.7)' : 'rgba(0,140,200,0.45)';
        ctx.lineWidth = hwActive ? 1.5 : 1;
        ctx.fillRect(calibrateBtnRect.left, calibrateBtnRect.top, calibrateBtnRect.width, calibrateBtnRect.height);
        ctx.strokeRect(calibrateBtnRect.left, calibrateBtnRect.top, calibrateBtnRect.width, calibrateBtnRect.height);
        ctx.fillStyle = hwActive ? 'rgba(190,160,255,0.9)' : 'rgba(160,210,240,0.8)';
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('✍ Cal', calibrateBtnRect.left + calibrateBtnRect.width / 2, calibrateBtnRect.top + calibrateBtnRect.height / 2);
        ctx.restore();
    }
    // World: embed (⊕) and map (🗺) buttons — right-justified in secondary toolbar row
    const worldEmbedRect = getWorldEmbedButtonRect(toolBarTop);
    const worldMapRect = getWorldMapButtonRect(toolBarTop);
    if (ctx) {
        const isOverlayOpen = !!_worldViewEl;
        for (const [r, icon] of [[worldEmbedRect, '⊕'], [worldMapRect, '🗺']]) {
            const active = isOverlayOpen;
            ctx.save();
            ctx.fillStyle = active ? 'rgba(0,30,55,0.92)' : 'rgba(4,10,20,0.88)';
            ctx.strokeStyle = active ? 'rgba(0,220,255,0.95)' : 'rgba(0,140,200,0.45)';
            if (active) { ctx.shadowBlur = 10; ctx.shadowColor = 'rgba(0,200,255,0.7)'; }
            ctx.lineWidth = active ? 2 : 1;
            ctx.fillRect(r.left, r.top, r.width, r.height);
            ctx.shadowBlur = 0;
            ctx.strokeRect(r.left, r.top, r.width, r.height);
            ctx.fillStyle = active ? 'rgba(100,230,255,0.95)' : 'rgba(160,210,240,0.8)';
            ctx.font = '16px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(icon, r.left + r.width / 2, r.top + r.height / 2);
            ctx.restore();
        }
    }
    const layersBtnRect = getLayersMenuButtonRect(toolBarTop);
    // Trail color palette: row of hue swatches below the record / guide row
    const paletteRects = getTrailColorPaletteRects(toolBarTop);
    const selectedPaletteIndex = Math.round(pokeTrailHue * TRAIL_PALETTE_COLS) % TRAIL_PALETTE_COLS;
    paletteRects.forEach((r, idx) => {
        const isSelected = idx === selectedPaletteIndex;
        ctx.save();
        ctx.fillStyle = hsl(r.hue, 0.8, 0.5, 1).toString();
        ctx.fillRect(r.left, r.top, r.width, r.height);
        if (isSelected) {
            ctx.strokeStyle = LJS.WHITE.toString();
            ctx.lineWidth = 2;
            ctx.strokeRect(r.left, r.top, r.width, r.height);
        } else {
            ctx.strokeStyle = 'rgba(0,0,0,0.4)';
            ctx.lineWidth = 1;
            ctx.strokeRect(r.left, r.top, r.width, r.height);
        }
        ctx.restore();
    });
    // ── Looper pedal buttons (replaces Pass/Replay row) ───────────────────────
    {
        const pedals = looperSystem.getPedals();
        const pedalRects = _getPedalRects();
        const now = musicTiming.getTotalTime ? musicTiming.getTotalTime() : 0;
        const barFracNow = Math.max(0, Math.min(1, musicTiming.getCurrentBarTime() / Math.max(0.01, musicTiming.getBarDuration())));
        const nowMs = performance.now();
        const _anyActive = looperSystem.isRecordingActive();
        // ── Physics snapshot/restore buttons (right of pedals) ───────────────
        const lastR = pedalRects.length ? pedalRects[pedalRects.length - 1] : null;
        const firstTop = pedalRects[0]?.top ?? getPassButtonRect(TOOL_BAR_TOP).top;
        if (lastR && ctx) {
            const GAP = 8;
            const SNAP_W = 72;
            const SNAP_H = lastR.height;
            const snapLeft = (LJS.mainCanvasSize?.x ?? 1280) - GAP - SNAP_W - 3 - SNAP_W - 8;
            const snapTop = firstTop;
            const hasSnap = hasPhysicsSnapshot();
            // Snapshot button
            ctx.save();
            ctx.fillStyle = 'rgba(35,40,50,0.85)';
            ctx.strokeStyle = 'rgba(120,140,180,0.5)';
            ctx.lineWidth = 1;
            ctx.fillRect(snapLeft, snapTop, SNAP_W, SNAP_H);
            ctx.strokeRect(snapLeft, snapTop, SNAP_W, SNAP_H);
            ctx.fillStyle = 'rgba(160,180,220,0.85)';
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('📷 snap', snapLeft + SNAP_W / 2, snapTop + SNAP_H / 2);
            // Restore button
            const restLeft = snapLeft + SNAP_W + 3;
            ctx.fillStyle = hasSnap ? 'rgba(35,45,35,0.85)' : 'rgba(25,28,25,0.6)';
            ctx.strokeStyle = hasSnap ? 'rgba(80,160,80,0.6)' : 'rgba(60,80,60,0.3)';
            ctx.fillRect(restLeft, snapTop, SNAP_W, SNAP_H);
            ctx.strokeRect(restLeft, snapTop, SNAP_W, SNAP_H);
            ctx.fillStyle = hasSnap ? 'rgba(120,210,120,0.9)' : 'rgba(80,100,80,0.4)';
            ctx.fillText('⏮ restore', restLeft + SNAP_W / 2, snapTop + SNAP_H / 2);
            ctx.restore();
            // Store rects for hit-testing
            _physSnapBtnRect = { left: snapLeft, top: snapTop, width: SNAP_W, height: SNAP_H };
            _physRestoreBtnRect = { left: restLeft, top: snapTop, width: SNAP_W, height: SNAP_H };
        }
        pedalRects.forEach((r, idx) => {
            const pedal = pedals[idx];
            if (!pedal) return;
            ctx.save();
            // Background color by state
            let bgColor, borderColor, label, labelColor;
            const hDeg = pedal.hue != null ? Math.round(pedal.hue * 360) : 0;
            // Rejected-tap flash: override to red briefly
            const rejectedAt = _pedalRejectedFlash.get(pedal.id);
            const rejectedAge = rejectedAt ? nowMs - rejectedAt : Infinity;
            const isFlashing = rejectedAge < 400;
            if (isFlashing) {
                const f = 1 - rejectedAge / 400;
                bgColor = `rgba(120,20,20,${(0.7 * f).toFixed(2)})`;
                borderColor = `rgba(255,80,80,${(0.9 * f).toFixed(2)})`;
                label = pedal.state === 'empty' ? '!' : (pedal.state === 'recording' ? '⏺' : '+');
                labelColor = `rgba(255,100,100,${f.toFixed(2)})`;
            } else {
                switch (pedal.state) {
                    case 'empty': {
                        // Pulse with the bar so you can see when to press in-time
                        const beatFlash = _anyActive ? 0 : Math.max(0, 1 - barFracNow * 5);
                        const bR = Math.round(35 + 30 * beatFlash);
                        const bG = Math.round(35 + 20 * beatFlash);
                        const bB = Math.round(40 + 40 * beatFlash);
                        bgColor = `rgba(${bR},${bG},${bB},0.9)`;
                        borderColor = _anyActive
                            ? 'rgba(100,100,110,0.2)'
                            : `rgba(${Math.round(140 + 100 * beatFlash)},${Math.round(145 + 90 * beatFlash)},${Math.round(180 + 60 * beatFlash)},${(0.3 + 0.65 * beatFlash).toFixed(2)})`;
                        label = '+';
                        labelColor = _anyActive
                            ? 'rgba(100,100,110,0.4)'
                            : `rgba(${Math.round(130 + 110 * beatFlash)},${Math.round(135 + 100 * beatFlash)},${Math.round(180 + 60 * beatFlash)},${(0.65 + 0.35 * beatFlash).toFixed(2)})`;
                        break;
                    }
                    case 'armed':
                        bgColor = 'rgba(100,80,0,0.9)';
                        borderColor = 'rgba(255,210,60,0.85)';
                        label = 'ARM';
                        labelColor = 'rgba(255,220,80,1)';
                        break;
                    case 'recording': {
                        const p = 0.55 + 0.45 * Math.sin(now * 8);
                        bgColor = `rgba(${Math.round(130 * p + 30)},10,10,0.95)`;
                        borderColor = `rgba(255,60,60,${(0.7 + 0.3 * p).toFixed(2)})`;
                        label = '⏺';
                        labelColor = 'rgba(255,120,120,1)';
                        break;
                    }
                    case 'playing':
                        bgColor = `hsla(${hDeg},50%,18%,0.95)`;
                        borderColor = `hsla(${hDeg},65%,50%,0.9)`;
                        label = '▶';
                        labelColor = `hsla(${hDeg},85%,65%,1)`;
                        break;
                    case 'muted':
                        bgColor = `hsla(${hDeg},15%,14%,0.95)`;
                        borderColor = `hsla(${hDeg},25%,35%,0.6)`;
                        label = '‖';
                        labelColor = `hsla(${hDeg},30%,50%,0.7)`;
                        break;
                    default:
                        bgColor = 'rgba(35,35,40,0.85)';
                        borderColor = 'rgba(140,140,150,0.3)';
                        label = '?'; labelColor = 'white';
                }
            }
            ctx.fillStyle = bgColor;
            ctx.strokeStyle = borderColor;
            ctx.lineWidth = pedal.state === 'empty' ? 1 : 1.5;
            ctx.fillRect(r.left, r.top, r.width, r.height);
            ctx.strokeRect(r.left, r.top, r.width, r.height);
            // Progress bar at bottom: per-recording phase for playing state
            if (pedal.state === 'playing' || pedal.state === 'recording') {
                let pFrac;
                if (pedal.state === 'playing' && pedal.recordingIndex != null) {
                    const audioPhase = pedalAudio.getPhase(pedal.id);
                    const _recs = mouseRecorderSystem.getState().allRecordings;
                    const _br = _recs[pedal.recordingIndex];
                    const _ld = Math.max(0.01, (_br?.loopDuration > 0) ? _br.loopDuration : musicTiming.getBarDuration());
                    if (audioPhase !== null) {
                        pFrac = Math.max(0, Math.min(1, audioPhase / _ld));
                    } else {
                        const _st = _br?.startTotalTime ?? 0;
                        pFrac = Math.max(0, Math.min(1, ((now - _st) % _ld) / _ld));
                    }
                } else {
                    pFrac = barFracNow; // recording: pulse with bar clock until committed
                }
                ctx.fillStyle = `hsla(${hDeg},70%,55%,0.35)`;
                ctx.fillRect(r.left + 1, r.top + r.height - 7, (r.width - 2) * pFrac, 6);
            }
            // Label
            ctx.fillStyle = labelColor;
            ctx.font = pedal.state === 'armed' || pedal.state === 'empty' ? '14px sans-serif' : '24px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, r.left + r.width / 2, r.top + r.height / 2);
            ctx.restore();
        });
    }
    // Layers panel (when open): top = front; ⋮⋮ drag handle; Physical world + ▲▼; ⊕ ⊖; double-click name to rename
    const LAYERS_PANEL_ROW_HEIGHT = 24;
    const LAYERS_PANEL_PAD = 8;
    const LAYERS_PANEL_NEW_LAYER_WIDTH = 36;
    const LAYERS_PANEL_DELETE_LAYER_WIDTH = 28;
    const LAYERS_PANEL_NAME_DEL_GAP = 6;
    if (ctx && layersMenuOpen) {
        ensurePaintLayersHydrated();
        const nLayers = paintLayers.length;
        const contentRows = nLayers + 1;
        const panelWidth = 300;
        const headerH = LAYERS_PANEL_ROW_HEIGHT + LAYERS_PANEL_PAD;
        const panelHeight = LAYERS_PANEL_PAD * 2 + headerH + contentRows * LAYERS_PANEL_ROW_HEIGHT;
        const panelLeft = layersBtnRect.left;
        const panelTop = getFloatingPanelTopBelowPassButton(toolBarTop);
        const newLayerLeft = panelLeft + panelWidth - LAYERS_PANEL_PAD - LAYERS_PANEL_NEW_LAYER_WIDTH;
        const newLayerTop = panelTop + LAYERS_PANEL_PAD;
        const innerLeft = panelLeft + LAYERS_PANEL_PAD;
        const innerWidth = panelWidth - LAYERS_PANEL_PAD * 2;
        const nameColWidth = Math.max(
            40,
            innerWidth - LAYERS_PANEL_DRAG_HANDLE_W - LAYERS_PANEL_DELETE_LAYER_WIDTH - LAYERS_PANEL_NAME_DEL_GAP
        );
        const nameRects = new Array(nLayers);
        const layerDeleteRects = new Array(nLayers);
        const dragHandleRects = new Array(nLayers);
        layersPanelLayout = {
            panelRect: { left: panelLeft, top: panelTop, width: panelWidth, height: panelHeight },
            nameRects,
            layerDeleteRects,
            dragHandleRects,
            newLayerRect: {
                left: newLayerLeft,
                top: newLayerTop,
                width: LAYERS_PANEL_NEW_LAYER_WIDTH,
                height: LAYERS_PANEL_ROW_HEIGHT - 2
            },
            worldDragHandleRect: null,
            listAreaTop: 0,
            rowHeight: LAYERS_PANEL_ROW_HEIGHT
        };
        ctx.save();
        ctx.fillStyle = 'rgba(0.08,0.12,0.14,0.96)';
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 2;
        ctx.fillRect(panelLeft, panelTop, panelWidth, panelHeight);
        ctx.strokeRect(panelLeft, panelTop, panelWidth, panelHeight);
        ctx.fillStyle = LJS.WHITE.toString();
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('Layers', panelLeft + LAYERS_PANEL_PAD, newLayerTop + (LAYERS_PANEL_ROW_HEIGHT - 2) / 2);
        ctx.fillStyle = 'rgba(0.25,0.45,0.35,0.95)';
        ctx.strokeStyle = 'rgba(200,255,220,0.6)';
        ctx.fillRect(newLayerLeft, newLayerTop, LAYERS_PANEL_NEW_LAYER_WIDTH, LAYERS_PANEL_ROW_HEIGHT - 2);
        ctx.strokeRect(newLayerLeft, newLayerTop, LAYERS_PANEL_NEW_LAYER_WIDTH, LAYERS_PANEL_ROW_HEIGHT - 2);
        ctx.fillStyle = LJS.WHITE.toString();
        ctx.textAlign = 'center';
        ctx.font = '18px sans-serif';
        ctx.fillText('⊕', newLayerLeft + LAYERS_PANEL_NEW_LAYER_WIDTH / 2, newLayerTop + (LAYERS_PANEL_ROW_HEIGHT - 2) / 2);
        let rowIdx = 0;
        const baseListY = panelTop + LAYERS_PANEL_PAD + headerH;
        layersPanelLayout.listAreaTop = baseListY;
        layersPanelLayout.rowHeight = LAYERS_PANEL_ROW_HEIGHT;
        const drawPhysicalWorldRow = (rowTop) => {
            const rowInnerH = LAYERS_PANEL_ROW_HEIGHT - 4;
            const handleRect = {
                left: innerLeft,
                top: rowTop,
                width: LAYERS_PANEL_DRAG_HANDLE_W,
                height: rowInnerH
            };
            const labelLeft = innerLeft + LAYERS_PANEL_DRAG_HANDLE_W;
            const labelWidth = innerWidth - LAYERS_PANEL_DRAG_HANDLE_W;
            layersPanelLayout.worldDragHandleRect = handleRect;
            const worldDragging = paintWorldDividerDrag?.phase === 'dragging';
            drawLayersPanelDragHandle(ctx, handleRect, rowInnerH);
            ctx.fillStyle = worldDragging ? 'rgba(0.32,0.26,0.18,0.55)' : 'rgba(0.32,0.26,0.18,0.95)';
            ctx.strokeStyle = 'rgba(255,200,130,0.5)';
            ctx.fillRect(labelLeft, rowTop, labelWidth, rowInnerH);
            ctx.strokeRect(labelLeft + 0.5, rowTop + 0.5, labelWidth - 1, rowInnerH - 1);
            ctx.fillStyle = 'rgba(255,230,200,0.95)';
            ctx.font = '12px sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText('Physical world', labelLeft + 6, rowTop + rowInnerH / 2);
        };
        const drawLayerRowAt = (li, rowTop) => {
            const rowInnerH = LAYERS_PANEL_ROW_HEIGHT - 4;
            const handleRect = {
                left: innerLeft,
                top: rowTop,
                width: LAYERS_PANEL_DRAG_HANDLE_W,
                height: rowInnerH
            };
            const nameLeft = innerLeft + LAYERS_PANEL_DRAG_HANDLE_W;
            const nameRect = {
                left: nameLeft,
                top: rowTop,
                width: nameColWidth,
                height: rowInnerH
            };
            const delRect = {
                left: nameLeft + nameColWidth + LAYERS_PANEL_NAME_DEL_GAP,
                top: rowTop,
                width: LAYERS_PANEL_DELETE_LAYER_WIDTH,
                height: rowInnerH
            };
            nameRects[li] = nameRect;
            layerDeleteRects[li] = delRect;
            dragHandleRects[li] = handleRect;
            const isDraggingThis = paintLayerRowDrag?.layer === paintLayers[li];
            const isActive = li === activePaintLayerIndex;
            ctx.fillStyle = isDraggingThis ? 'rgba(0.25,0.35,0.45,0.75)' : isActive ? 'rgba(0.35,0.55,0.75,0.85)' : 'rgba(0,0,0,0.35)';
            ctx.strokeStyle = isActive ? 'rgba(180,220,255,0.9)' : 'rgba(255,255,255,0.2)';
            ctx.lineWidth = isActive ? 2 : 1;
            ctx.fillRect(nameRect.left, nameRect.top, nameRect.width, nameRect.height);
            ctx.strokeRect(nameRect.left, nameRect.top, nameRect.width, nameRect.height);
            drawLayersPanelDragHandle(ctx, handleRect, rowInnerH);
            ctx.fillStyle = paintLayers.length > 1 ? 'rgba(0.45,0.2,0.18,0.9)' : 'rgba(0.25,0.25,0.25,0.5)';
            ctx.strokeStyle = paintLayers.length > 1 ? 'rgba(255,160,140,0.75)' : 'rgba(120,120,120,0.4)';
            ctx.fillRect(delRect.left, delRect.top, delRect.width, delRect.height);
            ctx.strokeRect(delRect.left, delRect.top, delRect.width, delRect.height);
            ctx.textAlign = 'left';
            ctx.font = '12px sans-serif';
            ctx.fillStyle = LJS.WHITE.toString();
            const L = paintLayers[li];
            const label = (L?.name || `Layer ${li + 1}`)
                + (L?.strokes?.length ? ` · ${L.strokes.length} stroke${L.strokes.length !== 1 ? 's' : ''}` : '');
            ctx.fillText(label, nameRect.left + 6, nameRect.top + nameRect.height / 2);
            ctx.textAlign = 'center';
            ctx.font = '14px sans-serif';
            ctx.fillStyle = paintLayers.length > 1 ? LJS.WHITE.toString() : 'rgba(180,180,180,0.6)';
            ctx.fillText('⊖', delRect.left + delRect.width / 2, delRect.top + delRect.height / 2);
        };
        const displayRows = buildPaintLayerDisplayRows();
        for (let ri = 0; ri < displayRows.length; ri++) {
            const spec = displayRows[ri];
            const rowTop = baseListY + rowIdx * LAYERS_PANEL_ROW_HEIGHT;
            if (spec.kind === 'world') drawPhysicalWorldRow(rowTop);
            else {
                const li = paintLayers.indexOf(spec.layer);
                if (li >= 0) drawLayerRowAt(li, rowTop);
            }
            rowIdx++;
        }
        const insertIdx = paintWorldDividerDrag?.phase === 'dragging' && paintWorldDividerSlot != null
            ? paintWorldDividerSlot
            : paintLayerRowDrag?.phase === 'dragging' && paintLayerDragInsertBefore != null
                ? paintLayerDragInsertBefore
                : null;
        if (insertIdx != null) {
            const yLine = baseListY + insertIdx * LAYERS_PANEL_ROW_HEIGHT - 1;
            ctx.fillStyle = 'rgba(90, 200, 255, 0.65)';
            ctx.fillRect(innerLeft, yLine, innerWidth, 3);
        }
        ctx.restore();
    } else {
        layersPanelLayout = null;
        teardownLayerRenameInput();
        layerRowLastClick = null;
    }
    // Recordings menu panel (when open)
    const RECORDINGS_PANEL_ROW_HEIGHT = 30;
    const RECORDINGS_PANEL_DELETE_WIDTH = 44;
    const RECORDINGS_PANEL_SPLIT_WIDTH = 28;
    const RECORDINGS_PANEL_PAD = 6;
    const RECORDINGS_PANEL_MAX_ROWS = 10;
    const RECORDINGS_FX_BTN_W = 28; // kept for layout compat
    const RECORDINGS_FX_BTNS = ['REV', 'LPF', 'DLY', 'RVB']; // kept for layout compat
    const KNOB_W = 32;
    const KNOB_DEFS = RECORDING_KNOB_DEFS;
    if (ctx && recordingsMenuOpen) {
        const state = mouseRecorderSystem.getState();
        const barDuration = Math.max(0.01, musicTiming.getBarDuration());
        const barRecordings = state.allRecordings || [];
        const totalRows = barRecordings.length;
        const rowCount = Math.min(totalRows, RECORDINGS_PANEL_MAX_ROWS);
        const panelLeft = 0;
        const panelWidth = LJS.mainCanvasSize.x;
        const panelHeight = RECORDINGS_PANEL_PAD * 2 + (rowCount + 1) * RECORDINGS_PANEL_ROW_HEIGHT; // +1 for header
        const panelTop = getFloatingPanelTopBelowPassButton(toolBarTop);
        recordingsPanelLayout = {
            panelRect: { left: panelLeft, top: panelTop, width: panelWidth, height: panelHeight },
            deleteRects: [],
            splitRects: [],
            spectRects: [],
            timelineRects: [],
            clipRects: [],
            rowHit: [],
            knobRects: [],
            recordingCount: barRecordings.length
        };
        ctx.save();
        ctx.fillStyle = 'rgba(0.1,0.1,0.15,0.95)';
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 2;
        ctx.fillRect(panelLeft, panelTop, panelWidth, panelHeight);
        ctx.strokeRect(panelLeft, panelTop, panelWidth, panelHeight);
        ctx.fillStyle = LJS.WHITE.toString();
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const titleY = panelTop + RECORDINGS_PANEL_PAD + RECORDINGS_PANEL_ROW_HEIGHT / 2;
        ctx.fillText('Recordings — drag body=shift · top corners=trim (cyan) · bottom corners=stretch (orange)', panelLeft + RECORDINGS_PANEL_PAD, titleY);
        for (let i = 0; i < barRecordings.length && i < RECORDINGS_PANEL_MAX_ROWS; i++) {
            const barRecord = barRecordings[i];
            const { mouseSummary, spawnSummary } = mouseRecorderSystem.getBarRecordingSummary(barRecord);
            const rowY = panelTop + RECORDINGS_PANEL_PAD + (i + 1) * RECORDINGS_PANEL_ROW_HEIGHT + RECORDINGS_PANEL_ROW_HEIGHT / 2;

            const rowHue = typeof barRecord.trailHue === 'number' ? barRecord.trailHue : (i / Math.max(1, barRecordings.length));
            const rowColor = hsl(rowHue, 0.8, 0.6);
            const loopDur = (typeof barRecord.loopDuration === 'number' && barRecord.loopDuration > 0) ? barRecord.loopDuration : barDuration;
            const rawStart = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
            const phaseOffset = barRecord.phaseOffset || 0;
            const _barOri = musicTiming.getBarOrigin();
            const effectiveStart = (((rawStart - _barOri) + phaseOffset) % barDuration + barDuration) % barDuration;

            const SPEC_BTN_W = 24;
            const delLeft = panelLeft + panelWidth - RECORDINGS_PANEL_PAD - RECORDINGS_PANEL_DELETE_WIDTH;
            const splitLeft = delLeft - RECORDINGS_PANEL_SPLIT_WIDTH - 2;
            const delTop = rowY - RECORDINGS_PANEL_ROW_HEIGHT / 2;
            // Knobs sit between spectrogram btn and split btn
            const knobsTotalW = KNOB_DEFS.length * (KNOB_W + 2);
            const specBtnLeft = splitLeft - RECORDINGS_PANEL_PAD - knobsTotalW - RECORDINGS_PANEL_PAD - SPEC_BTN_W;
            const hasAudioForRow = (() => { const pid = _pedalIdForRecordingIndex(i); return pid != null && pedalAudio.hasAudio(pid); })();

            const timelineLeft = panelLeft + RECORDINGS_PANEL_PAD;
            const timelineRightLimit = specBtnLeft - RECORDINGS_PANEL_PAD;
            const timelineWidth = Math.max(10, timelineRightLimit - timelineLeft);
            const timelineHeight = RECORDINGS_PANEL_ROW_HEIGHT - 4;
            const timelineTop = rowY - timelineHeight / 2;

            // Timeline background: full bar lane
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.fillRect(timelineLeft, timelineTop, timelineWidth, timelineHeight);
            ctx.strokeStyle = 'rgba(255,255,255,0.25)';
            ctx.lineWidth = 1;
            ctx.strokeRect(timelineLeft, timelineTop, timelineWidth, timelineHeight);
            // Tick marks at 25% intervals
            ctx.strokeStyle = 'rgba(255,255,255,0.18)';
            for (const fracTick of [0.25, 0.5, 0.75]) {
                const xTick = timelineLeft + fracTick * timelineWidth;
                ctx.beginPath(); ctx.moveTo(xTick, timelineTop); ctx.lineTo(xTick, timelineTop + timelineHeight); ctx.stroke();
            }
            recordingsPanelLayout.timelineRects.push({ left: timelineLeft, top: timelineTop, width: timelineWidth, height: timelineHeight });

            const srcDur = (typeof barRecord.sourceDuration === 'number' && barRecord.sourceDuration > 0)
                ? barRecord.sourceDuration
                : Math.max(loopDur, _RECORDINGS_MIN_CONTENT_SEC);
            const trS = Math.max(0, barRecord.trimStart ?? 0);
            const trE = Math.max(0, barRecord.trimEnd ?? 0);
            const contentSpan = Math.max(_RECORDINGS_MIN_CONTENT_SEC, srcDur - trS - trE);

            // Clip: loop segment in bar time. Width is capped at 1 bar so nothing overflows the panel.
            // Sub-bar clips show both edges moving during drag; longer clips fill the timeline width.
            const startFrac = effectiveStart / barDuration;
            const widthFrac = Math.min(1, loopDur / barDuration);
            const clipLeft = timelineLeft + startFrac * timelineWidth;
            const clipWidth = Math.max(4, widthFrac * timelineWidth);
            // Visible extents within the timeline (clip may start past the right edge when startFrac > 0)
            const visibleClipLeft = Math.max(clipLeft, timelineLeft);
            const visibleClipRight = Math.min(clipLeft + clipWidth, timelineLeft + timelineWidth);
            const clipTop = timelineTop + 2;
            const clipHeight = timelineHeight - 4;

            const pedalId = _pedalIdForRecordingIndex(i);
            // All clip drawing is clipped to the timeline rect so overflowing clips don't spill right
            ctx.save();
            ctx.beginPath();
            ctx.rect(timelineLeft, timelineTop, timelineWidth, timelineHeight);
            ctx.clip();

            // Fill and waveform (inner clip to clip rect)
            ctx.save();
            ctx.beginPath();
            ctx.rect(clipLeft, clipTop, clipWidth, clipHeight);
            ctx.clip();
            ctx.fillStyle = (mouseSummary?.isGhost && !spawnSummary?.count) ? 'rgba(255,200,120,0.55)' : rowColor.toString();
            ctx.globalAlpha = 0.72;
            ctx.fillRect(clipLeft, clipTop, clipWidth, clipHeight);
            ctx.globalAlpha = 1;
            if (pedalId != null && pedalAudio.hasAudio(pedalId)) {
                const bufDur = pedalAudio.getAudioBufferDuration(pedalId);
                const peakBins = Math.min(_RECORDINGS_WAVE_MAX_BINS, Math.max(64, Math.floor(clipWidth * 2)));
                const peaks = pedalAudio.getWaveformPeaks(pedalId, peakBins);
                if (peaks && bufDur > 0 && contentSpan > 0) {
                    const midY = clipTop + clipHeight / 2;
                    const hMax = (clipHeight - 2) * 0.48;
                    const nCols = Math.min(120, Math.max(12, Math.floor(clipWidth / 2)));
                    const prevBlur = ctx.shadowBlur;
                    const prevColor = ctx.shadowColor;
                    ctx.shadowColor = 'rgba(40, 200, 255, 0.55)';
                    ctx.shadowBlur = 2;
                    ctx.fillStyle = 'rgba(210, 248, 255, 0.95)';
                    for (let ci = 0; ci < nCols; ci++) {
                        const tC = trS + ((ci + 0.5) / nCols) * contentSpan;
                        const amp = Math.min(1, _wavePeakAtBufferTime(peaks, bufDur, tC)) * hMax;
                        const x0 = clipLeft + (ci / nCols) * clipWidth;
                        const xw = Math.max(1, clipWidth / nCols);
                        ctx.fillRect(x0, midY - amp, xw, amp * 2);
                    }
                    ctx.shadowBlur = prevBlur;
                    ctx.shadowColor = prevColor;
                }
            }
            ctx.restore(); // inner clip

            // Trim overlay: darken the trimmed portions so silent clips show trim state clearly
            if ((trS > 0 || trE > 0) && srcDur > 0) {
                const trimLW = (trS / srcDur) * clipWidth;
                const trimRW = (trE / srcDur) * clipWidth;
                ctx.fillStyle = 'rgba(0,0,0,0.5)';
                if (trimLW > 1) ctx.fillRect(clipLeft, clipTop, trimLW, clipHeight);
                if (trimRW > 1) ctx.fillRect(clipLeft + clipWidth - trimRW, clipTop, trimRW, clipHeight);
                // Active-region edge lines
                ctx.strokeStyle = 'rgba(80,240,255,0.7)';
                ctx.lineWidth = 1;
                ctx.beginPath();
                if (trimLW > 1) { ctx.moveTo(clipLeft + trimLW, clipTop); ctx.lineTo(clipLeft + trimLW, clipTop + clipHeight); }
                if (trimRW > 1) { ctx.moveTo(clipLeft + clipWidth - trimRW, clipTop); ctx.lineTo(clipLeft + clipWidth - trimRW, clipTop + clipHeight); }
                ctx.stroke();
            }

            const playRate = contentSpan > 1e-6 ? (contentSpan / Math.max(loopDur, 1e-6)) : 1;
            const isRescaling = recordingsTimelineDrag && recordingsTimelineDrag.index === i
                && (recordingsTimelineDrag.mode === 'rescaleL' || recordingsTimelineDrag.mode === 'rescaleR');
            const barsLong = loopDur / barDuration;
            const overflowSuffix = barsLong > 1.02 ? ` (${barsLong.toFixed(1)}×bar)` : '';
            const durLabel = (isRescaling || Math.abs(playRate - 1) > 0.04)
                ? `${loopDur.toFixed(1)}s · ${playRate.toFixed(2)}×${overflowSuffix}`
                : `${loopDur.toFixed(1)}s${overflowSuffix}`;
            ctx.fillStyle = 'rgba(0,0,0,0.85)';
            ctx.font = '10px sans-serif';
            ctx.textAlign = 'center';
            const labelX = (visibleClipLeft + visibleClipRight) / 2;
            ctx.fillText(durLabel, labelX, clipTop + clipHeight / 2 + 1);
            recordingsPanelLayout.clipRects.push({ left: visibleClipLeft, top: clipTop, width: visibleClipRight - visibleClipLeft, height: clipHeight });

            // Handle zones — clamped to visible region so handles are always reachable
            const HIT_PAD = 5;
            const cornerW = Math.max(16, Math.min(clipWidth * 0.4, 28));
            const halfH = clipHeight / 2;
            const trimTL  = { left: visibleClipLeft - HIT_PAD,              top: clipTop - HIT_PAD,  width: cornerW + HIT_PAD, height: halfH + HIT_PAD };
            const trimTR  = { left: visibleClipRight - cornerW,              top: clipTop - HIT_PAD,  width: cornerW + HIT_PAD, height: halfH + HIT_PAD };
            const scaleBL = { left: visibleClipLeft - HIT_PAD,              top: clipTop + halfH,     width: cornerW + HIT_PAD, height: halfH + HIT_PAD };
            const scaleBR = { left: visibleClipRight - cornerW,              top: clipTop + halfH,     width: cornerW + HIT_PAD, height: halfH + HIT_PAD };
            recordingsPanelLayout.rowHit.push({ index: i, trimTL, trimTR, scaleBL, scaleBR });

            // Active drag detection for this row
            const aDrag = recordingsTimelineDrag;
            const isActiveRow = aDrag && aDrag.index === i;
            const activeTrimL  = isActiveRow && aDrag.mode === 'trimL';
            const activeTrimR  = isActiveRow && aDrag.mode === 'trimR';
            const activeScaleL = isActiveRow && aDrag.mode === 'rescaleL';
            const activeScaleR = isActiveRow && aDrag.mode === 'rescaleR';

            // Draw colored handle bands (top = cyan/trim, bottom = orange/stretch)
            const TRIM_COL   = activeTrimL || activeTrimR ? 'rgba(80,240,255,0.85)' : 'rgba(80,200,220,0.45)';
            const SCALE_COL  = activeScaleL || activeScaleR ? 'rgba(255,200,60,0.9)' : 'rgba(220,160,40,0.45)';
            const bandW = Math.max(8, cornerW * 0.55);
            // Top-left trim band
            ctx.fillStyle = activeTrimL ? 'rgba(80,240,255,0.85)' : TRIM_COL;
            ctx.fillRect(visibleClipLeft, clipTop, bandW, halfH);
            // Top-right trim band
            ctx.fillStyle = activeTrimR ? 'rgba(80,240,255,0.85)' : TRIM_COL;
            ctx.fillRect(visibleClipRight - bandW, clipTop, bandW, halfH);
            // Bottom-left scale band
            ctx.fillStyle = activeScaleL ? 'rgba(255,200,60,0.9)' : SCALE_COL;
            ctx.fillRect(visibleClipLeft, clipTop + halfH, bandW, halfH);
            // Bottom-right scale band
            ctx.fillStyle = activeScaleR ? 'rgba(255,200,60,0.9)' : SCALE_COL;
            ctx.fillRect(visibleClipRight - bandW, clipTop + halfH, bandW, halfH);
            // Divider line between top/bottom halves
            ctx.strokeStyle = 'rgba(0,0,0,0.35)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(visibleClipLeft, clipTop + halfH); ctx.lineTo(visibleClipLeft + bandW, clipTop + halfH);
            ctx.moveTo(visibleClipRight - bandW, clipTop + halfH); ctx.lineTo(visibleClipRight, clipTop + halfH);
            ctx.stroke();
            // Clip outline (only the visible portion)
            ctx.strokeStyle = 'rgba(0,0,0,0.75)';
            ctx.lineWidth = isActiveRow ? 1.5 : 1;
            ctx.strokeRect(visibleClipLeft, clipTop, visibleClipRight - visibleClipLeft, clipHeight);

            ctx.restore(); // outer timeline clip

            // Row index label left of timeline
            ctx.fillStyle = LJS.WHITE.toString();
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`#${i + 1}`, timelineLeft + 2, rowY);

            // Spectrogram button (only for recordings with audio)
            const spectBtnRect = { left: specBtnLeft, top: delTop, width: SPEC_BTN_W, height: RECORDINGS_PANEL_ROW_HEIGHT };
            recordingsPanelLayout.spectRects.push(hasAudioForRow ? spectBtnRect : null);
            if (hasAudioForRow) {
                ctx.fillStyle = 'rgba(20,60,90,0.9)';
                ctx.strokeStyle = 'rgba(80,180,255,0.7)';
                ctx.lineWidth = 1;
                ctx.fillRect(specBtnLeft, delTop, SPEC_BTN_W, RECORDINGS_PANEL_ROW_HEIGHT);
                ctx.strokeRect(specBtnLeft, delTop, SPEC_BTN_W, RECORDINGS_PANEL_ROW_HEIGHT);
                ctx.fillStyle = 'rgba(140,220,255,0.95)';
                ctx.font = '13px sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('≋', specBtnLeft + SPEC_BTN_W / 2, rowY);
            }

            // Knob controls: VOL + REV toggle + FX params — drag up/down to adjust
            if (!recordingsPanelLayout.knobRects) recordingsPanelLayout.knobRects = [];
            const fxEffects = hasAudioForRow ? pedalAudio.getEffects(pedalId) : null;
            const knobRowRects = [];
            // Pack knobs right-to-left from splitLeft
            let knobRight = splitLeft - RECORDINGS_PANEL_PAD;
            const knobH = RECORDINGS_PANEL_ROW_HEIGHT - 9; // reserve 9px at bottom for group labels
            const knobTop = delTop;
            const groupLabelY = delTop + RECORDINGS_PANEL_ROW_HEIGHT - 5; // center of reserved strip
            const groupSpans = {}; // group → { left, right, color, label }
            for (let ki = KNOB_DEFS.length - 1; ki >= 0; ki--) {
                const knob = KNOB_DEFS[ki];
                const kLeft = knobRight - KNOB_W;
                knobRight = kLeft - 2;
                const kRect = { left: kLeft, top: knobTop, width: KNOB_W, height: RECORDINGS_PANEL_ROW_HEIGHT, knobIndex: ki };

                const value = _knobGetValue(knob, barRecord, pedalId);
                const norm = knob.toggle ? (value ? 1 : 0) : _knobNorm(knob, value);
                const isDragging = _fxKnobDrag && _fxKnobDrag.knob === knob && _fxKnobDrag.rowIndex === i;

                // Background
                ctx.fillStyle = isDragging ? 'rgba(10,30,60,0.95)' : 'rgba(18,20,30,0.9)';
                ctx.strokeStyle = isDragging ? 'rgba(0,200,255,0.9)' : 'rgba(120,130,160,0.35)';
                ctx.lineWidth = isDragging ? 1.5 : 1;
                ctx.fillRect(kLeft, knobTop, KNOB_W, knobH);
                ctx.strokeRect(kLeft, knobTop, KNOB_W, knobH);

                // Fill bar (bottom-up)
                const fillH = norm * (knobH - 2);
                const fillColor = knob.toggle
                    ? (value ? 'rgba(80,240,120,0.75)' : 'rgba(60,65,80,0.5)')
                    : (knob.id === 'vol' ? 'rgba(60,140,255,0.65)' :
                       knob.group === 'lpf' ? 'rgba(255,200,60,0.6)' :
                       knob.group === 'dly' ? 'rgba(180,80,255,0.6)' :
                       'rgba(60,200,180,0.6)');
                if (fillH > 0) {
                    ctx.fillStyle = fillColor;
                    ctx.fillRect(kLeft + 1, knobTop + knobH - 1 - fillH, KNOB_W - 2, fillH);
                }

                // Label (top)
                ctx.fillStyle = isDragging ? 'rgba(140,220,255,0.95)' : 'rgba(180,185,210,0.75)';
                ctx.font = '8px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillText(knob.label, kLeft + KNOB_W / 2, knobTop + 2);

                // Value text (center) — dark pill behind text so it's readable over any fill color
                if (!knob.toggle) {
                    ctx.font = '8px monospace';
                    ctx.textBaseline = 'middle';
                    const valLabel = _knobValueLabel(knob, value);
                    const valX = kLeft + KNOB_W / 2;
                    const valY = knobTop + knobH * 0.62;
                    const valW = ctx.measureText(valLabel).width + 4;
                    const valH = 10;
                    ctx.fillStyle = isDragging ? 'rgba(5,15,30,0.88)' : 'rgba(20,18,14,0.82)';
                    ctx.fillRect(valX - valW / 2, valY - valH / 2, valW, valH);
                    ctx.fillStyle = isDragging ? 'rgba(200,240,255,0.95)' : 'rgba(210,215,200,0.9)';
                    ctx.fillText(valLabel, valX, valY);
                }
                ctx.textBaseline = 'middle'; // reset

                // Accumulate group span
                if (knob.group) {
                    const gColor = knob.group === 'lpf' ? 'rgba(255,200,60,0.85)' : 'rgba(180,80,255,0.85)';
                    const gLabel = knob.group === 'lpf' ? 'LPF' : 'DLY';
                    if (!groupSpans[knob.group]) {
                        groupSpans[knob.group] = { left: kLeft, right: kLeft + KNOB_W, color: gColor, label: gLabel };
                    } else {
                        groupSpans[knob.group].left = Math.min(groupSpans[knob.group].left, kLeft);
                        groupSpans[knob.group].right = Math.max(groupSpans[knob.group].right, kLeft + KNOB_W);
                    }
                }

                knobRowRects.push(kRect);
            }
            // Draw group underline + label in the reserved bottom strip
            ctx.font = '7px sans-serif';
            ctx.textBaseline = 'middle';
            for (const gs of Object.values(groupSpans)) {
                ctx.fillStyle = gs.color;
                ctx.fillRect(gs.left, knobTop + knobH + 1, gs.right - gs.left, 2);
                ctx.textAlign = 'center';
                ctx.fillText(gs.label, (gs.left + gs.right) / 2, groupLabelY);
            }
            recordingsPanelLayout.knobRects.push(knobRowRects.reverse());

            // Split button (✂ at current playhead position)
            recordingsPanelLayout.splitRects.push({
                left: splitLeft, top: delTop, width: RECORDINGS_PANEL_SPLIT_WIDTH, height: RECORDINGS_PANEL_ROW_HEIGHT
            });
            ctx.fillStyle = 'rgba(20,40,60,0.85)';
            ctx.strokeStyle = 'rgba(120,200,255,0.7)';
            ctx.lineWidth = 1;
            ctx.fillRect(splitLeft, delTop, RECORDINGS_PANEL_SPLIT_WIDTH, RECORDINGS_PANEL_ROW_HEIGHT);
            ctx.strokeRect(splitLeft, delTop, RECORDINGS_PANEL_SPLIT_WIDTH, RECORDINGS_PANEL_ROW_HEIGHT);
            ctx.fillStyle = 'rgba(180,230,255,0.95)';
            ctx.font = '15px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('✂', splitLeft + RECORDINGS_PANEL_SPLIT_WIDTH / 2, rowY);

            // Delete button
            recordingsPanelLayout.deleteRects.push({
                left: delLeft, top: delTop, width: RECORDINGS_PANEL_DELETE_WIDTH, height: RECORDINGS_PANEL_ROW_HEIGHT
            });
            ctx.fillStyle = 'rgba(0.5,0.2,0.1,0.8)';
            ctx.strokeStyle = 'rgba(255,180,100,0.8)';
            ctx.lineWidth = 1;
            ctx.fillRect(delLeft, delTop, RECORDINGS_PANEL_DELETE_WIDTH, RECORDINGS_PANEL_ROW_HEIGHT);
            ctx.strokeRect(delLeft, delTop, RECORDINGS_PANEL_DELETE_WIDTH, RECORDINGS_PANEL_ROW_HEIGHT);
            ctx.fillStyle = LJS.WHITE.toString();
            ctx.font = '13px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Delete', delLeft + RECORDINGS_PANEL_DELETE_WIDTH / 2, rowY);
            ctx.textAlign = 'left';
        }
        if (totalRows === 0) {
            ctx.fillStyle = 'rgba(180,180,180,0.8)';
            ctx.fillText('No recordings', panelLeft + RECORDINGS_PANEL_PAD, panelTop + RECORDINGS_PANEL_PAD + RECORDINGS_PANEL_ROW_HEIGHT + RECORDINGS_PANEL_ROW_HEIGHT / 2);
        }
        ctx.restore();
    } else {
        recordingsPanelLayout = null;
    }

    // Symbol Editor (dedicated panel replacing old small list)
    if (ctx && _symbolsPanelOpen) {
        _drawSymbolEditor(ctx, toolBarTop);
    } else {
        _symbolsPanelLayout = null;
    }

    y = getFloatingPanelTopBelowPassButton(toolBarTop) + 4;
    if (LJS.keyIsDown('KeyH')) {
        drawText(`Events: ${state.currentEvents.length} | Recordings: ${state.allRecordings.length}`, 22);
        drawText(`Bar ${musicTiming.getBarNumber()} | Time ${musicTiming.getCurrentBarTime().toFixed(2)} / ${musicTiming.getBarDuration()}`, 22);
        const recordingStatus = isRecordingEnabled() ? 'ON' : 'OFF';
        drawText(state.isReplaying ? `Replaying (record: ${recordingStatus})` : `Recording: ${recordingStatus}`, 22);
        drawText('Playhead: yellow line scans left→right; playhead sound is toggleable in Audio→Playhead', 18);
        drawText('S = Bar time → 0, restart replay cursors/spawns, playhead → first note', 18);
        drawText('F = Pause/unpause physics + recordings (grab any value to unpause; ✂ in recordings panel = split at playhead)', 18);
        drawText('P / 🏈 = Pass (checkpoint + 4s from now) | ▶▶ replay = commit + seek to first event (skip silence) | Hold mouse at bar end → bar 2×', 18);
        drawText('⏪ REWIND = checkpoint restores at bar end (recording made this bar) | ▶ RIDE = physics persists (no recording this bar)', 18);
        drawText('Tools: Poke | Copy-grab (〃) | Erase | Pin | Home | No-poke (🚫👆) | Walls | Tunnel | Slide | Lava | Spring | Water wheel | Adjust (🎛️ wheel) | Move (↕️ walls / wheel / replay). Second row: brush 🖌️, hard / soft / oval, ⤡ size (drag), paint eraser 🥑, layers 🥞. Undo: last draw, spawn, or erase. Empty undo restores the physics snapshot.', 18);
        drawText('Record ●: click the red circle to capture a looping camera clip (tiny frames, drops an in-world display). Pedals record mouse.', 18);
        drawText('Left = Grab (Poke or 〃 copy-grab) | Arrows = Change scene', 18);
        drawText('M = Start typing | Tab or Enter = Spawn at cursor | `op = operator (e.g. `= `+ `< `copy `in `out `module) | Escape = Cancel', 18);
        drawText('Whistle: L/U = calibrate (low/high) | Hold N, whistle, release = spawn (1–9 = note C4–D5, 0/10 = number). Keys 1–9 = spawn note at cursor (Tone.js sampler piano range).', 18);
        const cal = whistlePitch.getCalibration();
        const pitchHz = whistlePitch.getCurrentPitchHz();
        const calStr = whistlePitch.isCalibrated()
            ? `Pitch 0–10: low=${cal.lowHz.toFixed(0)} Hz, high=${cal.highHz.toFixed(0)} Hz`
            : 'Calibrate with L (low) then U (high)';
        drawText(calStr, 18);
        if (pitchHz != null) {
            const note = whistlePitch.getCurrentPitchNote();
            const noteStr = note ? ` (${note.name}${note.octave}${note.cents !== 0 ? ` ${note.cents > 0 ? '+' : ''}${note.cents.toFixed(0)}¢` : ''})` : '';
            drawText(`Current: ${pitchHz.toFixed(1)} Hz${noteStr}`, 18);
        }
    }
    if (typingModeActive) {
        const buf = getTypingBuffer();
        drawText(`Typing: "${buf}" | Tab or Enter to spawn`, 20);
    }
    if (getCurrentLevelTag() === 'NOT' && notPuzzlePanelVisible) {
        const panelWidth = 260;
        const panelHeight = 90;
        const cw = LJS.mainCanvasSize.x;
        const ch = LJS.mainCanvasSize.y;
        const panelX = cw - panelWidth - 20;
        const panelY = 20;
        if (ctx) {
            ctx.save();
            ctx.fillStyle = 'rgba(0,0,0,0.8)';
            ctx.strokeStyle = 'rgba(255,255,255,0.5)';
            ctx.lineWidth = 1.5;
            ctx.fillRect(panelX, panelY, panelWidth, panelHeight);
            ctx.strokeRect(panelX, panelY, panelWidth, panelHeight);
            ctx.fillStyle = '#fff';
            ctx.font = '13px system-ui, sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText('NOT puzzle test cases', panelX + 10, panelY + 8);
            const headersY = panelY + 28;
            ctx.font = '12px monospace';
            ctx.fillText('In', panelX + 10, headersY);
            ctx.fillText('Expected', panelX + 40, headersY);
            ctx.fillText('Actual', panelX + 130, headersY);
            ctx.fillText('Status', panelX + 200, headersY);
            const rows = NOT_PUZZLE_TESTS;
            for (let i = 0; i < rows.length; i++) {
                const rowY = headersY + 16 + i * 16;
                const test = rows[i];
                const result = notPuzzleResults[i];
                const inputStr = String(test.input);
                const expectedStr = String(test.expected);
                const actualStr = result.actual === null ? '?' : String(result.actual);
                const ok = result.actual !== null && !!result.passed;
                ctx.fillStyle = '#ccc';
                ctx.fillText(inputStr, panelX + 10, rowY);
                ctx.fillText(expectedStr, panelX + 40, rowY);
                ctx.fillText(actualStr, panelX + 130, rowY);
                ctx.fillStyle = result.actual === null ? '#999' : (ok ? '#5fdf5f' : '#ff6666');
                const status = result.actual === null ? '—' : (ok ? 'OK' : 'Wrong');
                ctx.fillText(status, panelX + 200, rowY);
            }
            // "Run tests" button at bottom of panel
            const buttonY = panelY + panelHeight - 22;
            const buttonX = panelX + 10;
            const buttonW = 90;
            const buttonH = 16;
            ctx.fillStyle = notPuzzleIsRunning ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.08)';
            ctx.fillRect(buttonX, buttonY, buttonW, buttonH);
            ctx.strokeStyle = 'rgba(255,255,255,0.4)';
            ctx.strokeRect(buttonX, buttonY, buttonW, buttonH);
            ctx.fillStyle = '#fff';
            ctx.font = '11px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(notPuzzleIsRunning ? 'Running…' : 'Run tests', buttonX + buttonW / 2, buttonY + buttonH / 2);
            ctx.restore();
        }
    }
    // Live clip PIP while the camera button is armed
    if (ctx && clipRecording) {
        const cs = LJS.mainCanvasSize;
        const pw = 160, ph = 90, pad = 12;
        const px = cs.x - pw - pad, py = cs.y - ph - pad - 48;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(px - 4, py - 18, pw + 8, ph + 24);
        ctx.fillStyle = clipRecording ? '#ff4444' : '#ccc';
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(`REC ${clipFrames.length}f`, px, py - 14);
        const src = clipFrames[clipFrames.length - 1];
        if (src) {
            if (!_clipPipImg) _clipPipImg = new Image();
            if (_clipPipImg.src !== src) _clipPipImg.src = src;
            if (_clipPipImg.complete && _clipPipImg.naturalWidth) {
                ctx.drawImage(_clipPipImg, px, py, pw, ph);
            }
        }
        ctx.strokeStyle = '#ff4444';
        ctx.lineWidth = 2;
        ctx.strokeRect(px, py, pw, ph);
        ctx.restore();
    }
    // On-screen console: recent errors in red; linger, then sink and fade out
    const now = evalConsoleNow();
    const stillVisible = [];
    for (const entry of evalConsoleMessages) {
        const { done, yOffset, alpha } = evalConsoleDrawState(entry, now);
        if (done) continue;
        stillVisible.push(entry);
        LJS.drawTextScreen(entry.text, vec2(EVAL_CONSOLE_X, y + yOffset), 18, hsl(0, 0.85, 0.55, alpha), 18 * 0.08, hsl(0, 0, 0, alpha), 'left');
        y += EVAL_CONSOLE_LINE_H;
    }
    evalConsoleMessages = stillVisible;

    // FFT and waveform (Tone.js): only while mic is open
    const status = whistlePitch.getStatus();
    const micOpen = status.micOpen;
    const fftResult = micOpen ? whistlePitch.getFFTData() : null;
    const waveformResult = micOpen ? whistlePitch.getWaveformData() : null;
    const level = micOpen ? whistlePitch.getLevel() : null;
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    const margin = 20;
    const fftHeight = 36;
    const waveformHeight = 24;
    const bottom = ch - margin;
    const fftTop = bottom - fftHeight;
    const waveformTop = fftTop - waveformHeight - 8;

    if (micOpen && fftResult && ctx) {
        const { data: fftData, binCount } = fftResult;
        const barCount = Math.min(128, binCount);
        const step = Math.max(1, (binCount / barCount) | 0);
        const areaWidth = cw - margin * 2;
        const barWidth = Math.max(1, (areaWidth / barCount) - 1);
        const dbMin = -70;
        const dbMax = 0;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(margin, fftTop, areaWidth, fftHeight);
        for (let i = 0; i < barCount; i++) {
            const bin = Math.min((i * step) | 0, binCount - 1);
            const db = fftData[bin];
            const norm = db <= dbMin ? 0 : Math.min(1, (db - dbMin) / (dbMax - dbMin));
            const barH = norm * (fftHeight - 2);
            const x = margin + (i / barCount) * areaWidth;
            const y = fftTop + fftHeight - 1 - barH;
            ctx.fillStyle = LJS.hsl(0.55 - norm * 0.3, 0.8, 0.5).toString();
            ctx.fillRect(x, y, barWidth, barH);
        }
        ctx.restore();
    }

    if (micOpen && waveformResult && ctx) {
        const { data: wfData, length: wfLen } = waveformResult;
        const areaWidth = cw - margin * 2;
        ctx.save();
        ctx.strokeStyle = LJS.hsl(0.1, 0.8, 0.6).toString();
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < wfLen; i++) {
            const x = margin + (i / (wfLen - 1)) * areaWidth;
            const y = waveformTop + waveformHeight / 2 - (wfData[i] * (waveformHeight / 2 - 2));
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
    }

    if (micOpen && ctx) {
        const statusY = waveformTop - 16;
        const statusStr = `Mic: ${(level != null && typeof level === 'number' ? level.toFixed(2) : '0.00')} ${(level > 0 ? '' : '(no signal?)')}`;
        ctx.save();
        ctx.font = '14px monospace';
        ctx.fillStyle = level > 0 ? LJS.hsl(0.3, 0.8, 0.5).toString() : 'rgba(255,255,255,0.7)';
        ctx.fillText(statusStr, margin, statusY);
        ctx.restore();
    }
    if (micOpen && typeof level === 'number' && ctx) {
        const levelNorm = Math.min(1, Math.max(0, level));
        const meterWidth = 60;
        const meterX = cw - margin - meterWidth;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(meterX, waveformTop, meterWidth, waveformHeight);
        ctx.fillStyle = LJS.hsl(0.3, 0.8, 0.5).toString();
        ctx.fillRect(meterX, waveformTop + (1 - levelNorm) * waveformHeight, meterWidth, levelNorm * waveformHeight);
        ctx.restore();
    }

    // Draw-wall preview: line from drag start to current mouse
    if (cursorTool === 'draw-wall' && drawWallStart) {
        LJS.drawLine(drawWallStart, LJS.mousePos, 0.12, hsl(0.54, 1, 0.65, 0.85));
    }
    // Draw-slide preview: polyline through samples plus rubber band to cursor
    if (cursorTool === 'draw-slide' && slideWallPoints && slideWallPoints.length > 0) {
        const previewColor = hsl(0.54, 1, 0.62, 0.85);
        for (let i = 0; i < slideWallPoints.length - 1; i++) {
            LJS.drawLine(slideWallPoints[i], slideWallPoints[i + 1], 0.1, previewColor);
        }
        const last = slideWallPoints[slideWallPoints.length - 1];
        LJS.drawLine(last, LJS.mousePos, 0.1, previewColor);
    }
    // Draw-lava preview: line from drag start to current mouse
    if (cursorTool === 'draw-lava' && drawLavaStart) {
        LJS.drawLine(drawLavaStart, LJS.mousePos, 0.14, hsl(0.08, 0.9, 0.55, 0.9));
    }
    // Draw-water-wheel preview: circle radius from center to cursor
    if (cursorTool === 'draw-water-wheel' && waterWheelDragStart) {
        const c = waterWheelDragStart;
        const p = LJS.mousePos;
        const r = c.distance(p);
        if (r >= 0.08) {
            const previewColor = hsl(0.52, 1, 0.65, 0.85);
            LJS.drawLine(c, p, 0.08, previewColor);
            const segs = 48;
            for (let i = 0; i < segs; i++) {
                const a0 = (i / segs) * Math.PI * 2;
                const a1 = ((i + 1) / segs) * Math.PI * 2;
                LJS.drawLine(
                    vec2(c.x + Math.cos(a0) * r, c.y + Math.sin(a0) * r),
                    vec2(c.x + Math.cos(a1) * r, c.y + Math.sin(a1) * r),
                    0.06,
                    previewColor
                );
            }
        }
    }
    // Draw-tunnel preview: two parallel lines offset from segment
    if (cursorTool === 'draw-tunnel' && drawWallStart) {
        const p1 = drawWallStart;
        const p2 = LJS.mousePos;
        const len = p1.distance(p2);
        if (len >= 0.1) {
            const perpX = -(p2.y - p1.y) / len;
            const perpY = (p2.x - p1.x) / len;
            const halfGap = getTunnelHalfGap();
            const leftA = vec2(p1.x + perpX * halfGap, p1.y + perpY * halfGap);
            const leftB = vec2(p2.x + perpX * halfGap, p2.y + perpY * halfGap);
            const rightA = vec2(p1.x - perpX * halfGap, p1.y - perpY * halfGap);
            const rightB = vec2(p2.x - perpX * halfGap, p2.y - perpY * halfGap);
            const tunnelPreviewColor = hsl(0.54, 1, 0.65, 0.85);
            LJS.drawLine(leftA, leftB, 0.12, tunnelPreviewColor);
            LJS.drawLine(rightA, rightB, 0.12, tunnelPreviewColor);
        }
    }

    // Draw-spring preview: spring line from drag start to current mouse
    if (cursorTool === 'draw-spring' && drawSpringStart) {
        drawSpringLine(drawSpringStart, LJS.mousePos, 0.1, hsl(0.55, 1, 0.68, 0.9));
    }

    // Symbol-spawn: hover preview (1:1 with slice handles) or drag preview (9-piece scaled)
    if (cursorTool === 'symbol-spawn') {
        const sym = _getActiveSymbol();
        if (sym) {
            const mx = LJS.mousePos.x, my = LJS.mousePos.y;
            const previewColor = hsl(0.6, 0.7, 0.65, 0.55);
            const sliceLineColor = hsl(0.12, 0.9, 0.7, 0.7); // orange for slice lines
            const handleColor   = hsl(0.12, 0.9, 0.85, 0.9);
            const handleEditing = hsl(0.05, 1.0, 0.7, 1.0);

            if (_symbolSpawnDragStart) {
                // ── Drag preview: show 9-piece scaled ghost ──────────────────────
                const rawW = Math.abs(mx - _symbolSpawnDragStart.x);
                const rawH = Math.abs(my - _symbolSpawnDragStart.y);
                const snapW = _snapSymbolDim(rawW, sym.captureWidth);
                const snapH = _snapSymbolDim(rawH, sym.captureHeight);
                const spawnW = snapW.value, spawnH = snapH.value;
                const dragLeft = _symbolSpawnDragStart.x < mx;
                const dragDown = _symbolSpawnDragStart.y < my;
                const spawnX = dragLeft ? _symbolSpawnDragStart.x : _symbolSpawnDragStart.x - spawnW;
                const spawnY = dragDown ? _symbolSpawnDragStart.y : _symbolSpawnDragStart.y - spawnH;
                if (spawnW > 0.05 && spawnH > 0.05) {
                    const np = sym.sliceX && sym.sliceY ? {
                        sliceX: sym.sliceX, sliceY: sym.sliceY,
                        capW: sym.captureWidth, capH: sym.captureHeight,
                        targetW: spawnW, targetH: spawnH
                    } : null;
                    const sx = sym.captureWidth > 0 ? spawnW / sym.captureWidth : 1;
                    const sy = sym.captureHeight > 0 ? spawnH / sym.captureHeight : 1;
                    const mapX = np ? x => apply9piece(x, np.sliceX[0], np.sliceX[1], np.capW, np.targetW) + spawnX
                                    : x => x * sx + spawnX;
                    const mapY = np ? y => apply9piece(y, np.sliceY[0], np.sliceY[1], np.capH, np.targetH) + spawnY
                                    : y => y * sy + spawnY;
                    for (const e of sym.objects) {
                        if (e.worldP1 && e.worldP2) {
                            LJS.drawLine(vec2(mapX(e.worldP1.x), mapY(e.worldP1.y)),
                                         vec2(mapX(e.worldP2.x), mapY(e.worldP2.y)), 0.1, previewColor);
                        } else if (e.pos) {
                            LJS.drawRect(vec2(mapX(e.pos.x), mapY(e.pos.y)), vec2(0.7, 0.5), previewColor);
                        }
                    }
                    // Bounding box (snap highlight)
                    const cxSnap = snapW.snapped ? hsl(0.15, 0.9, 0.85, 0.85) : hsl(0.6, 0.5, 0.7, 0.35);
                    const cySnap = snapH.snapped ? hsl(0.15, 0.9, 0.85, 0.85) : hsl(0.6, 0.5, 0.7, 0.35);
                    LJS.drawLine(vec2(spawnX, spawnY), vec2(spawnX + spawnW, spawnY), 0.06, cySnap);
                    LJS.drawLine(vec2(spawnX + spawnW, spawnY), vec2(spawnX + spawnW, spawnY + spawnH), 0.06, cxSnap);
                    LJS.drawLine(vec2(spawnX + spawnW, spawnY + spawnH), vec2(spawnX, spawnY + spawnH), 0.06, cySnap);
                    LJS.drawLine(vec2(spawnX, spawnY + spawnH), vec2(spawnX, spawnY), 0.06, cxSnap);
                    // 9-piece grid lines during drag
                    if (np) {
                        const lx0 = mapX(np.sliceX[0]), lx1 = mapX(np.sliceX[1]);
                        const ly0 = mapY(np.sliceY[0]), ly1 = mapY(np.sliceY[1]);
                        LJS.drawLine(vec2(lx0, spawnY), vec2(lx0, spawnY + spawnH), 0.05, sliceLineColor);
                        LJS.drawLine(vec2(lx1, spawnY), vec2(lx1, spawnY + spawnH), 0.05, sliceLineColor);
                        LJS.drawLine(vec2(spawnX, ly0), vec2(spawnX + spawnW, ly0), 0.05, sliceLineColor);
                        LJS.drawLine(vec2(spawnX, ly1), vec2(spawnX + spawnW, ly1), 0.05, sliceLineColor);
                    }
                }
            } else {
                // ── Hover preview: 1:1 scale at cursor, slice handles visible ────
                const ox = mx, oy = my;
                const cw = sym.captureWidth, ch = sym.captureHeight;
                // Semi-transparent background
                LJS.drawRect(vec2(ox + cw / 2, oy + ch / 2), vec2(cw, ch), hsl(0, 0, 0.08, 0.45));
                // Draw object ghosts
                for (const e of sym.objects) {
                    if (e.worldP1 && e.worldP2) {
                        LJS.drawLine(vec2(e.worldP1.x + ox, e.worldP1.y + oy),
                                     vec2(e.worldP2.x + ox, e.worldP2.y + oy), 0.1, previewColor);
                    } else if (e.pos) {
                        LJS.drawRect(vec2(e.pos.x + ox, e.pos.y + oy), e.size ? vec2(e.size.x, e.size.y) : vec2(0.7, 0.5), previewColor);
                    }
                }
                // AABB outline
                LJS.drawLine(vec2(ox, oy), vec2(ox + cw, oy), 0.05, hsl(0.6, 0.4, 0.6, 0.3));
                LJS.drawLine(vec2(ox + cw, oy), vec2(ox + cw, oy + ch), 0.05, hsl(0.6, 0.4, 0.6, 0.3));
                LJS.drawLine(vec2(ox + cw, oy + ch), vec2(ox, oy + ch), 0.05, hsl(0.6, 0.4, 0.6, 0.3));
                LJS.drawLine(vec2(ox, oy + ch), vec2(ox, oy), 0.05, hsl(0.6, 0.4, 0.6, 0.3));
                // Slice lines
                if (sym.sliceX && sym.sliceY) {
                    LJS.drawLine(vec2(ox + sym.sliceX[0], oy), vec2(ox + sym.sliceX[0], oy + ch), 0.05, sliceLineColor);
                    LJS.drawLine(vec2(ox + sym.sliceX[1], oy), vec2(ox + sym.sliceX[1], oy + ch), 0.05, sliceLineColor);
                    LJS.drawLine(vec2(ox, oy + sym.sliceY[0]), vec2(ox + cw, oy + sym.sliceY[0]), 0.05, sliceLineColor);
                    LJS.drawLine(vec2(ox, oy + sym.sliceY[1]), vec2(ox + cw, oy + sym.sliceY[1]), 0.05, sliceLineColor);
                    // Slice handles: crosshair only (no background square)
                    const handles = getSliceHandles(sym, ox, oy);
                    const editingHandle = _sliceEditDrag;
                    for (const h of handles) {
                        const isEditing = editingHandle && editingHandle.axis === h.axis && editingHandle.index === h.index;
                        const tickColor = isEditing ? handleEditing : hsl(0, 0, 1, 0.7);
                        const tickLen = SLICE_HANDLE_RADIUS * 0.8;
                        LJS.drawLine(vec2(h.wx - tickLen, h.wy), vec2(h.wx + tickLen, h.wy), 0.04, tickColor);
                        LJS.drawLine(vec2(h.wx, h.wy - tickLen), vec2(h.wx, h.wy + tickLen), 0.04, tickColor);
                    }
                }
                // Label
                const labelCtx = LJS.mainContext;
                if (labelCtx) {
                    const sp = LJS.worldToScreen(vec2(ox + cw / 2, oy + ch + 0.3));
                    labelCtx.save();
                    labelCtx.font = '11px sans-serif';
                    labelCtx.fillStyle = 'rgba(200,220,255,0.8)';
                    labelCtx.textAlign = 'center';
                    labelCtx.textBaseline = 'top';
                    labelCtx.fillText(`${sym.name}  drag to spawn · drag ◆ to edit slices`, sp.x, sp.y);
                    labelCtx.restore();
                }
            }
        }
    }
    // Handwrite tool: draw ink strokes as screen-space overlay
    if (cursorTool === 'handwrite' || _hwStrokes.length > 0 || _hwCurrentPts) {
        const _hwAll = [..._hwStrokes, ...(_hwCurrentPts ? [{ pts: _hwCurrentPts }] : [])];
        if (_hwAll.length > 0) {
            ctx.save();
            ctx.strokeStyle = 'rgba(50,80,255,0.88)';
            ctx.lineWidth = 2.5;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            for (const { pts } of _hwAll) {
                if (pts.length < 2) continue;
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
                ctx.stroke();
            }
            const guide = _hwLetterSplitGuide(_hwAll);
            if (guide) {
                const pad = 8;
                const y0 = guide.y0 - pad, y1 = guide.y1 + pad;
                ctx.strokeStyle = 'rgba(255, 180, 60, 0.9)';
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 3]);
                ctx.beginPath();
                ctx.moveTo(guide.x, y0);
                ctx.lineTo(guide.x, y1);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(guide.box.maxX, y1);
                ctx.lineTo(guide.x, y1);
                ctx.stroke();
            }
            ctx.restore();
        }
    }

    // FM-note tool overlay: preset selector + piano keyboard diagram
    if (cursorTool === 'fm-note') {
        const fmCtx = LJS.mainContext;
        if (fmCtx) {
            fmCtx.save();

            // ── Preset selector bar ───────────────────────────────────────────
            const presets = fmSynth.getPresetNames();
            const btnW = 64, btnH = 20, btnGap = 3;
            const totalW = presets.length * (btnW + btnGap) - btnGap;
            const startX = (LJS.mainCanvasSize.x - totalW) / 2;
            const startY = getPaintToolbarRowTop() + TOOL_BAR_BUTTON_HEIGHT + 4;
            fmCtx.font = '11px sans-serif';
            fmCtx.textAlign = 'center';
            fmCtx.textBaseline = 'middle';
            for (let pi = 0; pi < presets.length; pi++) {
                const px = startX + pi * (btnW + btnGap);
                const isActive = presets[pi] === _fmPreset;
                fmCtx.fillStyle = isActive ? 'rgba(60,180,100,0.92)' : 'rgba(30,30,50,0.88)';
                fmCtx.strokeStyle = isActive ? 'rgba(120,255,160,0.8)' : 'rgba(180,180,200,0.35)';
                fmCtx.lineWidth = 1;
                fmCtx.fillRect(px, startY, btnW, btnH);
                fmCtx.strokeRect(px, startY, btnW, btnH);
                fmCtx.fillStyle = isActive ? '#fff' : 'rgba(200,200,220,0.75)';
                fmCtx.fillText(presets[pi].replace(/_/g, ' '), px + btnW / 2, startY + btnH / 2);
            }

            // ── Keyboard diagram (bottom-centre of screen) ────────────────────
            const octLabel = `oct ${_fmOctave >= 0 ? '+' : ''}${_fmOctave}`;
            const _NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
            const noteLabel = (semitone) => {
                const midi = 60 + semitone + _fmOctave * 12;
                const pc = ((midi % 12) + 12) % 12;
                const oct = Math.floor(midi / 12) - 1;
                return _NOTE_NAMES[pc] + oct;
            };
            if (_fmParams.strisoLayout) {
                // Striso / Wicki-Hayden hexagonal grid
                // 3 rows × 10 cols; bottom row (Z) offset most right → up-right = P5 (+7), up-left = P4 (+5)
                const hexR = 18;          // hex circumradius
                const hexW = hexR * Math.sqrt(3);
                const hexH = hexR * 2;
                const rowGap = hexH * 0.75;
                const cols = 10, rows = 3;
                const maxRowOff = (rows - 1) * hexW * 0.5; // = hexW for 3 rows
                const gridW = cols * hexW + maxRowOff;       // centres span + bottom-row offset
                const gridH = (rows - 1) * rowGap + hexH;
                const gx = (LJS.mainCanvasSize.x - gridW) / 2;
                const gy = LJS.mainCanvasSize.y - gridH - 14;

                // Background pill
                const pad = 10;
                fmCtx.fillStyle = 'rgba(18,18,28,0.88)';
                fmCtx.beginPath();
                fmCtx.roundRect(gx - pad, gy - pad - 14, gridW + pad * 2, gridH + pad * 2 + 14, 8);
                fmCtx.fill();

                // Octave label
                fmCtx.fillStyle = 'rgba(180,200,255,0.7)';
                fmCtx.font = '10px monospace';
                fmCtx.textAlign = 'center';
                fmCtx.textBaseline = 'middle';
                fmCtx.fillText(`-/=: octave  (${octLabel})`, gx + gridW / 2, gy - pad - 14 + 8);

                // Draw hexes — sr=0 is Q row (top/high notes), sr=2 is Z row (bottom/low notes)
                for (let sr = 0; sr < rows; sr++) {
                    const rowOffset = sr * hexW * 0.5; // lower rows shift right → upper rows shift left
                    for (let c = 0; c < cols; c++) {
                        const code = _FM_STRISO_ROWS[sr][c];
                        const held = _fmActiveNotes.has(code);
                        const cx = gx + c * hexW + hexW / 2 + rowOffset;
                        const cy = gy + sr * rowGap + hexR;
                        // flat-top hexagon path
                        fmCtx.beginPath();
                        for (let i = 0; i < 6; i++) {
                            const angle = Math.PI / 6 + i * Math.PI / 3; // flat-top
                            const hx = cx + hexR * Math.cos(angle);
                            const hy = cy + hexR * Math.sin(angle);
                            i === 0 ? fmCtx.moveTo(hx, hy) : fmCtx.lineTo(hx, hy);
                        }
                        fmCtx.closePath();
                        fmCtx.fillStyle = held ? 'rgba(80,210,130,0.95)' : 'rgba(38,38,58,0.92)';
                        fmCtx.fill();
                        fmCtx.strokeStyle = held ? 'rgba(140,255,180,0.8)' : 'rgba(140,140,180,0.45)';
                        fmCtx.lineWidth = 1;
                        fmCtx.stroke();
                        // Key label: note name + octave (e.g. "C2", "F#3")
                        fmCtx.fillStyle = held ? '#fff' : 'rgba(200,200,230,0.8)';
                        fmCtx.font = `bold ${Math.round(hexR * 0.52)}px monospace`;
                        fmCtx.textAlign = 'center';
                        fmCtx.textBaseline = 'middle';
                        fmCtx.fillText(noteLabel(_FM_STRISO_KEY_SEMITONE[code]), cx, cy);
                    }
                }
            } else {
                // ── Piano keyboard diagram ────────────────────────────────────
                const WHITE_KEYS = ['KeyA','KeyS','KeyD','KeyF','KeyG','KeyH','KeyJ','KeyK','KeyL','Semicolon'];
                const BLACK_KEYS = [
                    { above: 0, code: 'KeyW' }, { above: 1, code: 'KeyE' },
                    { above: 3, code: 'KeyT' }, { above: 4, code: 'KeyY' }, { above: 5, code: 'KeyU' },
                    { above: 7, code: 'KeyO' }, { above: 8, code: 'KeyP' },
                ];
                const nW = WHITE_KEYS.length;
                const wkW = 28, wkH = 72, bkW = 18, bkH = 44;
                const pianoW = nW * wkW;
                const pianoX = (LJS.mainCanvasSize.x - pianoW) / 2;
                const pianoY = LJS.mainCanvasSize.y - wkH - 14;

                const pad = 10;
                fmCtx.fillStyle = 'rgba(18,18,28,0.88)';
                fmCtx.beginPath();
                fmCtx.roundRect(pianoX - pad, pianoY - pad, pianoW + pad * 2, wkH + pad * 2, 8);
                fmCtx.fill();

                fmCtx.fillStyle = 'rgba(180,200,255,0.7)';
                fmCtx.font = '10px monospace';
                fmCtx.textAlign = 'center';
                fmCtx.fillText(`Z/X: octave  (${octLabel})`, pianoX + pianoW / 2, pianoY - pad + 4);

                for (let wi = 0; wi < nW; wi++) {
                    const code = WHITE_KEYS[wi];
                    const x = pianoX + wi * wkW;
                    const held = _fmActiveNotes.has(code);
                    fmCtx.fillStyle = held ? 'rgba(100,220,140,0.95)' : 'rgba(240,240,245,0.95)';
                    fmCtx.strokeStyle = 'rgba(60,60,80,0.8)';
                    fmCtx.lineWidth = 1;
                    fmCtx.fillRect(x, pianoY, wkW - 1, wkH);
                    fmCtx.strokeRect(x, pianoY, wkW - 1, wkH);
                    fmCtx.fillStyle = held ? '#fff' : 'rgba(80,80,100,0.8)';
                    fmCtx.font = '9px monospace';
                    fmCtx.textAlign = 'center';
                    fmCtx.textBaseline = 'bottom';
                    fmCtx.fillText(noteLabel(_FM_KEY_SEMITONE[code]), x + (wkW - 1) / 2, pianoY + wkH - 2);
                }
                for (const bk of BLACK_KEYS) {
                    const x = pianoX + bk.above * wkW + wkW - bkW / 2;
                    const held = _fmActiveNotes.has(bk.code);
                    fmCtx.fillStyle = held ? 'rgba(60,200,110,0.95)' : 'rgba(28,28,38,0.96)';
                    fmCtx.strokeStyle = 'rgba(0,0,0,0.5)';
                    fmCtx.lineWidth = 1;
                    fmCtx.fillRect(x, pianoY, bkW, bkH);
                    fmCtx.strokeRect(x, pianoY, bkW, bkH);
                    fmCtx.fillStyle = held ? '#fff' : 'rgba(200,200,220,0.7)';
                    fmCtx.font = '8px monospace';
                    fmCtx.textAlign = 'center';
                    fmCtx.textBaseline = 'bottom';
                    fmCtx.fillText(noteLabel(_FM_KEY_SEMITONE[bk.code]), x + bkW / 2, pianoY + bkH - 2);
                }
            }

            fmCtx.restore();
        }
    }

    // Capture mode indicator: toolbar exclusion zone + fixed capture zone + 9-slice dividers
    if (_captureMode) {
        const capCtx = LJS.mainContext;
        if (capCtx) {
            const flash = (Math.sin(LJS.time * 4) > 0);
            capCtx.save();

            const cw = LJS.mainCanvasSize.x;

            // Toolbar exclusion zone: shaded red region above the toolbar boundary
            const tbRect = getPassButtonRect();
            const tbBottom = tbRect.top + tbRect.height + 4;
            capCtx.fillStyle = 'rgba(255,40,40,0.10)';
            capCtx.fillRect(0, 0, cw, tbBottom);
            capCtx.strokeStyle = 'rgba(255,100,100,0.6)';
            capCtx.lineWidth = 1;
            capCtx.setLineDash([6, 4]);
            capCtx.beginPath(); capCtx.moveTo(0, tbBottom); capCtx.lineTo(cw, tbBottom); capCtx.stroke();
            capCtx.setLineDash([]);

            // Fixed capture zone: 2/3 screen width × 2/3 available height, centered
            const { left: zx, top: zy, width: zw, height: zh } = _getCaptureZoneScreenRect();

            // Zone outline (pulses orange)
            capCtx.strokeStyle = flash ? 'rgba(255,160,0,0.85)' : 'rgba(255,160,0,0.4)';
            capCtx.lineWidth = 1.5;
            capCtx.strokeRect(zx, zy, zw, zh);

            // Fixed 9-slice dividers at 1/3 and 2/3
            capCtx.strokeStyle = 'rgba(255,200,60,0.65)';
            capCtx.lineWidth = 1;
            capCtx.setLineDash([4, 3]);
            capCtx.beginPath(); capCtx.moveTo(zx + zw / 3, zy); capCtx.lineTo(zx + zw / 3, zy + zh); capCtx.stroke();
            capCtx.beginPath(); capCtx.moveTo(zx + zw * 2 / 3, zy); capCtx.lineTo(zx + zw * 2 / 3, zy + zh); capCtx.stroke();
            capCtx.beginPath(); capCtx.moveTo(zx, zy + zh / 3); capCtx.lineTo(zx + zw, zy + zh / 3); capCtx.stroke();
            capCtx.beginPath(); capCtx.moveTo(zx, zy + zh * 2 / 3); capCtx.lineTo(zx + zw, zy + zh * 2 / 3); capCtx.stroke();
            capCtx.setLineDash([]);

            // Label just below toolbar boundary
            capCtx.font = 'bold 12px sans-serif';
            capCtx.fillStyle = flash ? 'rgba(255,80,80,0.95)' : 'rgba(255,80,80,0.6)';
            capCtx.textAlign = 'center';
            capCtx.textBaseline = 'top';
            capCtx.fillText(`CAPTURE (${_captureGroupObjects.length} obj) — SPC > symbol-save [name]`, cw / 2, tbBottom + 4);

            capCtx.restore();
        }
    }

    if (cursorTool === 'adjust' && adjustWheelTarget && !adjustWheelTarget.destroyed) {
        const wc = LJS.box2d.vec2From(adjustWheelTarget.body.GetPosition());
        const sc = LJS.worldToScreen(vec2(wc.x, wc.y));
        adjustWheelPanelLayout = layoutAdjustWheelPanel(sc.x, sc.y);
        const L = adjustWheelPanelLayout;
        const actx = LJS.mainContext;
        if (actx && L) {
            actx.save();
            actx.fillStyle = 'rgba(20,24,32,0.92)';
            actx.strokeStyle = 'rgba(120,180,255,0.7)';
            actx.lineWidth = 1.5;
            actx.fillRect(L.panelRect.left, L.panelRect.top, L.panelRect.width, L.panelRect.height);
            actx.strokeRect(L.panelRect.left, L.panelRect.top, L.panelRect.width, L.panelRect.height);
            actx.font = 'bold 15px sans-serif';
            actx.textAlign = 'center';
            actx.textBaseline = 'middle';
            const st = adjustWheelTarget.waterWheelPaddleStyle === 'L'
                ? 'L'
                : adjustWheelTarget.waterWheelPaddleStyle === 'T'
                    ? 'T'
                    : '*';
            actx.fillStyle = st === '*' ? LJS.hsl(0.52, 0.5, 0.55).toString() : 'rgba(100,100,110,0.9)';
            actx.fillText('*', L.starRect.left + L.starRect.width / 2, L.starRect.top + L.starRect.height / 2);
            actx.fillStyle = st === 'L' ? LJS.hsl(0.52, 0.5, 0.55).toString() : 'rgba(100,100,110,0.9)';
            actx.fillText('L', L.lRect.left + L.lRect.width / 2, L.lRect.top + L.lRect.height / 2);
            actx.fillStyle = st === 'T' ? LJS.hsl(0.52, 0.5, 0.55).toString() : 'rgba(100,100,110,0.9)';
            actx.fillText('T', L.tRect.left + L.tRect.width / 2, L.tRect.top + L.tRect.height / 2);
            actx.fillStyle = 'rgba(200,210,230,0.95)';
            actx.font = '14px sans-serif';
            actx.fillText('⤡', L.resizeRect.left + L.resizeRect.width / 2, L.resizeRect.top + L.resizeRect.height / 2);
            actx.fillText('↺', L.dirRect.left + L.dirRect.width / 2, L.dirRect.top + L.dirRect.height / 2);
            actx.font = '11px monospace';
            for (const cr of L.countRects) {
                const sel = adjustWheelTarget.waterWheelNumPaddles === cr.n;
                actx.fillStyle = sel ? LJS.hsl(0.55, 0.65, 0.42).toString() : 'rgba(60,68,82,0.95)';
                actx.fillRect(cr.left, cr.top, cr.width, cr.height);
                actx.strokeStyle = 'rgba(255,255,255,0.35)';
                actx.strokeRect(cr.left + 0.5, cr.top + 0.5, cr.width - 1, cr.height - 1);
                actx.fillStyle = sel ? '#fff' : 'rgba(220,225,235,0.9)';
                actx.fillText(String(cr.n), cr.left + cr.width / 2, cr.top + cr.height / 2);
            }
            actx.restore();
        }
        const { positions } = getWaterWheelPaddleAnchorsWorld(adjustWheelTarget);
        const hCol = LJS.rgb(1, 0.92, 0.35, 0.85);
        for (const pw of positions) {
            LJS.drawRect(pw, vec2(0.26, 0.26), hCol, 0);
        }
    } else {
        adjustWheelPanelLayout = null;
    }

    if (cursorTool === 'move' && w?.gameWorld) {
        const handleCol = LJS.rgb(0.35, 0.85, 1, 0.9);
        const walls = objectRegistry.getAllWalls(w.gameWorld);
        for (const wall of walls) {
            if (wall.type !== 'drawn-wall' && wall.type !== 'drawn-lava') continue;
            const ep = getWallSegmentEndpoints(wall);
            if (!ep) continue;
            const mid = vec2((ep.p1.x + ep.p2.x) / 2, (ep.p1.y + ep.p2.y) / 2);
            for (const pt of [ep.p1, ep.p2, mid]) {
                LJS.drawRect(pt, vec2(MOVE_TOOL_HANDLE_RADIUS_WORLD, MOVE_TOOL_HANDLE_RADIUS_WORLD), handleCol, 0);
            }
        }
    }

    // Placed springs: draw each spring between its anchor points
    if (w?.gameWorld?.springs) {
        for (let i = w.gameWorld.springs.length - 1; i >= 0; i--) {
            const entry = w.gameWorld.springs[i];
            const isEditing = _springTensionDrag?.entry === entry;
            try {
                const a = entry.joint.getAnchorA();
                const b = entry.joint.getAnchorB();
                if (a && b) {
                    if (isEditing) {
                        const { origLength, currentLength } = _springTensionDrag;
                        // Highlight spring itself
                        drawSpringLine(a, b, 0.14, hsl(0.12, 1, 0.65, 0.95));

                        // Axis unit vector from A toward B
                        const dx = b.x - a.x, dy = b.y - a.y;
                        const axisLen = Math.sqrt(dx * dx + dy * dy);
                        if (axisLen > 1e-6) {
                            const ux = dx / axisLen, uy = dy / axisLen;
                            // Perpendicular (for tick arms)
                            const px = -uy, py = ux;
                            const TICK = 0.22; // half-length of tick arm in world units

                            // Original-length tick: gray, dashed look (two short lines offset along perp)
                            const ox = a.x + ux * origLength, oy_w = a.y + uy * origLength;
                            LJS.drawLine(vec2(ox - px * TICK, oy_w - py * TICK),
                                         vec2(ox + px * TICK, oy_w + py * TICK), 0.05, hsl(0, 0, 0.7, 0.6));

                            // Current-length tick: colored (orange if shorter, cyan if longer)
                            const tighter = currentLength < origLength - 0.01;
                            const looser  = currentLength > origLength + 0.01;
                            const tickCol = tighter ? hsl(0.08, 1, 0.6, 0.95) : looser ? hsl(0.55, 0.9, 0.65, 0.95) : hsl(0.18, 0.9, 0.7, 0.95);
                            const cx2 = a.x + ux * currentLength, cy2 = a.y + uy * currentLength;
                            LJS.drawLine(vec2(cx2 - px * TICK, cy2 - py * TICK),
                                         vec2(cx2 + px * TICK, cy2 + py * TICK), 0.07, tickCol);

                            // Thin connecting line between the two ticks (shows the delta)
                            if (Math.abs(currentLength - origLength) > 0.05) {
                                LJS.drawLine(vec2(ox, oy_w), vec2(cx2, cy2), 0.03, tickCol);
                            }
                        }
                    } else {
                        drawSpringLine(a, b, 0.08, hsl(0.55, 0.5, 0.45));
                    }
                }
            } catch (_) {
                w.gameWorld.springs.splice(i, 1);
            }
        }
    }

    // Brush paint layers (world strokes, pulse + sparkles): layers below physics draw in gameRender
    ensurePaintLayersHydrated();
    const kPaint = firstPaintLayerAbovePhysics;
    const nPaint = paintLayers.length;
    drawPaintLayersWorldRange(kPaint, nPaint, paintPulseTime);
    const flowStartAbovePhysics = countPaintStrokesInLayerRange(0, kPaint);
    renderPaintFlowAlongStrokesRange(kPaint, nPaint, paintPulseTime, flowStartAbovePhysics);

    if (ctx && (cursorTool === 'brush' || cursorTool === 'paint-erase')) {
        const overUi = isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y);
        if (!overUi) {
            const scr = LJS.worldToScreen(LJS.mousePos);
            const rw = getBrushWidthWorld(paintBrushSizeMul) * 0.5 * LJS.cameraScale;
            ctx.save();
            ctx.strokeStyle = cursorTool === 'paint-erase' ? 'rgba(255,200,120,0.55)' : 'rgba(255,255,255,0.42)';
            ctx.lineWidth = 1.5;
            if (paintBrushMode === 'oval') {
                ctx.translate(scr.x, scr.y);
                ctx.rotate(Math.PI / 4);
                ctx.beginPath();
                ctx.ellipse(0, 0, rw * 0.42, rw * 1.05, 0, 0, Math.PI * 2);
                ctx.stroke();
            } else if (paintBrushMode === 'soft') {
                ctx.setLineDash([4, 3]);
                ctx.beginPath();
                ctx.arc(scr.x, scr.y, rw * 1.12, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.arc(scr.x, scr.y, rw * 0.7, 0, Math.PI * 2);
                ctx.stroke();
            } else if (MYPAINT_MODES.includes(paintBrushMode)) {
                const brush = getMypaintBrushForMode(paintBrushMode);
                const hardness = brush ? Math.max(0, Math.min(1, brush.getHardness())) : 0.8;
                ctx.setLineDash(hardness < 0.6 ? [4, 3] : []);
                ctx.beginPath();
                ctx.arc(scr.x, scr.y, rw, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
            } else {
                ctx.beginPath();
                ctx.arc(scr.x, scr.y, rw, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.restore();
        }
    }

    // Wetted poke indicator: '〃' near cursor shows poke has absorbed a copy node and next grab will clone
    if (_pokeWetted && cursorTool === 'poke' && !isPointerOverEvalWorldUI(LJS.mousePosScreen.x, LJS.mousePosScreen.y)) {
        LJS.drawText('〃', LJS.mousePos.add(vec2(0.35, 0.5)), 0.5, hsl(0.55, 0.7, 0.65, 0.9), 0, undefined, 'center', 'sans-serif');
    }

    }

    // Replay trails: line segments per bar recording (mouse path only), using each recording's stored trail color
    if (state.isReplaying && state.allRecordings.length > 0) {
        const n = state.allRecordings.length;
        state.allRecordings.forEach((barRecord, i) => {
            const recording = barRecord.mouseEvents || [];
            if (recording.length < 2) return;
            const hue = typeof barRecord.trailHue === 'number' ? barRecord.trailHue : i / Math.max(1, n);
            const color = hsl(hue, 1, 0.65, MOUSE_TRAIL_ALPHA);
            const ox = barRecord.pathOffset?.x ?? 0;
            const oy = barRecord.pathOffset?.y ?? 0;
            drawMouseTrail(recording, color, ox, oy);
        });
    }

    // Live cursor trail: use selected palette color (pokeTrailHue), updated automatically when a new recording starts
    if (recordingEnabled && isPokeLikeGrabTool() && state.currentEvents && state.currentEvents.length > 1) {
        const color = hsl(pokeTrailHue, 1, 0.65, MOUSE_TRAIL_ALPHA);
        drawMouseTrail(state.currentEvents, color);
    }

    // Replay cursors: same emoji as poke tool icon (👆), tip = hot spot, same color as that recording's trail
    const POKE_ICON = (TOOLS.find(t => t.id === 'poke') || {}).icon || '👆';
    const positions = mouseRecorderSystem.getCurrentReplayPositions();
    const allRecs = state.allRecordings || [];
    positions.forEach((rp, i) => {
        if (!rp) return;
        const barRecord = allRecs[i];
        const hue = (barRecord && typeof barRecord.trailHue === 'number') ? barRecord.trailHue : i / Math.max(1, positions.length);
        const color = hsl(hue, 0.85, 0.55);
        const tip = vec2(rp.x, rp.y);
        const size = rp.mouseHeld ? 0.58 : 0.5;
        // Position emoji one height down so the top of the glyph (finger tip) points at tip
        const drawPos = tip.add(vec2(0, size * -0.85));
        LJS.drawText(POKE_ICON, drawPos, size, color, 0, undefined, 'center', 'sans-serif');
    });

    // ── Arrangement timeline panel ─────────────────────────────────────────────
    if (ctx && _arrangementPanelOpen) {
        const allRecs = mouseRecorderSystem.getState().allRecordings;
        const barNow = musicTiming.getBarNumber();
        const barFrac = Math.max(0, Math.min(1, musicTiming.getCurrentBarTime() / Math.max(0.01, musicTiming.getBarDuration())));

        const A_TRACK_H_MAX = 22;
        const A_TRACK_H_MIN = 11;
        const A_RULER_H = 20;
        const A_SIDEBAR_W = 72;
        const A_PAD = 6;
        const A_HEADER_H = 22;

        const sw = LJS.mainCanvasSize.x;
        const sh = LJS.mainCanvasSize.y;

        const numTracks = allRecs.length;
        const displayTracks = Math.max(1, numTracks);
        const maxTracksH = Math.max(A_TRACK_H_MAX * 4, sh * 0.4 - A_PAD * 2 - A_HEADER_H - A_RULER_H);
        const A_TRACK_H = Math.max(
            A_TRACK_H_MIN,
            Math.min(A_TRACK_H_MAX, maxTracksH / displayTracks),
        );
        const panelH = A_PAD * 2 + A_HEADER_H + A_RULER_H + displayTracks * A_TRACK_H;
        const panelLeft = 0;
        const panelTop = sh - panelH - ARRANGEMENT_GROUND_MARGIN;
        const timelineLeft = A_SIDEBAR_W;
        const timelineWidth = sw - A_SIDEBAR_W - A_PAD;

        // Auto-zoom: compute bar width so the first cycle of every recording fits on screen.
        const _barDurArr = Math.max(0.01, musicTiming.getBarDuration());
        const _barOriArr = musicTiming.getBarOrigin();
        let _totalBarsArr = 1;
        for (const _ar of allRecs) {
            const _ld = (typeof _ar?.loopDuration === 'number' && _ar.loopDuration > 0) ? _ar.loopDuration : _barDurArr;
            const _st = (typeof _ar?.startTotalTime === 'number' ? _ar.startTotalTime : 0) - _barOriArr + (_ar?.phaseOffset || 0);
            const _endBar = (_st + _ld) / _barDurArr;
            if (_endBar > _totalBarsArr) _totalBarsArr = _endBar;
        }
        const A_BAR_PX = Math.max(8, Math.min(60, timelineWidth / Math.max(1, _totalBarsArr + 0.5)));

        // Zoom-to-fit: always start from bar 0 so all clips are visible.
        _arrangementScrollBar = 0;

        const visibleBars = Math.ceil(timelineWidth / A_BAR_PX) + 1;

        const headerTop = panelTop + A_PAD;
        const rulerTop = headerTop + A_HEADER_H;
        const tracksTop = rulerTop + A_RULER_H;

        // Build layout (used by hit testing next frame)
        const btnW = 22, btnH = 16;
        const btnY = headerTop + (A_HEADER_H - btnH) / 2;
        const scrollLeftX = sw - A_PAD * 2 - btnW * 2 - 8 - 20;
        const scrollRightX = scrollLeftX + btnW + 4;
        const closeX = scrollRightX + btnW + 8;

        _arrangementPanelLayout = {
            panelRect: { left: panelLeft, top: panelTop, width: sw, height: panelH },
            timelineLeft,
            barPx: A_BAR_PX,
            trackRects: [],
            scrollLeftRect: { left: scrollLeftX, top: btnY, width: btnW, height: btnH },
            scrollRightRect: { left: scrollRightX, top: btnY, width: btnW, height: btnH },
            closeRect: { left: closeX, top: btnY, width: 20, height: btnH }
        };

        ctx.save();

        // Panel background
        ctx.fillStyle = 'rgba(10,12,18,0.96)';
        ctx.fillRect(panelLeft, panelTop, sw, panelH);
        ctx.strokeStyle = 'rgba(255,255,255,0.15)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(panelLeft, panelTop);
        ctx.lineTo(panelLeft + sw, panelTop);
        ctx.stroke();

        // Header
        ctx.fillStyle = 'rgba(200,210,230,0.7)';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('Arrangement', A_PAD, headerTop + A_HEADER_H / 2);

        // Scroll and close buttons
        for (const [bx, label] of [[scrollLeftX, '◀'], [scrollRightX, '▶'], [closeX, '×']]) {
            const bw = label === '×' ? 20 : btnW;
            ctx.fillStyle = 'rgba(50,55,70,0.85)';
            ctx.strokeStyle = 'rgba(255,255,255,0.25)';
            ctx.lineWidth = 1;
            ctx.fillRect(bx, btnY, bw, btnH);
            ctx.strokeRect(bx, btnY, bw, btnH);
            ctx.fillStyle = 'rgba(220,225,235,0.85)';
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, bx + bw / 2, btnY + btnH / 2);
        }

        // Sidebar / timeline divider
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(timelineLeft, rulerTop);
        ctx.lineTo(timelineLeft, tracksTop + displayTracks * A_TRACK_H);
        ctx.stroke();

        // Ruler background
        ctx.fillStyle = 'rgba(22,26,36,0.9)';
        ctx.fillRect(timelineLeft, rulerTop, timelineWidth, A_RULER_H);

        // Ruler ticks and labels
        for (let b = _arrangementScrollBar; b <= _arrangementScrollBar + visibleBars; b++) {
            const bx = timelineLeft + (b - _arrangementScrollBar) * A_BAR_PX;
            if (bx > timelineLeft + timelineWidth) break;
            ctx.strokeStyle = b % 4 === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.1)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(bx, rulerTop);
            ctx.lineTo(bx, rulerTop + (b % 4 === 0 ? A_RULER_H : A_RULER_H * 0.5));
            ctx.stroke();
            if (b % 4 === 0) {
                ctx.fillStyle = b === barNow ? 'rgba(255,175,60,0.9)' : 'rgba(160,175,200,0.65)';
                ctx.font = '10px monospace';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(`${b}`, bx + 2, rulerTop + 1);
            }
        }

        // Major grid lines through tracks
        for (let b = _arrangementScrollBar; b <= _arrangementScrollBar + visibleBars; b++) {
            if (b % 4 !== 0) continue;
            const bx = timelineLeft + (b - _arrangementScrollBar) * A_BAR_PX;
            if (bx < timelineLeft || bx > timelineLeft + timelineWidth) continue;
            ctx.strokeStyle = 'rgba(255,255,255,0.06)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(bx, tracksTop);
            ctx.lineTo(bx, tracksTop + displayTracks * A_TRACK_H);
            ctx.stroke();
        }

        // Track rows
        for (let i = 0; i < displayTracks; i++) {
            const rowTop = tracksTop + i * A_TRACK_H;
            const rowRect = { left: timelineLeft, top: rowTop, width: timelineWidth, height: A_TRACK_H };
            if (i < numTracks) _arrangementPanelLayout.trackRects.push(rowRect);

            // Alternating row tint
            if (i % 2 === 0) {
                ctx.fillStyle = 'rgba(255,255,255,0.018)';
                ctx.fillRect(panelLeft, rowTop, sw, A_TRACK_H);
            }

            if (i >= numTracks) {
                // Placeholder row
                ctx.fillStyle = 'rgba(255,255,255,0.18)';
                ctx.font = '10px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText('no recordings', timelineLeft + timelineWidth / 2, rowTop + A_TRACK_H / 2);
                break;
            }

            const barRecord = allRecs[i];
            const hueFrac = typeof barRecord.trailHue === 'number' ? barRecord.trailHue : i / Math.max(1, numTracks);

            // Sidebar label
            ctx.fillStyle = hsl(hueFrac, 0.65, 0.55).toString();
            ctx.font = 'bold 10px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`#${i + 1}`, A_SIDEBAR_W / 2, rowTop + A_TRACK_H / 2);

            // Repeating loops: block width = loopDuration vs bar (fractional bars), aligned to startTotalTime + phaseOffset
            const barDurPanel = Math.max(0.01, musicTiming.getBarDuration());
            const loopDurSec = _recordingLoopDurSec(barRecord);
            const rawStart = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
            const phaseOff = barRecord.phaseOffset || 0;
            const effectiveSt = rawStart + phaseOff;
            const isMuted = barRecord.muted;
            const lightness = isMuted ? 0.12 : 0.28;
            const alpha = isMuted ? 0.45 : 0.75;
            const ldBars = loopDurSec / barDurPanel;
            const cyclePx = ldBars * A_BAR_PX;
            const scrollBar = _arrangementScrollBar;
            const scrollSpanBars = timelineWidth / A_BAR_PX + 2;
            const _arrBarOri = musicTiming.getBarOrigin();
            const visTimeStart = _arrBarOri + scrollBar * barDurPanel;
            const visTimeEnd = _arrBarOri + (scrollBar + scrollSpanBars) * barDurPanel;
            let nLo = Math.floor((visTimeStart - effectiveSt) / loopDurSec) - 1;
            let nHi = Math.ceil((visTimeEnd - effectiveSt) / loopDurSec) + 1;
            if (nHi - nLo > 450) nHi = nLo + 450;
            ctx.save();
            ctx.rect(timelineLeft, rowTop, timelineWidth, A_TRACK_H);
            ctx.clip();
            for (let n = nLo; n <= nHi; n++) {
                const t0 = effectiveSt + n * loopDurSec;
                const drawLeft = timelineLeft + ((t0 - _arrBarOri) / barDurPanel - scrollBar) * A_BAR_PX;
                const bw = Math.max(2, cyclePx - 1);
                const xClip0 = drawLeft + 1;
                const xClip1 = drawLeft + bw - 1;
                const fillLeft = Math.max(timelineLeft, xClip0);
                const fillRight = Math.min(timelineLeft + timelineWidth, xClip1);
                if (fillRight - fillLeft < 2) continue;
                ctx.fillStyle = hsl(hueFrac, isMuted ? 0.15 : 0.55, lightness, alpha).toString();
                ctx.fillRect(fillLeft, rowTop + 2, fillRight - fillLeft, A_TRACK_H - 4);
                const edgeX = drawLeft + 1;
                if (edgeX >= timelineLeft && edgeX < timelineLeft + timelineWidth) {
                    ctx.strokeStyle = hsl(hueFrac, 0.7, isMuted ? 0.3 : 0.6, alpha).toString();
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(edgeX, rowTop + 2);
                    ctx.lineTo(edgeX, rowTop + A_TRACK_H - 2);
                    ctx.stroke();
                }
                if (fillRight - fillLeft > 28) {
                    const barHint = ldBars > 1.02 ? `${ldBars.toFixed(2)}×bar · ` : '';
                    const labelTxt = `${barHint}${loopDurSec.toFixed(2)}s`;
                    ctx.fillStyle = hsl(hueFrac, 0.7, isMuted ? 0.45 : 0.75, alpha + 0.12).toString();
                    ctx.font = '9px monospace';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(labelTxt, (fillLeft + fillRight) / 2, rowTop + A_TRACK_H / 2);
                }
            }
            ctx.restore();

            // Row separator
            ctx.strokeStyle = 'rgba(255,255,255,0.05)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(panelLeft, rowTop + A_TRACK_H);
            ctx.lineTo(panelLeft + sw, rowTop + A_TRACK_H);
            ctx.stroke();
        }

        // Playhead — wrap within the visible arrangement so it's always on screen.
        const _phBar = (barNow + barFrac) % Math.max(1, _totalBarsArr);
        const playheadX = timelineLeft + (_phBar - _arrangementScrollBar) * A_BAR_PX;
        if (playheadX >= timelineLeft && playheadX <= timelineLeft + timelineWidth) {
            ctx.strokeStyle = 'rgba(255,145,30,0.9)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(playheadX, rulerTop);
            ctx.lineTo(playheadX, tracksTop + displayTracks * A_TRACK_H);
            ctx.stroke();
            // Playhead arrowhead at ruler
            ctx.fillStyle = 'rgba(255,145,30,0.9)';
            ctx.beginPath();
            ctx.moveTo(playheadX - 5, rulerTop);
            ctx.lineTo(playheadX + 5, rulerTop);
            ctx.lineTo(playheadX, rulerTop + 9);
            ctx.closePath();
            ctx.fill();
        }

        // Help hint when no recordings exist
        if (numTracks === 0) {
            ctx.fillStyle = 'rgba(180,185,200,0.4)';
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Record a loop · drag to shift timing · right-click to reset', panelLeft + sw / 2, tracksTop + A_TRACK_H / 2);
        }

        ctx.restore();
    } else if (!_arrangementPanelOpen) {
        _arrangementPanelLayout = null;
    }

    // Time line: 1px red vertical line moving left→right across each physics object, normalized to 4s bar (starts at left on first nonzero frame, reaches right at 4s)
    const barTime = musicTiming.getCurrentBarTime();
    if (barTime > 0) {
    const norm = barTime / musicTiming.getBarDuration(); // 0 at bar start, 1 at 4s
    const lineWidthWorld = 1 / LJS.cameraScale;
    const timeLineColor = LJS.rgb(1, 0, 0);
    objectRegistry.getAllRenderableObjects(w.gameWorld).forEach((obj) => {
        if (!obj.pos || !obj.size || typeof obj.localToWorld !== 'function') return;
        const localX = -obj.size.x / 2 + norm * obj.size.x;
        const topWorld = obj.localToWorld(vec2(localX, obj.size.y / 2));
        const bottomWorld = obj.localToWorld(vec2(localX, -obj.size.y / 2));
        LJS.drawLine(topWorld, bottomWorld, lineWidthWorld, timeLineColor);
    });
    }

    // Spectrogram editor — drawn on top of everything else
    if (spectrogramEditor.isOpen()) {
        spectrogramEditor.render(LJS.mainContext, LJS.mainCanvasSize.x, LJS.mainCanvasSize.y, musicTiming.getTotalTime());
    }
}

export function isEvalWorldScene(sceneIndex) {
    return sceneIndex === EVAL_SCENE_INDEX;
}

/**
 * When user releases a value (drops it), if it is over a copy block queue one spawn so we get exactly one clone (we skip copy while dragging).
 * Call from game on mouse release when the released object is a value.
 * @param {Object} value - LogicalValueObject that was just released
 */
export function queueCopySpawnIfReleasedOverCopy(value) {
    if (!value || value.type !== 'value') return;
    const ctx = getEvalWorldContext();
    if (ctx?.gameWorld) collisionSystem.queueCopySpawnIfValueOverCopy(ctx, value);
}

export function getEvalWorldContext() {
    return w;
}

export { EVAL_SCENE_INDEX };
export { renderElectromagneticField, renderForceVectors };
