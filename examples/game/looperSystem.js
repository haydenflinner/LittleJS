/**
 * Looper System — manages looper pedal states.
 *
 * Pedal lifecycle:
 *   empty → [tap] → recording  (starts immediately)
 *   recording → [tap] → playing  (commits immediately, loop duration = elapsed time)
 *   playing → [tap] → muted
 *   muted   → [tap] → playing
 *   any occupied state + [hold] → deleted → empty
 *
 * When a pedal becomes occupied an extra empty pedal appears to the right.
 * Pedals wrap in the toolbar; this cap is only a safety bound, not a layout rule.
 */

'use strict';

// Visually distinct hues (0–1 fractions for LittleJS hsl())
export const LOOPER_HUES = [
    0.00, 0.35, 0.62, 0.12, 0.50, 0.82, 0.22, 0.72,
    0.07, 0.44, 0.58, 0.18, 0.90, 0.28, 0.48, 0.68
];

export const MAX_PEDALS = 64;

let _pedals = [];
let _nextId = 0;
let _nextHueIndex = 0;

function _newEmpty() {
    return { id: _nextId++, state: 'empty', hue: null, recordingIndex: null, loopBars: null };
}

export function init() {
    _pedals = [_newEmpty()];
    _nextHueIndex = 0;
}

export function getPedals() { return _pedals; }

function _activePedalIndex() {
    return _pedals.findIndex(p => p.state === 'armed' || p.state === 'recording');
}

/**
 * Tap a pedal. Returns the updated pedal, or null if tap was rejected
 * (e.g. tried to arm while another pedal is already recording).
 */
export function tapPedal(id) {
    const p = _pedals.find(p => p.id === id);
    if (!p) return null;
    switch (p.state) {
        case 'empty':
            if (_activePedalIndex() >= 0) return null; // another pedal is live
            if (_pedals.filter(p2 => p2.state !== 'empty').length >= MAX_PEDALS) return null;
            p.state = 'recording'; // start immediately, no arm/wait
            p.hue = LOOPER_HUES[_nextHueIndex % LOOPER_HUES.length];
            _nextHueIndex++;
            _ensureTrailingEmpty();
            break;
        case 'recording':
            p.state = 'playing';
            _ensureTrailingEmpty();
            break;
        case 'playing':
            p.state = 'muted';
            break;
        case 'muted':
            p.state = 'playing';
            break;
        default:
            return null;
    }
    return p;
}

/**
 * Called at every bar start. Transitions any armed pedal to recording.
 * Returns the pedal that started recording, or null.
 */
export function onBarStart() {
    const p = _pedals.find(p => p.state === 'armed');
    if (p) { p.state = 'recording'; return p; }
    return null;
}

/**
 * Called at every bar end. If a pending-stop pedal exists, commits it.
 * @param {number} loopBarsRecorded — bars elapsed since _looperRecordingStartBar
 * Returns the pedal that committed, or null.
 */
export function onBarEnd(loopBarsRecorded) {
    const p = _pedals.find(p => p.state === 'pending-stop');
    if (!p) return null;
    p.loopBars = Math.max(1, loopBarsRecorded);
    p.state = 'playing';
    _ensureTrailingEmpty();
    return p;
}

/** After a loop commits, wire its allRecordings index back to the pedal. */
export function setRecordingIndex(pedalId, index) {
    const p = _pedals.find(p => p.id === pedalId);
    if (p) p.recordingIndex = index;
}

/**
 * Hold = delete. Returns { recordingIndex, wasActive } so caller can clean up, or null.
 */
export function deletePedal(id) {
    const p = _pedals.find(p => p.id === id);
    if (!p || p.state === 'empty') return null;
    const result = { recordingIndex: p.recordingIndex, wasActive: _activePedalIndex() >= 0 && (p.state === 'recording' || p.state === 'armed') };
    if (result.wasActive) _nextHueIndex = Math.max(0, _nextHueIndex - 1);
    p.state = 'empty';
    p.hue = null;
    p.recordingIndex = null;
    p.loopBars = null;
    _pruneTrailingEmpties();
    _ensureTrailingEmpty();
    return result;
}

/**
 * Programmatically add a pedal in 'playing' state with a given hue and recordingIndex.
 * Used when restoring recordings embedded in a symbol.
 * Returns the new pedal.
 */
export function addPlayingPedal(hue, recordingIndex) {
    if (_pedals.filter(p => p.state !== 'empty').length >= MAX_PEDALS) return null;
    const p = _newEmpty();
    p.state = 'playing';
    p.hue = hue ?? LOOPER_HUES[_nextHueIndex % LOOPER_HUES.length];
    _nextHueIndex++;
    p.recordingIndex = recordingIndex ?? null;
    // Insert before any trailing empty
    const lastOccupied = _pedals.findLastIndex(p2 => p2.state !== 'empty');
    _pedals.splice(lastOccupied + 1, 0, p);
    _ensureTrailingEmpty();
    return p;
}

/** True if any pedal is currently in armed/recording/pending-stop. */
export function isRecordingActive() {
    return _activePedalIndex() >= 0;
}

/** The pedal in recording state, or null. */
export function getRecordingPedal() {
    return _pedals.find(p => p.state === 'recording') || null;
}

/** Recording indices for all muted pedals. */
export function getMutedRecordingIndices() {
    return _pedals.filter(p => p.state === 'muted' && p.recordingIndex != null).map(p => p.recordingIndex);
}

function _ensureTrailingEmpty() {
    const hasOccupied = _pedals.some(p => p.state !== 'empty');
    if (hasOccupied && _pedals.length < MAX_PEDALS && _pedals[_pedals.length - 1].state !== 'empty') {
        _pedals.push(_newEmpty());
    }
}

function _pruneTrailingEmpties() {
    while (_pedals.length > 1
        && _pedals[_pedals.length - 1].state === 'empty'
        && _pedals[_pedals.length - 2].state === 'empty') {
        _pedals.pop();
    }
    if (_pedals.length === 0) _pedals.push(_newEmpty());
}

export function serialize() {
    return { pedals: _pedals.map(p => ({ ...p })), nextId: _nextId, nextHueIndex: _nextHueIndex };
}

export function deserialize(data) {
    if (!data?.pedals) { init(); return; }
    _pedals = data.pedals.map(p => ({ ...p }));
    _nextId = typeof data.nextId === 'number' ? data.nextId : _pedals.length;
    _nextHueIndex = typeof data.nextHueIndex === 'number' ? data.nextHueIndex : 0;
    if (_pedals.length === 0) _pedals.push(_newEmpty());
}

export const looperSystem = {
    init, getPedals, tapPedal, onBarStart, onBarEnd,
    setRecordingIndex, deletePedal, isRecordingActive,
    getRecordingPedal, getMutedRecordingIndices,
    addPlayingPedal,
    serialize, deserialize, LOOPER_HUES, MAX_PEDALS
};
