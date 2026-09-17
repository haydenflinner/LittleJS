/**
 * Shared persistence layer for trained gesture samples.
 * Used by calibrate.html, bulk-calibrate.html, and evalWorld.js.
 */

import { QDollarRecognizer, Point } from './qdollar-recognizer/qdollar.js';

const STORE_KEY    = 'spread-gestures';
const SUPPRESS_KEY = 'spread-gestures-suppressed';

export function loadSamples() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); }
    catch { return []; }
}

export function saveSamples(samples) {
    localStorage.setItem(STORE_KEY, JSON.stringify(samples));
}

export function getSuppressed() {
    try { return new Set(JSON.parse(localStorage.getItem(SUPPRESS_KEY) || '[]')); }
    catch { return new Set(); }
}

export function saveSuppressed(set) {
    localStorage.setItem(SUPPRESS_KEY, JSON.stringify([...set]));
}

/** Build a QDollarRecognizer loaded with user-trained gestures from localStorage. */
export function buildRecognizer() {
    const r = new QDollarRecognizer();
    const suppressed = getSuppressed();
    r.PointClouds = r.PointClouds.filter(pc => !suppressed.has(pc.Name));
    for (const { name, points } of loadSamples()) {
        r.AddGesture(name, points.map(p => new Point(p.x, p.y, p.id)));
    }
    return r;
}
