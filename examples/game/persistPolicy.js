/**
 * Which live `.type` values are the Place vs editor helpers.
 * Keep this module free of LittleJS so unit tests can classify types without the engine.
 */

'use strict';

/**
 * Helpers that exist in the physics world only while you are drawing/editing.
 * Everything else with a `.type` is the Place and must round-trip.
 */
export const EPHEMERAL_OBJECT_TYPES = ['spring-anchor'];

/**
 * World object types. Keep this in lockstep with serializeObject/deserializeObject.
 * Do not add a constructor type without adding it here (the persistTypes test will fail).
 */
export const PERSISTED_OBJECT_TYPES = ['value', 'function', 'eval', 'magnet', 'prism', 'gate', 'copy', 'list', 'in', 'out', 'module', 'drawn-wall', 'drawn-lava', 'water-wheel', 'clip', 'image', 'pyret-value', 'pyret-code', 'table-factory'];

export function classifyWorldObjectType(type) {
    if (type && EPHEMERAL_OBJECT_TYPES.includes(type)) return 'ephemeral';
    if (type && PERSISTED_OBJECT_TYPES.includes(type)) return 'world';
    return 'unclassified';
}

export function isPersistedEvalWorldType(type) {
    return !!(type && PERSISTED_OBJECT_TYPES.includes(type));
}

/**
 * Recording keys that are live runtime, not the Place (functions, scrub hooks).
 */
export const EPHEMERAL_BAR_RECORD_KEYS = new Set([
    'getPhase',
    '_savedGetPhaseForTimelineScrub',
]);

/** Encoded separately (delta+RLE / spawn rows), not copied as plain JSON. */
export const BAR_RECORD_ENCODED_KEYS = new Set(['mouseEvents', 'spawnEvents']);

/** Snapshot-only keys that must not be copied back onto a live bar record. */
export const BAR_RECORD_SNAPSHOT_ONLY_KEYS = new Set(['pressTools', 'loopBars', 'persistOmissions']);

export function isJsonSafePersistValue(value) {
    if (value === null) return true;
    const t = typeof value;
    if (t === 'number') return Number.isFinite(value);
    if (t === 'string' || t === 'boolean') return true;
    if (t !== 'object') return false;
    if (Array.isArray(value)) return value.every(isJsonSafePersistValue);
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Object.values(value).every(isJsonSafePersistValue);
}

export function cloneJsonSafePersistValue(value) {
    if (!isJsonSafePersistValue(value)) return undefined;
    if (value === null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
}

/**
 * Own enumerable fields on a live bar record that belong in the Place snapshot.
 * Unknown JSON-safe keys are included (persist by default). Functions and non-JSON
 * values that are not listed ephemeral are omissions so save can fail loud.
 */
export function collectBarRecordPersistFields(barRecord) {
    const fields = {};
    const omissions = [];
    if (!barRecord || typeof barRecord !== 'object') return { fields, omissions };
    for (const [key, value] of Object.entries(barRecord)) {
        if (BAR_RECORD_ENCODED_KEYS.has(key) || BAR_RECORD_SNAPSHOT_ONLY_KEYS.has(key)) continue;
        if (EPHEMERAL_BAR_RECORD_KEYS.has(key)) continue;
        if (value === undefined) continue;
        if (typeof value === 'function' || !isJsonSafePersistValue(value)) {
            omissions.push({ key, type: typeof value });
            continue;
        }
        fields[key] = cloneJsonSafePersistValue(value);
    }
    return { fields, omissions };
}
