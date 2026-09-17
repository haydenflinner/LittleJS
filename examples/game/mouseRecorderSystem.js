/**
 * Mouse Recorder System - port of mouse-recorder-system.fnl
 * Records mouse events per bar; replays with positions and held state; cursor trails.
 */

'use strict';

import { collectBarRecordPersistFields, BAR_RECORD_SNAPSHOT_ONLY_KEYS, EPHEMERAL_BAR_RECORD_KEYS } from './persistPolicy.js';

/** One bar's recording: cursor path + spawns that happened in that bar. Replays together every bar. */
function makeBarRecord(mouseEvents, spawnEvents, timeline, pathOffset) {
    const mouseEventsSafe = Array.isArray(mouseEvents) ? mouseEvents : [];
    const spawnEventsSafe = Array.isArray(spawnEvents) ? spawnEvents : [];
    const t = timeline || {};
    const offset = (typeof t.offset === 'number' && Number.isFinite(t.offset)) ? t.offset : 0;
    const scale = (typeof t.scale === 'number' && Number.isFinite(t.scale) && t.scale > 0) ? t.scale : 1;
    const po = pathOffset && typeof pathOffset === 'object'
        ? {
            x: (typeof pathOffset.x === 'number' && Number.isFinite(pathOffset.x)) ? pathOffset.x : 0,
            y: (typeof pathOffset.y === 'number' && Number.isFinite(pathOffset.y)) ? pathOffset.y : 0
        }
        : { x: 0, y: 0 };
    return {
        mouseEvents: mouseEventsSafe,
        spawnEvents: spawnEventsSafe,
        timeline: { offset, scale },
        pathOffset: po
    };
}

const state = {
    currentEvents: [],
    /** Per-bar recordings. Each element is { mouseEvents: [], spawnEvents: [] }. */
    allRecordings: [],
    /** Spawn events recorded during the current bar (not yet committed). */
    spawnEvents: [],
    /** Set to true to log spawn record/replay to console: mouseRecorderSystem.state.debugSpawnReplay = true */
    debugSpawnReplay: false,
    replayPositions: [],
    replayIndices: [],
    /** Per-replay track local time used to make replayIndices caching correct under time jumps. */
    replayLocalTimes: [],
    replayMouseHeldStates: [],
    previousReplayMouseHeldStates: [],
    isReplaying: false,
    lastMousePos: { x: 0, y: 0 },
    isMouseHeld: false,
    lastRecordedTimestamp: 0,
    replayCursors: [],
    /** Tool active at the most recent press event for each replay track (indexed by track). null = use current tool. */
    replayPressTools: [],
    barNumber: 0,
    currentBarTime: 0,
    gameStartTime: 0
};

const minDt = 1 / 120;

// Per-bar event buffers for multi-bar looper recordings.
// Each entry: { mouseEvents:[], spawnEvents:[], barIndex:number }
let _looperBarBuffers = [];

/**
 * During a multi-bar looper recording, save this bar's events into the buffer
 * and clear currentEvents/spawnEvents for the next bar.
 * Call at every bar boundary while recording is in progress (but NOT at the final commit bar).
 */
function advanceLooperBar() {
    _looperBarBuffers.push({
        mouseEvents: state.currentEvents.some(e => e.isPressed) ? state.currentEvents.map(e => ({ ...e })) : [],
        spawnEvents: state.spawnEvents.map(e => ({ ...e })),
        barIndex: _looperBarBuffers.length
    });
    state.currentEvents = [];
    state.spawnEvents = [];
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;
}

/**
 * Commit a looper recording.
 * Events in state.currentEvents already have recording-relative timestamps (0..loopDuration).
 * @param {number} loopDuration - loop length in seconds
 * @param {number} startTotalTime - musicTiming.getTotalTime() value when recording started
 * @returns {number|null} index into allRecordings, or null if nothing to commit
 */
function commitLooperRecording(loopDuration, startTotalTime) {
    const ld = (typeof loopDuration === 'number' && loopDuration > 0) ? loopDuration : 1;
    const st = (typeof startTotalTime === 'number') ? startTotalTime : 0;

    const allMouseEvents = [];
    const allSpawnEvents = [];
    if (state.currentEvents.some(e => e.isPressed)) {
        for (const e of state.currentEvents) allMouseEvents.push({ ...e });
    }
    for (const e of state.spawnEvents) allSpawnEvents.push({ ...e });

    _looperBarBuffers = [];
    state.currentEvents = [];
    state.spawnEvents = [];
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;

    const barRecord = makeBarRecord(allMouseEvents, allSpawnEvents);
    barRecord.loopDuration = ld;
    barRecord.sourceDuration = ld;
    barRecord.startTotalTime = st;
    state.allRecordings.push(barRecord);
    if (typeof state.onRecordingCommitted === 'function') {
        state.onRecordingCommitted(barRecord, state.allRecordings.length - 1);
    }
    rebuildReplayState();
    return state.allRecordings.length - 1;
}

/** Discard the in-progress looper recording without committing. */
function discardLooperRecording() {
    _looperBarBuffers = [];
    state.currentEvents = [];
    state.spawnEvents = [];
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;
}

/** Clear current-bar events without committing (used when no pedal is recording). */
function clearCurrentBarEvents() {
    state.currentEvents = [];
    state.spawnEvents = [];
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;
}

/**
 * Record a mouse event. Timestamp should be relative to current bar.
 * @param {number} x
 * @param {number} y
 * @param {number} dt
 * @param {boolean} isPressed
 * @param {boolean} isReleased
 * @param {number} barRelativeTime - timestamp within current bar
 */
