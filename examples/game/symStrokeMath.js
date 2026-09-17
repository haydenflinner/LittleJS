/**
 * Shape-Your-Music geometry (reference/Shape-Your-Music/src/utils/shape.js).
 * Used for melody loop timing + intervals — not for R-VAE latent normalization.
 */
'use strict';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function isBetween(val, a, b) {
    return val >= a && val <= b;
}

export function dist(x1, y1, x2, y2) {
    return Math.hypot(x2 - x1, y2 - y1);
}

/** Signed turn at p2 (degrees), same as SYM getAngle. */
export function getAngleDeg(p1, p2, p3) {
    const atanA = Math.atan2(p1.x - p2.x, p1.y - p2.y);
    const atanC = Math.atan2(p3.x - p2.x, p3.y - p2.y);
    const diff = atanA - atanC;
    return (diff * 180) / Math.PI;
}

/** Map turn angle to scale-degree delta (SYM thetaToScaleDegree). */
export function thetaToScaleDegree(thetaDeg, notesInScale) {
    let theta = thetaDeg;
    if (theta < 0) theta += 360;
    if (theta > 180) theta -= 360;

    const negMult = theta < 0 ? 1 : -1;
    const absTheta = Math.abs(theta);

    const n = Math.max(2, Math.floor(notesInScale));
    const notesInScaleInner = n - 1;
    const dTheta = 180 / notesInScaleInner;
    let lowerBound = 0;
    let upperBound = dTheta;

    let degreeDiff = 0;
    for (let i = notesInScaleInner; i > 0; i--) {
        if (isBetween(absTheta, lowerBound, upperBound)) {
            degreeDiff = i * negMult;
            break;
        }
        lowerBound = upperBound;
        upperBound += dTheta;
    }
    return degreeDiff;
}

/**
 * One edge ending at `tip`: duration = edge length / tempoModifier; next note index from turn at `prev`.
 */
export function getNoteInfoAtTip(prevPrev, prev, tip, prevNoteIndex, notesInScale, tempoModifier) {
    const mod = Math.max(1e-6, tempoModifier);
    const edgeLength = dist(tip.x, tip.y, prev.x, prev.y) / mod;
    const thetaDeg = getAngleDeg(tip, prev, prevPrev);
    const degreeDiff = thetaToScaleDegree(thetaDeg, notesInScale);
    const noteIndex = prevNoteIndex + degreeDiff;
    return { duration: edgeLength, noteIndex, degreeDiff, thetaDeg };
}

export function absTurnAtVertexDeg(A, B, tip) {
    const u1 = B.x - A.x;
    const v1 = B.y - A.y;
    const u2 = tip.x - B.x;
    const v2 = tip.y - B.y;
    const len1 = Math.hypot(u1, v1);
    const len2 = Math.hypot(u2, v2);
    if (len1 < 1e-9 || len2 < 1e-9) return 0;
    const c = clamp((u1 * u2 + v1 * v2) / (len1 * len2), -1, 1);
    return (Math.acos(c) * 180) / Math.PI;
}

const VERTEX_CAP = 64;

/**
 * Reduce a dense pointer trail to vertices (corners vs every min-segment), in order.
 */
export function simplifyPolylineFromSamples(samples, denseMode, minSegWorld, cornerDeg, maxSegWorld) {
    if (!Array.isArray(samples) || samples.length === 0) return [];
    const verts = [];
    const minS = Math.max(1e-4, minSegWorld);
    const cornerRad = (Math.max(0, cornerDeg) * Math.PI) / 180;
    const maxS = Math.max(minS, maxSegWorld);

    for (const tip of samples) {
        if (verts.length === 0) {
            verts.push({ x: tip.x, y: tip.y });
            continue;
        }
        const B = verts[verts.length - 1];
        const segLen = dist(tip.x, tip.y, B.x, B.y);
        if (segLen < minS) continue;
        if (verts.length === 1) {
            verts.push({ x: tip.x, y: tip.y });
            continue;
        }
        const A = verts[verts.length - 2];
        const turnDeg = absTurnAtVertexDeg(A, B, tip);
        const turnRad = (turnDeg * Math.PI) / 180;
        const commitCorner = !denseMode && turnRad >= cornerRad;
        const commitDense = !!denseMode;
        const commitLong = !denseMode && segLen >= maxS;
        if (commitCorner || commitDense || commitLong) verts.push({ x: tip.x, y: tip.y });
        while (verts.length > VERTEX_CAP) verts.shift();
    }
    return verts;
}

export function centroid2D(verts) {
    let x = 0;
    let y = 0;
    const n = verts.length;
    if (n === 0) return { x: 0, y: 0 };
    for (const v of verts) {
        x += v.x;
        y += v.y;
    }
    return { x: x / n, y: y / n };
}

/**
 * Closed polygon schedule like SYM Synth.setNoteEvents: one note per vertex arrival,
 * edge duration = geometric length / tempoModifier (constant speed along perimeter).
 * @returns {{ events: Array<{ time: number, duration: number, noteIndex: number }>, loopDuration: number } | null}
 */
export function buildSymScheduleFromVertices(verts, firstNoteIndex, notesInScale, tempoModifier) {
    const n = verts.length;
    if (n < 3) return null;

    let prevNoteIndex = firstNoteIndex;
    let delay = 0;
    const events = [];

    // Closing edge into V1: travel V0→V1 (turn at V0: incoming from V_{n-1}).
    const e0 = getNoteInfoAtTip(verts[n - 1], verts[0], verts[1], prevNoteIndex, notesInScale, tempoModifier);
    events.push({ time: delay, duration: e0.duration, noteIndex: e0.noteIndex });
    delay += e0.duration;
    prevNoteIndex = e0.noteIndex;

    for (let vi = 2; vi < n; vi++) {
        const prevPrev = verts[vi - 2];
        const prev = verts[vi - 1];
        const tip = verts[vi];
        const info = getNoteInfoAtTip(prevPrev, prev, tip, prevNoteIndex, notesInScale, tempoModifier);
        events.push({ time: delay, duration: info.duration, noteIndex: info.noteIndex });
        delay += info.duration;
        prevNoteIndex = info.noteIndex;
    }

    const prevPrev = verts[n - 2];
    const prev = verts[n - 1];
    const tip = verts[0];
    const last = getNoteInfoAtTip(prevPrev, prev, tip, prevNoteIndex, notesInScale, tempoModifier);
    events.push({ time: delay, duration: last.duration, noteIndex: last.noteIndex });
    delay += last.duration;

    return { events, loopDuration: delay };
}
