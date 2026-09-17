/**
 * Tests for mouseRecorderSystem.js
 * Run with: node tests/mouseRecorderSystem.test.js
 */

import assert from 'assert';
import { mouseRecorderSystem } from '../mouseRecorderSystem.js';

console.log('mouseRecorderSystem tests...');

mouseRecorderSystem.resetState();
const state = mouseRecorderSystem.getState();

// recordMouseEvent (first event must be press or have dt >= minDt to be stored)
mouseRecorderSystem.recordMouseEvent(100, 200, 0, true, false, 0);
assert.strictEqual(state.currentEvents.length, 1);
assert.strictEqual(state.currentEvents[0].x, 100);
assert.strictEqual(state.currentEvents[0].y, 200);
assert.strictEqual(state.currentEvents[0].timestamp, 0);
mouseRecorderSystem.recordMouseEvent(110, 210, 0, false, false, 0.1);
mouseRecorderSystem.recordMouseEvent(120, 220, 0, false, false, 0.2);
mouseRecorderSystem.recordMouseEvent(130, 230, 0, false, true, 0.3);
assert.strictEqual(state.currentEvents.length, 4);
console.log('  recordMouseEvent: ok');

// startNewBar (bar record = { mouseEvents, spawnEvents })
mouseRecorderSystem.startNewBar();
assert.strictEqual(state.allRecordings.length, 1);
const firstBarRecord = state.allRecordings[0];
assert(firstBarRecord.mouseEvents && firstBarRecord.spawnEvents);
assert.strictEqual(firstBarRecord.mouseEvents.length, 4);
assert.strictEqual(state.currentEvents.length, 0);
assert(state.isReplaying);
assert.strictEqual(state.replayPositions.length, 1);
assert.strictEqual(state.replayIndices.length, 1);
console.log('  startNewBar: ok');

// updateReplayPositions: at t=0 should be before first event
mouseRecorderSystem.updateReplayPositions(0);
assert.strictEqual(state.replayPositions[0].x, firstBarRecord.mouseEvents[0].x);
assert.strictEqual(state.replayPositions[0].y, firstBarRecord.mouseEvents[0].y);
// If the first event is a press at timestamp 0, the cursor should be "held" at bar start.
assert.strictEqual(state.replayPositions[0].mouseHeld, true);

// after first event (still at bar times 0, 0.1, …)
const rec = firstBarRecord.mouseEvents;
const t1 = rec[1]?.timestamp ?? 0.1;
mouseRecorderSystem.updateReplayPositions(t1 + 0.01);
assert.strictEqual(state.replayPositions[0].mouseHeld, true);
assert.strictEqual(state.replayPositions[0].x, rec[1].x);
assert.strictEqual(state.replayPositions[0].y, rec[1].y);
console.log('  updateReplayPositions: ok');

// Late first stroke: bar-relative times are kept (not shifted so t0 = first event)
mouseRecorderSystem.resetState();
const stLate = mouseRecorderSystem.getState();
mouseRecorderSystem.recordMouseEvent(9, 9, 0, true, false, 2.0);
mouseRecorderSystem.recordMouseEvent(10, 10, 0, false, true, 2.05);
mouseRecorderSystem.startNewBar();
const lateRec = stLate.allRecordings[0].mouseEvents;
assert.strictEqual(lateRec[0].timestamp, 2.0);
assert.strictEqual(lateRec[1].timestamp, 2.05);
mouseRecorderSystem.updateReplayPositions(0);
assert.strictEqual(stLate.replayPositions[0].mouseHeld, false);
mouseRecorderSystem.updateReplayPositions(2.0);
assert.strictEqual(stLate.replayPositions[0].mouseHeld, true);
console.log('  pre-stroke delay preserved after startNewBar: ok');