function recordMouseEvent(x, y, dt, isPressed, isReleased, barRelativeTime, tool) {
    if (barRelativeTime == null) barRelativeTime = state.currentBarTime;
    if (!isPressed && !isReleased && barRelativeTime - state.lastRecordedTimestamp < minDt) return;
    state.lastRecordedTimestamp = barRelativeTime;
    state.lastMousePos = { x, y };
    // keep isMouseHeld in sync so event.mouseHeld is correct even if caller order differs
    if (isPressed) state.isMouseHeld = true;
    if (isReleased) state.isMouseHeld = false;
    if (isPressed) state.strokeStartIndex = state.currentEvents.length;
    const event = {
        x, y, dt,
        isPressed,
        isReleased,
        timestamp: barRelativeTime,
        mouseHeld: state.isMouseHeld
    };
    if (isPressed && tool) event.tool = tool;
    state.currentEvents.push(event);
    if (isReleased && state.strokeStartIndex >= 0 && state.strokeStartIndex < state.currentEvents.length) {
        const stroke = state.currentEvents.slice(state.strokeStartIndex, state.currentEvents.length);
        if (stroke.length > 0 && typeof state.onStrokeEnd === 'function') {
            state.onStrokeEnd(stroke.map(e => ({ ...e })));
        }
        state.strokeStartIndex = -1;
    }
}

/**
 * Record a spawn event at the given position and time within the current bar.
 * Spawn events are replayed every bar alongside mouse recordings.
 * @param {number} x
 * @param {number} y
 * @param {string} kind - 'value' | 'operator' | 'eval' | 'prism' | 'copy' | 'magnet' | ...
 * @param {*} payload - extra data needed to reproduce the spawn (e.g. value or operator name)
 * @param {number} [barRelativeTime] - timestamp within current bar
 */
function recordSpawnEvent(x, y, kind, payload, barRelativeTime) {
    const t = barRelativeTime == null ? state.currentBarTime : barRelativeTime;
    state.spawnEvents.push({
        x,
        y,
        kind,
        payload,
        timestamp: t
    });
    if (state.debugSpawnReplay) {
        console.log('[spawn replay] record', kind, 'at', t?.toFixed(2), 's', { x: x?.toFixed(1), y: y?.toFixed(1) });
    }
}

/**
 * Distance from point (px,py) to line segment (x1,y1)-(x2,y2).
 */
function pointToLineDistance(px, py, x1, y1, x2, y2) {
    const A = px - x1;
    const B = py - y1;
    const C = x2 - x1;
    const D = y2 - y1;
    const lenSq = C * C + D * D;
    if (lenSq === 0) return Math.sqrt(A * A + B * B);
    let t = (A * C + B * D) / lenSq;
    if (t <= 0) return Math.sqrt(A * A + B * B);
    if (t >= 1) return Math.sqrt((px - x2) ** 2 + (py - y2) ** 2);
    const cx = x1 + t * C;
    const cy = y1 + t * D;
    return Math.sqrt((px - cx) ** 2 + (py - cy) ** 2);
}

/**
 * Find which replay line segment is under the mouse.
 * @param {number} mouseX
 * @param {number} mouseY
 * @param {number} threshold
 * @returns {{ recordingIndex: number, segmentIndex: number, distance: number } | null}
 */
function findReplayLineUnderMouse(mouseX, mouseY, threshold = 5) {
    if (!state.isReplaying) return null;
    let closestRecording = null;
    let closestDistance = Infinity;
    let closestSegment = null;
    state.allRecordings.forEach((barRecord, i) => {
        const recording = barRecord.mouseEvents || [];
        if (recording.length < 2) return;
        for (let j = 0; j < recording.length - 1; j++) {
            const e1 = recording[j];
            const e2 = recording[j + 1];
            if (!e1 || !e2) return;
            const d = pointToLineDistance(mouseX, mouseY, e1.x, e1.y, e2.x, e2.y);
            if (d < threshold && d < closestDistance) {
                closestDistance = d;
                closestRecording = i + 1;
                closestSegment = j;
            }
        }
    });
    if (closestRecording == null) return null;
    return { recordingIndex: closestRecording, segmentIndex: closestSegment, distance: closestDistance };
}

/**
 * Which committed recording's trail is nearest (world space). Uses pathOffset.
 * @param {number} worldX
 * @param {number} worldY
 * @param {number} [thresholdWorld]
 * @returns {{ recordingIndex: number, segmentIndex: number, distance: number } | null}
 */
function findReplayRecordingNearWorld(worldX, worldY, thresholdWorld = 0.55) {
    let closestRecording = null;
    let closestDistance = Infinity;
    let closestSegment = null;
    state.allRecordings.forEach((barRecord, i) => {
        const recording = barRecord.mouseEvents || [];
        if (recording.length < 2) return;
        const ox = barRecord.pathOffset?.x ?? 0;
        const oy = barRecord.pathOffset?.y ?? 0;
        for (let j = 0; j < recording.length - 1; j++) {
            const e1 = recording[j];
            const e2 = recording[j + 1];
            if (!e1 || !e2) return;
            const d = pointToLineDistance(
                worldX, worldY,
                (e1.x ?? 0) + ox, (e1.y ?? 0) + oy,
                (e2.x ?? 0) + ox, (e2.y ?? 0) + oy
            );
            if (d < thresholdWorld && d < closestDistance) {
                closestDistance = d;
                closestRecording = i;
                closestSegment = j;
            }
        }
    });
    if (closestRecording == null) return null;
    return { recordingIndex: closestRecording, segmentIndex: closestSegment, distance: closestDistance };
}

