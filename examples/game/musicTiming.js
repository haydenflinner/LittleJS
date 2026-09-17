/**
 * Music timing - simple bar clock for Eval World (replay is bar-synced).
 * Port of music.fnl timing concepts.
 */

'use strict';

let barDuration = 4; // seconds per bar (the actual clock duration, may grow on extension)
let minBarDuration = 4; // user-set floor; auto-shrink never goes below this

let barNumber = 0;
let currentBarTime = 0; // 0..barDuration within current bar
let totalTime = 0;
/** totalTime value that maps to bar phase 0. Set when first loop commits so the playhead
 *  tracks the recording's start rather than an arbitrary game-start offset. */
let barOrigin = 0;

/**
 * Call every frame with engine dt (e.g. LJS.timeDelta).
 * @param {number} dt
 */
function update(dt) {
    totalTime += dt;
    currentBarTime += dt;
    while (currentBarTime >= barDuration) {
        currentBarTime -= barDuration;
        barNumber += 1;
    }
}

function getBarNumber() {
    return barNumber;
}

function getCurrentBarTime() {
    return currentBarTime;
}

function getBarDuration() {
    return barDuration;
}

function getTotalTime() {
    return totalTime;
}

function getExpectedBarStartTime(bar) {
    return (bar - 1) * barDuration;
}

function getMinBarDuration() {
    return minBarDuration;
}

function getBarOrigin() {
    return barOrigin;
}

/**
 * Set the minimum bar duration (floor for auto-shrink). Does not affect the current bar clock.
 * @param {number} seconds
 */
function setMinBarDuration(seconds) {
    const s = Number(seconds);
    if (!isFinite(s) || s <= 0) return;
    minBarDuration = s;
}

function reset() {
    barNumber = 0;
    currentBarTime = 0;
    totalTime = 0;
    barOrigin = 0;
    // minBarDuration is intentionally NOT reset — it's a user preference, not transient clock state.
}

/**
 * Set the bar duration in seconds.
 * Keeps totalTime so the clock doesn't jump; bar number and current bar time are recomputed
 * relative to barOrigin.
 * @param {number} seconds
 */
function setBarDuration(seconds) {
    const s = Number(seconds);
    if (!isFinite(s) || s <= 0) return;
    barDuration = s;
    const elapsed = totalTime - barOrigin;
    barNumber = Math.floor(Math.max(0, elapsed) / barDuration);
    currentBarTime = Math.max(0, elapsed) - barNumber * barDuration;
}

/**
 * Re-anchor the bar phase to a specific totalTime origin without changing totalTime.
 * After calling, currentBarTime reflects (totalTime - origin) % barDuration.
 * Call after the first loop commits to align the playhead to the recording's start time.
 * @param {number} origin - totalTime value that should be treated as bar phase 0
 */
function setBarOrigin(origin) {
    const o = Number(origin);
    if (!isFinite(o)) return;
    barOrigin = o;
    const elapsed = totalTime - barOrigin;
    barNumber = Math.floor(Math.max(0, elapsed) / barDuration);
    currentBarTime = Math.max(0, elapsed) - barNumber * barDuration;
}

/**
 * Compute the bar duration that fits all recordings, clamped to minBarDuration.
 * Pure function — does not mutate any timing state.
 * @param {Array} allRecordings - from mouseRecorderSystem.getState().allRecordings
 * @param {number} [minDur] - floor (defaults to current minBarDuration)
 * @returns {number}
 */
function computeAutoBarDuration(allRecordings, minDur) {
    const floor = typeof minDur === 'number' && minDur > 0 ? minDur : minBarDuration;
    if (!Array.isArray(allRecordings) || allRecordings.length === 0) return floor;
    let latest = 0;
    for (const rec of allRecordings) {
        const offset = rec?.timeline?.offset ?? 0;
        const mouseEvents = rec?.mouseEvents ?? [];
        const spawnEvents = rec?.spawnEvents ?? [];
        let lastTs = 0;
        if (mouseEvents.length > 0) {
            const ts = mouseEvents[mouseEvents.length - 1]?.timestamp ?? 0;
            if (ts > lastTs) lastTs = ts;
        }
        if (spawnEvents.length > 0) {
            const ts = spawnEvents[spawnEvents.length - 1]?.timestamp ?? 0;
            if (ts > lastTs) lastTs = ts;
        }
        const end = offset + lastTs;
        if (end > latest) latest = end;
    }
    return latest > 0 ? Math.max(floor, latest) : floor;
}

/** Get current timing state for save/load. */
function getState() {
    return { barNumber, currentBarTime, totalTime, barOrigin };
}

/** Restore timing state (e.g. after load). */
function setState(state) {
    if (state == null) return;
    if (typeof state.barNumber === 'number') barNumber = state.barNumber;
    if (typeof state.currentBarTime === 'number') currentBarTime = state.currentBarTime;
    if (typeof state.totalTime === 'number') totalTime = state.totalTime;
    if (typeof state.barOrigin === 'number') barOrigin = state.barOrigin;
}

export const musicTiming = {
    update,
    getBarNumber,
    getCurrentBarTime,
    getBarDuration,
    getMinBarDuration,
    setMinBarDuration,
    getBarOrigin,
    getTotalTime,
    getExpectedBarStartTime,
    reset,
    getState,
    setState,
    setBarDuration,
    setBarOrigin,
    computeAutoBarDuration
};