// Restore a multi-segment path for the following hit tests
mouseRecorderSystem.resetState();
mouseRecorderSystem.recordMouseEvent(100, 200, 0, true, false, 0);
mouseRecorderSystem.recordMouseEvent(110, 210, 0, false, false, 0.1);
mouseRecorderSystem.recordMouseEvent(120, 220, 0, false, false, 0.2);
mouseRecorderSystem.recordMouseEvent(130, 230, 0, false, true, 0.3);
mouseRecorderSystem.startNewBar();

// pointToLineDistance
const d = mouseRecorderSystem.pointToLineDistance(0, 0, 0, 0, 10, 0);
assert.strictEqual(d, 0);
const d2 = mouseRecorderSystem.pointToLineDistance(5, 10, 0, 0, 10, 0);
assert.strictEqual(d2, 10);
console.log('  pointToLineDistance: ok');

// findReplayLineUnderMouse (we have one recording with segment 0-0.1, 0.1-0.2, 0.2-0.3)
const hit = mouseRecorderSystem.findReplayLineUnderMouse(115, 215, 10);
assert(hit != null);
assert.strictEqual(hit.recordingIndex, 1);
assert(hit.distance < 10);
console.log('  findReplayLineUnderMouse: ok');

// getCurrentReplayPositions
const positions = mouseRecorderSystem.getCurrentReplayPositions();
assert(Array.isArray(positions));
assert.strictEqual(positions.length, 1);
console.log('  getCurrentReplayPositions: ok');

// resetState
mouseRecorderSystem.resetState();
assert.strictEqual(state.currentEvents.length, 0);
assert.strictEqual(state.allRecordings.length, 0);
assert.strictEqual(state.isReplaying, false);
console.log('  resetState: ok');

// round-trip save/load with delta+RLE (multiple events -> v2 encoding)
// Important: live game passes dt=0, so the encoder must reconstruct timestamps from `timestamp`,
// not from the dt field.
mouseRecorderSystem.recordMouseEvent(10, 20, 0, true, false, 0);
mouseRecorderSystem.recordMouseEvent(11, 21, 0, false, false, 0.01);
mouseRecorderSystem.recordMouseEvent(12, 22, 0, false, false, 0.02);
mouseRecorderSystem.recordMouseEvent(13, 23, 0, false, true, 0.03);
const saved = mouseRecorderSystem.getSerializableState();
assert(saved.currentEvents && saved.currentEvents.v === 2, 'currentEvents should be v2 delta+RLE');
mouseRecorderSystem.resetState();
mouseRecorderSystem.loadState(saved);
assert.strictEqual(state.currentEvents.length, 4);
assert.strictEqual(state.currentEvents[0].x, 10);
assert.strictEqual(state.currentEvents[0].y, 20);
assert.strictEqual(state.currentEvents[0].timestamp, 0);
assert.strictEqual(state.currentEvents[1].timestamp, 0.01);
assert.strictEqual(state.currentEvents[2].timestamp, 0.02);
assert.strictEqual(state.currentEvents[3].timestamp, 0.03);
assert.strictEqual(state.currentEvents[3].x, 13);
assert.strictEqual(state.currentEvents[3].y, 23);
assert.strictEqual(state.currentEvents[3].isReleased, true);
console.log('  save/load round-trip (delta+RLE): ok');