/**
 * Rebuild replay state from state.allRecordings (positions, indices, cursors). Call after splicing allRecordings.
 */
function rebuildReplayState() {
    state.replayPositions = [];
    state.replayIndices = [];
    state.replayLocalTimes = [];
    state.replayMouseHeldStates = [];
    state.previousReplayMouseHeldStates = [];
    state.replayPressTools = [];
    state.replayCursors.forEach((c) => {
        if (c.joint) {
            try { c.joint.destroy(); } catch (_) {}
            c.joint = null;
        }
    });
    state.replayCursors = [];
    state.allRecordings.forEach((_barRecord, i) => {
        // Keep absolute bar-relative timestamps (silence before first stroke is preserved on replay).
        state.replayPositions.push({ x: 0, y: 0, mouseHeld: false });
        state.replayIndices.push(1);
        state.replayMouseHeldStates.push(false);
        state.previousReplayMouseHeldStates.push(false);
        state.replayCursors.push({
            type: 'replay',
            x: 0, y: 0, mouseHeld: false,
            recordingIndex: i + 1,
            body: null, anchored: false,
            joint: null
        });
    });
    state.isReplaying = state.allRecordings.length > 0;
}

/**
 * Remove a bar recording by index (0-based). Rebuilds replay state so replay cursors/trails stay in sync.
 * @param {number} index - index into state.allRecordings
 */
function removeRecordingByIndex(index) {
    if (index < 0 || index >= state.allRecordings.length) return;
    state.allRecordings.splice(index, 1);
    rebuildReplayState();
}

function clonePersistedBarRecord(barRecord) {
    const { fields } = collectBarRecordPersistFields(barRecord || {});
    return {
        mouseEvents: (barRecord?.mouseEvents || []).map(e => ({ ...e })),
        spawnEvents: (barRecord?.spawnEvents || []).map(e => ({ ...e })),
        ...fields
    };
}

/**
 * Insert a bar recording at the given index (for undo of erase recording). Rebuilds replay state.
 * @param {number} index - index into state.allRecordings
 * @param {{ mouseEvents?: Array, spawnEvents?: Array }} barRecord
 */
function insertRecordingAtIndex(index, barRecord) {
    const cloned = clonePersistedBarRecord(barRecord);
    const copy = makeBarRecord(cloned.mouseEvents, cloned.spawnEvents, cloned.timeline, cloned.pathOffset);
    Object.assign(copy, cloned);
    const i = Math.max(0, Math.min(index, state.allRecordings.length));
    state.allRecordings.splice(i, 0, copy);
    rebuildReplayState();
}

/**
 * Split a recording into strokes (each stroke: from isPressed to isReleased inclusive).
 * @param {Array} recording - array of mouse events
 * @returns {Array<{ startIdx: number, endIdx: number, events: Array }>}
 */
function getStrokesInRecording(recording) {
    if (!Array.isArray(recording) || recording.length === 0) return [];
    const strokes = [];
    let startIdx = -1;
    for (let i = 0; i < recording.length; i++) {
        const e = recording[i];
        if (e?.isPressed) startIdx = i;
        if (e?.isReleased && startIdx >= 0) {
            strokes.push({
                startIdx,
                endIdx: i,
                events: recording.slice(startIdx, i + 1)
            });
            startIdx = -1;
        }
    }
    return strokes;
}

/**
 * Remove a stroke from a committed recording by index. Used when eraser hits a trail segment.
 * @param {number} recordingIndex - 0-based index into state.allRecordings
 * @param {Array} strokeEvents - copy of the stroke events to remove (must match a contiguous block)
 * @returns {boolean} true if a matching stroke was found and removed
 */
function removeStrokeFromRecording(recordingIndex, strokeEvents) {
    if (!Array.isArray(strokeEvents) || strokeEvents.length === 0) return false;
    if (recordingIndex < 0 || recordingIndex >= state.allRecordings.length) return false;
    const recording = (state.allRecordings[recordingIndex].mouseEvents || []);
    const len = strokeEvents.length;
    const first = strokeEvents[0];
    const last = strokeEvents[len - 1];
    if (!first?.isPressed || !last?.isReleased) return false;
    for (let i = 0; i <= recording.length - len; i++) {
        const run = recording.slice(i, i + len);
        if (run[0]?.isPressed && run[len - 1]?.isReleased &&
            run[0]?.timestamp === first?.timestamp && run[0]?.x === first?.x && run[0]?.y === first?.y &&
            run[len - 1]?.timestamp === last?.timestamp && run[len - 1]?.x === last?.x && run[len - 1]?.y === last?.y) {
            recording.splice(i, len);
            rebuildReplayState();
            return true;
        }
    }
    return false;
}

/**
 * Insert a stroke back into a recording (for undo of erase stroke). Merges by timestamp order.
 * @param {number} recordingIndex - 0-based index into state.allRecordings
 * @param {Array} strokeEvents - events to re-insert (will be copied)
 */
function insertStrokeIntoRecording(recordingIndex, strokeEvents) {
    if (!Array.isArray(strokeEvents) || strokeEvents.length === 0) return;
    if (recordingIndex < 0 || recordingIndex >= state.allRecordings.length) return;
    const copy = strokeEvents.map(e => ({ ...e }));
    const recording = state.allRecordings[recordingIndex].mouseEvents || [];
    const firstTs = copy[0]?.timestamp ?? 0;
    let i = 0;
    while (i < recording.length && (recording[i]?.timestamp ?? 0) < firstTs) i++;
    recording.splice(i, 0, ...copy);
    rebuildReplayState();
}

/**
 * Remove a stroke (contiguous run of events from press to release) from the current recording.
 * Used when undoing "last stroke" so the stroke disappears from the in-progress recording.
 * @param {Array} strokeEvents - copy of the stroke events to remove (must match a contiguous block in currentEvents)
 * @returns {boolean} true if a matching block was found and removed
 */
function removeStrokeFromCurrentRecording(strokeEvents) {
    if (!Array.isArray(strokeEvents) || strokeEvents.length === 0) return false;
    const len = strokeEvents.length;
    const first = strokeEvents[0];
    const last = strokeEvents[len - 1];
    if (!first?.isPressed || !last?.isReleased) return false;
    const cur = state.currentEvents;
    for (let i = 0; i <= cur.length - len; i++) {
        const run = cur.slice(i, i + len);
        if (run[0]?.isPressed && run[len - 1]?.isReleased &&
            run[0]?.timestamp === first?.timestamp && run[0]?.x === first?.x && run[0]?.y === first?.y &&
            run[len - 1]?.timestamp === last?.timestamp && run[len - 1]?.x === last?.x && run[len - 1]?.y === last?.y) {
            cur.splice(i, len);
            return true;
        }
    }
    return false;
}

/**
 * Optional callback invoked when a new recording is committed (at bar end). Called with (eventsCopy, index).
 * Set via state.onRecordingCommitted = (events, index) => {} so Eval World can push undo for "remove last cursor path".
 */
state.onRecordingCommitted = null;

/**
 * Optional callback invoked when user completes a stroke (mouse release during recording). Called with copy of that stroke's events.
 * Set via state.onStrokeEnd = (events) => {} so Eval World can push undo for "remove last stroke from current recording".
 */
state.onStrokeEnd = null;

/** Index into currentEvents where the current stroke started (set on press). */
state.strokeStartIndex = -1;

/**
 * True if the event list has at least one segment with different positions (visible trail).
 * Recordings with no movement (e.g. single click or spawn-only) are "ghosts" and we skip saving them.
 */
function hasVisibleTrail(events) {
    if (!Array.isArray(events) || events.length < 2) return false;
    for (let i = 0; i < events.length - 1; i++) {
        const a = events[i];
        const b = events[i + 1];
        if (a && b && (a.x !== b.x || a.y !== b.y)) return true;
    }
    return false;
}

/**
 * Summary for UI: { eventCount, isGhost, duration, strokeCount, position }.
 * isGhost = no visible trail (no cursor movement).
 * duration = seconds from first to last event; strokeCount = number of strokes; position = first event { x, y }.
 */
function getRecordingSummary(recording) {
    const eventCount = Array.isArray(recording) ? recording.length : 0;
    const isGhost = eventCount > 0 && !hasVisibleTrail(recording);
    let duration = 0;
    let strokeCount = 0;
    let position = { x: 0, y: 0 };
    if (eventCount > 0) {
        const first = recording[0];
        const last = recording[recording.length - 1];
        const t0 = first?.timestamp ?? 0;
        const t1 = last?.timestamp ?? 0;
        duration = Math.max(0, t1 - t0);
        strokeCount = getStrokesInRecording(recording).length;
        position = { x: first?.x ?? 0, y: first?.y ?? 0 };
    }
    return { eventCount, isGhost, duration, strokeCount, position };
}

/**
 * Summary for UI for a spawn track: { count, position, kinds }.
 * position = first spawn event's { x, y }; kinds = array of unique kind strings.
 */
function getSpawnTrackSummary(track) {
    const events = Array.isArray(track) ? track : [];
    const count = events.length;
    const position = events.length > 0
        ? { x: events[0]?.x ?? 0, y: events[0]?.y ?? 0 }
        : { x: 0, y: 0 };
    const kinds = [...new Set(events.map(e => e?.kind).filter(Boolean))];
    return { count, position, kinds };
}

/**
 * Combined summary for one bar record (cursor path + spawns). For UI: one row per bar.
 * @param {{ mouseEvents: Array, spawnEvents: Array }} barRecord
 * @returns {{ mouseSummary: object, spawnSummary: object }}
 */
function getBarRecordingSummary(barRecord) {
    const mouseEvents = barRecord?.mouseEvents || [];
    const spawnEvents = barRecord?.spawnEvents || [];
    return {
        mouseSummary: getRecordingSummary(mouseEvents),
        spawnSummary: getSpawnTrackSummary(spawnEvents)
    };
}

/**
 * Start a new bar: push one bar record (cursor path + spawns) when there was any activity. Reset current state.
 */