// round-trip save/load with committed recordings and spawn events (multiple bars)
mouseRecorderSystem.resetState();
// Bar 0: one stroke + one spawn
mouseRecorderSystem.recordMouseEvent(1, 2, 0, true, false, 0);
mouseRecorderSystem.recordMouseEvent(2, 3, 0, false, false, 0.01);
mouseRecorderSystem.recordMouseEvent(3, 4, 0, false, true, 0.02);
mouseRecorderSystem.recordSpawnEvent(5, 6, 'value', 42, 0.5);
mouseRecorderSystem.startNewBar();
// Bar 1: second stroke, no spawns
mouseRecorderSystem.recordMouseEvent(10, 20, 0, true, false, 0);
mouseRecorderSystem.recordMouseEvent(11, 21, 0, false, true, 0.01);
mouseRecorderSystem.startNewBar();
const savedBars = mouseRecorderSystem.getSerializableState();
mouseRecorderSystem.resetState();
mouseRecorderSystem.loadState(savedBars);
mouseRecorderSystem.updateReplayPositions(0);
const stateAfterLoad = mouseRecorderSystem.getState();
assert.strictEqual(stateAfterLoad.allRecordings.length, 2);
assert.strictEqual(stateAfterLoad.allRecordings[0].mouseEvents.length, 3);
assert.strictEqual(stateAfterLoad.allRecordings[0].spawnEvents.length, 1);
assert.strictEqual(stateAfterLoad.allRecordings[1].mouseEvents.length, 2);
// Replay cursors should be initialized for both bars
assert.strictEqual(stateAfterLoad.replayPositions.length, 2);
assert.strictEqual(stateAfterLoad.replayCursors.length, 2);

// Replay should advance with time after save/load.
// At t just after the 2nd event, held should become true and position should match event[1].
stateAfterLoad.replayIndices; // ensure caching initialized
mouseRecorderSystem.updateReplayPositions(0.011);
assert.strictEqual(stateAfterLoad.replayPositions[0].mouseHeld, true);
assert.strictEqual(stateAfterLoad.replayPositions[0].x, stateAfterLoad.allRecordings[0].mouseEvents[1].x);
assert.strictEqual(stateAfterLoad.replayPositions[0].y, stateAfterLoad.allRecordings[0].mouseEvents[1].y);
console.log('  save/load round-trip with bars + spawns: ok');

// backward compat: load v2 with raw dx, dy, dt (no rleDx/rleDy/dtConst)
const legacyV2 = {
    v: 2,
    base: [10, 20, 0.01, 0],
    runSpecs: [[true, false, true, 1], [false, true, false, 1]],
    dx: [1],
    dy: [1],
    dt: [0.01]
};
mouseRecorderSystem.resetState();
mouseRecorderSystem.loadState({ currentEvents: legacyV2, allRecordings: [], spawnEvents: [] });
assert.strictEqual(state.currentEvents.length, 2);
assert.strictEqual(state.currentEvents[0].x, 10);
assert.strictEqual(state.currentEvents[1].x, 11);
assert.strictEqual(state.currentEvents[1].y, 21);
console.log('  load legacy v2 (raw dx/dy/dt): ok');

mouseRecorderSystem.resetState();
mouseRecorderSystem.recordMouseEvent(1, 2, 0, true, false, 0);
mouseRecorderSystem.recordMouseEvent(2, 3, 0, false, true, 0.01);
mouseRecorderSystem.startNewBar();
const rec0 = mouseRecorderSystem.getState().allRecordings[0];
rec0.volume = 0.35;
rec0.muted = true;
rec0.unlistedMixKnob = 0.42;
rec0.getPhase = () => 0;
rec0.weirdHook = () => 0;
const savedVol = mouseRecorderSystem.getSerializableState();
assert.strictEqual(savedVol.allRecordings[0].volume, 0.35);
assert.strictEqual(savedVol.allRecordings[0].unlistedMixKnob, 0.42, 'JSON-safe recording fields persist without an allowlist');
assert.strictEqual(savedVol.allRecordings[0].muted, true);
assert.ok(savedVol.persistOmissions?.some((o) => o.key === 'weirdHook'), 'non-JSON live fields are persist omissions');
mouseRecorderSystem.resetState();
mouseRecorderSystem.loadState(savedVol);
const loaded = mouseRecorderSystem.getState().allRecordings[0];
assert.strictEqual(loaded.volume, 0.35);
assert.strictEqual(loaded.unlistedMixKnob, 0.42);
assert.strictEqual(loaded.muted, true);
console.log('  recording fields persist by default (volume, mute, unlisted JSON): ok');

console.log('mouseRecorderSystem: all tests passed.\n');