function startNewBar() {
    const hadMouseDown = state.currentEvents.some(e => e.isPressed);
    const mouseEventsCopy = (state.currentEvents.length > 0 && hadMouseDown)
        ? state.currentEvents.map(e => ({ ...e }))
        : [];
    const spawnEventsCopy = state.spawnEvents.length > 0 ? state.spawnEvents.map(e => ({ ...e })) : [];
    const hasActivity = mouseEventsCopy.length > 0 || spawnEventsCopy.length > 0;
    if (hasActivity) {
        const barRecord = makeBarRecord(mouseEventsCopy, spawnEventsCopy);
        state.allRecordings.push(barRecord);
        if (typeof state.onRecordingCommitted === 'function') {
            state.onRecordingCommitted(barRecord, state.allRecordings.length - 1);
        }
        if (state.debugSpawnReplay && spawnEventsCopy.length > 0) {
            console.log('[spawn replay] startNewBar: saved bar record with', spawnEventsCopy.length, 'spawns', spawnEventsCopy.map(e => ({ kind: e.kind, t: e.timestamp?.toFixed(2), x: e.x?.toFixed(1), y: e.y?.toFixed(1) })));
        }
    }
    // destroy any existing replay joints before reinitializing
    state.replayCursors.forEach((c) => {
        if (c.joint) {
            try { c.joint.destroy(); } catch (_) {}
            c.joint = null;
        }
    });
    state.replayPositions = [];
    state.replayIndices = [];
    state.replayLocalTimes = [];
    state.replayMouseHeldStates = [];
    state.previousReplayMouseHeldStates = [];
    state.replayCursors = [];
    state.allRecordings.forEach((_barRecord, i) => {
        // Keep absolute bar-relative timestamps (silence before first stroke is preserved on replay).
        state.replayPositions.push({ x: 0, y: 0, mouseHeld: false });
        state.replayIndices.push(1);
        state.replayMouseHeldStates.push(false);
        state.previousReplayMouseHeldStates.push(false);
        state.replayCursors.push({
            type: 'replay',
            x: 0, y: 0, mouseHeld: false,
            recordingIndex: i + 1,
            body: null, anchored: false,
            joint: null
        });
    });
    state.isReplaying = true;
    state.currentEvents = [];
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;
    state.spawnEvents = [];
}

/**
 * Returns true if the recording should replay on the given bar number.
 * schedule = null means always active (looper behavior).
 * barRecord.muted = true suppresses replay entirely.
 * @param {Object} barRecord
 * @param {number} barNumber
 */
function isActiveOnBar(barRecord, barNumber) {
    if (barRecord.muted) return false;
    const s = barRecord.schedule;
    if (!s) return true;
    if (barNumber < s.startBar) return false;
    if (s.endBar != null && barNumber >= s.endBar) return false;
    return true;
}

/**
 * Map wall-clock phase (seconds into loop, same units as getPhase / elapsed % ld) to recorded event time,
 * including trim window and timeline scale (offset handled inside from raw phaseTime).
 * @param {{ loopDuration?: number, timeline?: object, sourceDuration?: number, trimStart?: number, trimEnd?: number }} barRecord
 * @param {number} phaseTime
 */
function recordingPhaseToLocalTime(barRecord, phaseTime) {
    const ld = (typeof barRecord.loopDuration === 'number' && barRecord.loopDuration > 0) ? barRecord.loopDuration : 4;
    const timeline = barRecord.timeline || {};
    const offset = (typeof timeline.offset === 'number' && Number.isFinite(timeline.offset)) ? timeline.offset : 0;
    const scaleRaw = (typeof timeline.scale === 'number' && Number.isFinite(timeline.scale)) ? timeline.scale : 1;
    const scaleTm = scaleRaw > 0 ? scaleRaw : 1;
    let ph = phaseTime - offset;
    ph = ((ph % ld) + ld) % ld;
    const S = (typeof barRecord.sourceDuration === 'number' && barRecord.sourceDuration > 0)
        ? barRecord.sourceDuration
        : ld;
    let ts = Math.max(0, barRecord.trimStart ?? 0);
    let te = Math.max(0, barRecord.trimEnd ?? 0);
    const maxPair = Math.max(0, S - 0.03);
    if (ts + te > maxPair) {
        const sum = ts + te;
        const f = sum > 0 ? maxPair / sum : 0;
        ts *= f;
        te *= f;
    }
    const contentSpan = Math.max(1e-6, S - ts - te);
    return ts + (ph / ld) * contentSpan * scaleTm;
}

/**
 * Advance replay cursors based on the current total elapsed time.
 * Each recording loops independently using its own loopDuration and startTotalTime.
 * @param {number} totalTime - musicTiming.getTotalTime()
 */
function updateReplayPositions(totalTime) {
    if (!state.isReplaying) return;
    state.previousReplayMouseHeldStates = [...(state.replayMouseHeldStates || [])];
    state.allRecordings.forEach((barRecord, i) => {
        if (barRecord.muted) {
            if (state.replayPositions[i]) {
                state.replayPositions[i] = { ...state.replayPositions[i], mouseHeld: false };
            }
            state.replayMouseHeldStates[i] = false;
            return;
        }
        const ld = (typeof barRecord.loopDuration === 'number' && barRecord.loopDuration > 0) ? barRecord.loopDuration : 4;
        const st = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
        const effectiveSt = st + (barRecord.phaseOffset || 0);
        const elapsed = totalTime - effectiveSt;
        if (elapsed < 0) return;
        if (!isActiveOnBar(barRecord, Math.floor(elapsed / ld))) {
            if (state.replayPositions[i]) {
                state.replayPositions[i] = { ...state.replayPositions[i], mouseHeld: false };
            }
            state.replayMouseHeldStates[i] = false;
            return;
        }
        // Use audio hardware clock when available to prevent drift between audio and visual cursor
        const phaseTime = (typeof barRecord.getPhase === 'function')
            ? (barRecord.getPhase() ?? elapsed % ld)
            : elapsed % ld;
        const events = barRecord.mouseEvents || [];
        if (!events.length) return;
        const localTime = recordingPhaseToLocalTime(barRecord, phaseTime);
        const prevLocalTime = state.replayLocalTimes ? state.replayLocalTimes[i] : undefined;
        state.replayLocalTimes[i] = localTime;
        const n = events.length;
        const firstEvent = events[0];
        const firstTs = firstEvent?.timestamp ?? 0;

        // localTime == firstTs must include the first event, so "held" matches.
        const pox = barRecord.pathOffset?.x ?? 0;
        const poy = barRecord.pathOffset?.y ?? 0;

        if (localTime < firstTs) {
            state.replayPositions[i] = { x: firstEvent.x + pox, y: firstEvent.y + poy, mouseHeld: false };
            state.replayMouseHeldStates[i] = false;
            state.replayIndices[i] = 1;
            return;
        }

        // Reset index when time goes backwards (loop wrap or seek)
        const shouldReset = prevLocalTime != null && localTime < prevLocalTime - 1e-9;
        let j = shouldReset ? 1 : (state.replayIndices[i] ?? 1);
        while (j < n && (events[j]?.timestamp ?? 0) <= localTime) j++;
        let held = false;
        for (let k = 0; k < n && (events[k]?.timestamp ?? 0) <= localTime; k++) {
            if (events[k].isPressed) { held = true; state.replayPressTools[i] = events[k].tool ?? null; }
            if (events[k].isReleased) held = false;
        }
        state.replayMouseHeldStates[i] = held;
        const currentEvent = j >= n ? events[n - 1] : events[j - 1];
        state.replayPositions[i] = {
            x: (currentEvent?.x ?? 0) + pox,
            y: (currentEvent?.y ?? 0) + poy,
            mouseHeld: held
        };
        state.replayIndices[i] = j;
    });
}

function getCurrentReplayPositions() {
    return state.replayPositions;
}

/**
 * Get spawn events due to fire in the window (lastTotalTime, totalTime].
 * Each recording loops independently; wrap-around at loop boundaries is handled.
 * @param {number} lastTotalTime
 * @param {number} totalTime
 * @returns {Array<{ x: number, y: number, kind: string, payload: any, timestamp: number }>}
 */
function getDueSpawnEvents(lastTotalTime, totalTime) {
    const result = [];
    for (const barRecord of state.allRecordings) {
        if (barRecord.muted) continue;
        const ld = (typeof barRecord.loopDuration === 'number' && barRecord.loopDuration > 0) ? barRecord.loopDuration : 4;
        const st = typeof barRecord.startTotalTime === 'number' ? barRecord.startTotalTime : 0;
        const effectiveSt = st + (barRecord.phaseOffset || 0);
        const elapsed = totalTime - effectiveSt;
        const lastElapsed = lastTotalTime - effectiveSt;
        if (elapsed < 0) continue;
        if (!isActiveOnBar(barRecord, Math.floor(elapsed / ld))) continue;

        const phaseCurr = ((elapsed % ld) + ld) % ld;
        const effectiveLastElapsed = Math.max(0, lastElapsed);
        const phaseLast = ((effectiveLastElapsed % ld) + ld) % ld;
        const wrappedAround = Math.floor(elapsed / ld) > Math.floor(effectiveLastElapsed / ld);
        const ltCurr = recordingPhaseToLocalTime(barRecord, phaseCurr);
        const ltLast = recordingPhaseToLocalTime(barRecord, phaseLast);

        const ox = barRecord.pathOffset?.x ?? 0;
        const oy = barRecord.pathOffset?.y ?? 0;
        const track = barRecord.spawnEvents || [];
        for (const e of track) {
            const t = e.timestamp ?? 0;
            const shouldFire = wrappedAround ? (t >= ltLast || t <= ltCurr) : (t > ltLast && t <= ltCurr);
            if (shouldFire) {
                result.push({ ...e, x: (e.x ?? 0) + ox, y: (e.y ?? 0) + oy });
            }
        }
    }
    if (state.debugSpawnReplay && result.length > 0) {
        console.log('[spawn replay] due', result.length, result.map(e => e.kind));
    }
    return result;
}

function getState() {
    return state;
}

/**
 * Scale all event timestamps by (newDuration / oldDuration).
 * Use when decreasing bar length so recordings stay at the same % into the bar.
 * @param {number} oldDuration
 * @param {number} newDuration
 */
function scaleBarTimestamps(oldDuration, newDuration) {
    if (oldDuration <= 0) return;
    const scale = newDuration / oldDuration;
    function scaleEvent(e) {
        if (e && typeof e.timestamp === 'number') e.timestamp = e.timestamp * scale;
    }
    state.currentEvents.forEach(scaleEvent);
    state.allRecordings.forEach(barRecord => {
        (barRecord.mouseEvents || []).forEach(scaleEvent);
        (barRecord.spawnEvents || []).forEach(scaleEvent);
    });
    state.spawnEvents.forEach(scaleEvent);
}

function resetState() {
    state.currentEvents = [];
    state.allRecordings = [];
    state.spawnEvents = [];
    state.replayPositions = [];
    state.replayIndices = [];
    state.replayLocalTimes = [];
    state.replayMouseHeldStates = [];
    state.previousReplayMouseHeldStates = [];
    state.replayCursors = [];
    state.isReplaying = false;
    state.lastMousePos = { x: 0, y: 0 };
    state.isMouseHeld = false;
    state.lastRecordedTimestamp = 0;
    state.barNumber = 0;
    state.currentBarTime = 0;
    state.gameStartTime = 0;
}

/** Column order for compact array encoding (avoids repeating keys; ~80% of snapshot is recordings). */
const MOUSE_EVENT_KEYS = ['x', 'y', 'dt', 'isPressed', 'isReleased', 'timestamp', 'mouseHeld'];
const SPAWN_EVENT_KEYS = ['x', 'y', 'kind', 'payload', 'timestamp'];

function mouseEventToRow(e) {
    return [e.x, e.y, e.dt, e.isPressed, e.isReleased, e.timestamp, e.mouseHeld];
}

function rowToMouseEvent(row) {
    return {
        x: row[0], y: row[1], dt: row[2],
        isPressed: row[3], isReleased: row[4],
        timestamp: row[5], mouseHeld: row[6]
    };
}

/** Run-length encode array to [[value, count], ...]. Saves space when many consecutive values repeat (e.g. zeros). */
function rleEncode(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return [];
    const out = [];
    let i = 0;
    while (i < arr.length) {
        const v = arr[i];
        let n = 0;
        while (i < arr.length && arr[i] === v) { i++; n++; }
        out.push([v, n]);
    }
    return out;
}

function rleExpand(rle) {
    if (!Array.isArray(rle)) return [];
    const out = [];
    for (const [v, n] of rle) {
        for (let i = 0; i < n; i++) out.push(v);
    }
    return out;
}

/** Delta + RLE encode mouse event rows. v2: { base, runSpecs, dx, dy, dt }. v3: same but rleDx, rleDy, rleDt or dtConst for smaller size. */
function encodeMouseEventRowsDeltaRLE(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    if (rows.length === 1) return [rows[0].slice()];
    // Important: we reconstruct per-event timestamps on decode by accumulating per-step deltas.
    // The rest of the system may pass `dt` as 0 (live game does), so timestamp deltas must come
    // from the actual recorded `timestamp` field (row[5]), not from row[2].
    const base = [rows[0][0], rows[0][1], 0, rows[0][5]]; // x0, y0, dt0(unused), ts0
    const runSpecs = [];
    const dx = [], dy = [], dt = [];
    let run = [rows[0][3], rows[0][4], rows[0][6], 1]; // isP, isR, held, count
    for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const key = [r[3], r[4], r[6]]; // isP, isR, held
        if (key[0] === run[0] && key[1] === run[1] && key[2] === run[2]) {
            run[3]++;
        } else {
            runSpecs.push(run.slice());
            run = [r[3], r[4], r[6], 1];
        }
        dx.push(r[0] - rows[i - 1][0]);
        dy.push(r[1] - rows[i - 1][1]);
        // Use timestamp delta (sec) between consecutive events.
        // rows[*][5] is the absolute bar-relative timestamp for that event.
        dt.push((r[5] ?? 0) - (rows[i - 1][5] ?? 0));
    }
    runSpecs.push(run);
    // RLE the delta arrays (lots of zeros and repeated dt in practice)
    const rleDx = rleEncode(dx);
    const rleDy = rleEncode(dy);
    const rleDt = rleEncode(dt);
    const dtConst = (rleDt.length === 1 && rleDt[0][1] === dt.length) ? rleDt[0][0] : null;
    return {
        v: 2,
        base,
        runSpecs,
        rleDx,
        rleDy,
        ...(dtConst != null ? { dtConst } : { rleDt }),
    };
}

/** Decode delta+RLE back to array of 7-element rows. Accepts v2 with dx/dy/dt or rleDx/rleDy/rleDt (or dtConst). */
function decodeMouseEventRowsDeltaRLE(enc) {
    if (!enc || enc.v !== 2 || !Array.isArray(enc.runSpecs)) return null;
    const { base, runSpecs } = enc;
    const nDeltas = runSpecs.reduce((s, x) => s + (x[3] || 0), 0) - 1;
    const dx = enc.rleDx ? rleExpand(enc.rleDx) : (enc.dx || []);
    const dy = enc.rleDy ? rleExpand(enc.rleDy) : (enc.dy || []);
    let dt = enc.dtConst != null
        ? Array(nDeltas).fill(enc.dtConst)
        : (enc.rleDt ? rleExpand(enc.rleDt) : (enc.dt || []));
    const out = [];
    let x = base[0], y = base[1], ts = base[3], di = 0;
    const push = (px, py, pdt, isP, isR, held) => out.push([px, py, pdt, isP, isR, ts, held]);
    push(x, y, base[2], runSpecs[0][0], runSpecs[0][1], runSpecs[0][2]);
    for (let ri = 0; ri < runSpecs.length; ri++) {
        const [isP, isR, held, n] = runSpecs[ri];
        for (let j = (ri === 0 ? 1 : 0); j < n; j++) {
            const idx = di++;
            x += dx[idx]; y += dy[idx]; ts += dt[idx];
            push(x, y, dt[idx], isP, isR, held);
        }
    }
    return out;
}

function spawnEventToRow(e) {
    return [e.x, e.y, e.kind, e.payload, e.timestamp];
}

function rowToSpawnEvent(row) {
    return { x: row[0], y: row[1], kind: row[2], payload: row[3], timestamp: row[4] };
}

/** Encode one recording (array of event objects) to v2 delta+RLE or v1 row array. */
function encodeMouseRecording(events) {
    const rows = events.map(mouseEventToRow);
    return rows.length > 1 ? encodeMouseEventRowsDeltaRLE(rows) : rows;
}

/** Decode one recording (v2 object, v1 row array, or legacy objects) to array of event objects. */
function decodeMouseRecording(rec) {
    if (rec && typeof rec === 'object' && rec.v === 2) {
        const rows = decodeMouseEventRowsDeltaRLE(rec);
        return rows ? rows.map(rowToMouseEvent) : [];
    }
    if (!Array.isArray(rec)) return rec ? [{ ...rec }] : [];
    return rec.map(e => isCompactMouseRow(e) ? rowToMouseEvent(e) : { ...e });
}

/** Serializable snapshot of recordings for save/load. Bar/time are not saved (restored at 0).
 *  Extra JSON-safe fields on a bar record persist by default; only EPHEMERAL_BAR_RECORD_KEYS are dropped. */
function getSerializableState() {
    const persistOmissions = [];
    return {
        currentEvents: encodeMouseRecording(state.currentEvents),
        allRecordings: state.allRecordings.map((barRecord, index) => {
            const { fields, omissions } = collectBarRecordPersistFields(barRecord);
            for (const o of omissions) persistOmissions.push({ where: `recordings[${index}]`, ...o });
            const base = {
                mouseEvents: encodeMouseRecording(barRecord.mouseEvents || []),
                spawnEvents: (barRecord.spawnEvents || []).map(spawnEventToRow),
                ...fields
            };
            const pressTools = {};
            for (const e of (barRecord.mouseEvents || [])) {
                if (e.isPressed && e.tool) pressTools[String(e.timestamp)] = e.tool;
            }
            if (Object.keys(pressTools).length > 0) base.pressTools = pressTools;
            return base;
        }),
        spawnEvents: state.spawnEvents.map(spawnEventToRow),
        ...(persistOmissions.length ? { persistOmissions } : {})
        // barNumber, currentBarTime, gameStartTime omitted: transient; load always restores at 0 bar time
    };
}

function isCompactMouseRow(row) {
    return Array.isArray(row) && row.length >= 7 && typeof row[0] === 'number';
}

function isCompactSpawnRow(row) {
    return Array.isArray(row) && row.length >= 5;
}

/** Restore recordings and bar/time from a saved snapshot. Call updateReplayPositions(currentBarTime) after. */
function loadState(snapshot) {
    if (snapshot == null) return;
    state.currentEvents = decodeMouseRecording(snapshot.currentEvents);
    if (!Array.isArray(state.currentEvents)) state.currentEvents = [];
    state.allRecordings = Array.isArray(snapshot.allRecordings)
        ? snapshot.allRecordings.map(rec => {
            const mouseEvents = decodeMouseRecording(rec.mouseEvents) || [];
            const spawnEvents = Array.isArray(rec.spawnEvents)
                ? rec.spawnEvents.map(e => isCompactSpawnRow(e) ? rowToSpawnEvent(e) : { ...e })
                : [];
            const timeline = rec.timeline && typeof rec.timeline === 'object'
                ? { offset: rec.timeline.offset, scale: rec.timeline.scale }
                : undefined;
            const pathOff = rec.pathOffset && typeof rec.pathOffset === 'object'
                ? { x: rec.pathOffset.x, y: rec.pathOffset.y }
                : undefined;
            const br = makeBarRecord(mouseEvents, spawnEvents, timeline, pathOff);
            for (const [key, value] of Object.entries(rec)) {
                if (key === 'mouseEvents' || key === 'spawnEvents' || BAR_RECORD_SNAPSHOT_ONLY_KEYS.has(key)) continue;
                if (EPHEMERAL_BAR_RECORD_KEYS.has(key)) continue;
                br[key] = value;
            }
            // Prefer new loopDuration field; fall back to old loopBars * assumed 4s barDuration
            if (typeof rec.loopDuration !== 'number' && typeof rec.loopBars === 'number' && rec.loopBars > 0) {
                br.loopDuration = rec.loopBars * 4;
            }
            if (typeof br.sourceDuration !== 'number' && typeof br.loopDuration === 'number') {
                br.sourceDuration = br.loopDuration;
            }
            if (rec.pressTools && typeof rec.pressTools === 'object') {
                for (const e of mouseEvents) {
                    if (e.isPressed) { const t = rec.pressTools[String(e.timestamp)]; if (t) e.tool = t; }
                }
            }
            return br;
        })
        : [];
    state.spawnEvents = Array.isArray(snapshot.spawnEvents)
        ? snapshot.spawnEvents.map(e => isCompactSpawnRow(e) ? rowToSpawnEvent(e) : { ...e })
        : [];
    state.gameStartTime = 0;
    state.replayPositions = [];
    state.replayIndices = [];
    state.replayMouseHeldStates = [];
    state.previousReplayMouseHeldStates = [];
    state.replayCursors = [];
    rebuildReplayState();
    state.lastMousePos = state.currentEvents.length ? state.currentEvents[state.currentEvents.length - 1] : { x: 0, y: 0 };
    state.lastRecordedTimestamp = 0;
    state.strokeStartIndex = -1;
}

export const mouseRecorderSystem = {
    recordingPhaseToLocalTime,
    recordMouseEvent,
    recordSpawnEvent,
    pointToLineDistance,
    findReplayLineUnderMouse,
    findReplayRecordingNearWorld,
    getStrokesInRecording,
    removeRecordingByIndex,
    insertRecordingAtIndex,
    removeStrokeFromRecording,
    insertStrokeIntoRecording,
    removeStrokeFromCurrentRecording,
    startNewBar,
    updateReplayPositions,
    getCurrentReplayPositions,
    getDueSpawnEvents,
    hasVisibleTrail,
    getRecordingSummary,
    getSpawnTrackSummary,
    getBarRecordingSummary,
    getState,
    getSerializableState,
    clonePersistedBarRecord,
    loadState,
    resetState,
    scaleBarTimestamps,
    isActiveOnBar,
    advanceLooperBar,
    commitLooperRecording,
    discardLooperRecording,
    clearCurrentBarEvents,
    rebuildReplayState,
    state
};
