/**
 * Shape-Your-Music-style melody: constant-speed traverse of a closed stroke polygon.
 * - Edge length / tempoModifier → note duration (time on that edge), like SYM getNoteInfo tempoModifier 200.
 * - Turn at each vertex → scale-degree step (thetaToScaleDegree).
 * - Centroid screen Y → transpose (SYM maps vertical position to noteIndexModifier).
 * - Centroid screen X → stereo pan (SYM convertValToRange on width).
 *
 * Independent of R-VAE: do not use canvas latent normalization for this path.
 */
'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import * as sym from './symStrokeMath.js';

const { vec2 } = LJS;

let enabled = false;
let vertexMode = 'corners';
let notesInScale = 8;
let tempoModifier = 2.5;
let minSegmentWorld = 0.08;
let cornerThresholdDeg = 28;
let maxSegmentWorld = 8;
let firstNoteIndex = 1;
/** SYM default tempo 50 → playbackRate = tempo/50 on Tone.Part */
let symTempo = 50;
let volumeDb = -14;

let part = null;
let synth = null;
let panner = null;
let capture = null;
let pendingTrailTriggerEffects = [];

/** Set true (or globalThis.__SHAPE_MELODY_DEBUG__ = true) to log why a stroke did or did not play. */
let debugLog = false;

/** Last build/capture outcome for debugging (also logged when debugLog is on). */
let lastDiagnostics = {
    phase: 'idle',
    message: '',
    sampleCount: 0,
    vertexCount: 0,
    eventCount: 0,
    loopDuration: 0,
    contextState: '',
    transportState: '',
    transportSeconds: 0,
    partStartTime: 0
};

function getTone() {
    return typeof globalThis.Tone !== 'undefined' ? globalThis.Tone : null;
}

function getTransport(Tone) {
    if (!Tone) return null;
    if (typeof Tone.getTransport === 'function') return Tone.getTransport();
    return Tone.Transport || null;
}

function diag(phase, message, extra) {
    lastDiagnostics = {
        phase,
        message,
        sampleCount: extra?.sampleCount ?? lastDiagnostics.sampleCount,
        vertexCount: extra?.vertexCount ?? lastDiagnostics.vertexCount,
        eventCount: extra?.eventCount ?? lastDiagnostics.eventCount,
        loopDuration: extra?.loopDuration ?? lastDiagnostics.loopDuration,
        contextState: extra?.contextState ?? lastDiagnostics.contextState,
        transportState: extra?.transportState ?? lastDiagnostics.transportState,
        transportSeconds: extra?.transportSeconds ?? lastDiagnostics.transportSeconds,
        partStartTime: extra?.partStartTime ?? lastDiagnostics.partStartTime
    };
    if (debugLog || globalThis.__SHAPE_MELODY_DEBUG__) {
        console.log('[shapeMelody]', phase, message, extra ?? '');
    }
}

/**
 * Part/Loop schedule on the Transport in Tone 14; callbacks do not run until Transport is started.
 */
function ensureContextAndTransportStarted(Tone) {
    if (!Tone) return false;
    const ctx = (typeof Tone.getContext === 'function' ? Tone.getContext() : Tone.context) || null;
    const raw = ctx && (ctx.rawContext || ctx._context || ctx);
    if (raw && raw.state === 'suspended' && typeof Tone.start === 'function') {
        void Tone.start().catch(() => {});
    }
    const transport = getTransport(Tone);
    if (!transport || typeof transport.start !== 'function') return false;
    if (transport.state !== 'started') {
        try {
            transport.start();
        } catch (e) {
            diag('transport', 'Transport.start failed', { err: String(e?.message ?? e) });
            return false;
        }
    }
    return true;
}

/**
 * Tone.Part.start(0) anchors at Transport t=0. After the Transport has run for a while, t=0 is in the
 * past — sub-events never fire. Start the Part at the current Transport time instead.
 */
function getTransportSeconds(Tone) {
    const t = getTransport(Tone);
    if (!t) return 0;
    const s = t.seconds;
    return typeof s === 'number' && Number.isFinite(s) ? s : 0;
}

function convertValToRange(val, inMin, inMax, outMin, outMax) {
    if (inMax === inMin) return outMin;
    const t = (val - inMin) / (inMax - inMin);
    return outMin + t * (outMax - outMin);
}

/** Major-scale MIDI from signed diatonic degree (0 = C4 anchor). */
function majorScaleMidiFromDegree(degree) {
    const pattern = [0, 2, 4, 5, 7, 9, 11];
    let d = degree;
    let midi = 60;
    while (d < 0) {
        d += 7;
        midi -= 12;
    }
    const oct = Math.floor(d / 7);
    const step = d % 7;
    return midi + oct * 12 + pattern[step];
}

function degreeToNoteString(degree) {
    const Tone = getTone();
    const midi = majorScaleMidiFromDegree(degree);
    if (Tone?.Frequency) {
        try {
            return Tone.Frequency(midi, 'midi').toNote();
        } catch (_) {}
    }
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const n = ((midi % 12) + 12) % 12;
    const oct = Math.floor(midi / 12) - 1;
    return names[n] + oct;
}

function nowSeconds() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
}

function getCaptureElapsedSeconds(c) {
    if (!c) return 0;
    return Math.max(0, nowSeconds() - c.startTimeSec);
}

function pushCaptureSample(c, worldX, worldY) {
    if (!c) return;
    c.samples.push({ x: worldX, y: worldY, time: getCaptureElapsedSeconds(c) });
}

function sampleWorldPositionAtTime(samples, timeSec) {
    if (!Array.isArray(samples) || samples.length === 0) return null;
    const t = Math.max(0, Number(timeSec) || 0);
    const first = samples[0];
    const last = samples[samples.length - 1];
    const tFirst = first.time ?? 0;
    const tLast = last.time ?? tFirst;
    if (t <= tFirst) return { x: first.x, y: first.y };
    if (t >= tLast) return { x: last.x, y: last.y };
    for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        const ta = a.time ?? 0;
        const tb = b.time ?? ta;
        if (tb < ta) continue;
        if (t > tb) continue;
        const span = Math.max(1e-9, tb - ta);
        const alpha = (t - ta) / span;
        return {
            x: a.x + (b.x - a.x) * alpha,
            y: a.y + (b.y - a.y) * alpha
        };
    }
    return { x: last.x, y: last.y };
}

function normalizeScheduleToDuration(schedule, targetDurationSec) {
    if (!schedule || !Array.isArray(schedule.events) || schedule.events.length === 0) return null;
    const sourceDuration = Math.max(1e-6, schedule.loopDuration || 0);
    const targetDuration = Math.max(1e-6, Number(targetDurationSec) || sourceDuration);
    const scale = targetDuration / sourceDuration;
    const events = schedule.events.map((ev) => ({
        time: ev.time * scale,
        duration: Math.max(0.01, ev.duration * scale),
        noteIndex: ev.noteIndex
    }));
    return { events, loopDuration: targetDuration };
}

function queueTrailTriggerEffect(worldPos) {
    if (!worldPos) return;
    pendingTrailTriggerEffects.push({ x: worldPos.x, y: worldPos.y });
    if (pendingTrailTriggerEffects.length > 128) pendingTrailTriggerEffects.shift();
}

function disposeAudio() {
    try {
        if (part) {
            part.stop();
            part.dispose();
        }
    } catch (_) {}
    part = null;
    try {
        if (synth) {
            synth.disconnect();
            synth.dispose();
        }
    } catch (_) {}
    synth = null;
    try {
        if (panner) {
            panner.disconnect();
            panner.dispose();
        }
    } catch (_) {}
    panner = null;
}

function ensureChain() {
    const Tone = getTone();
    if (!Tone?.Part || !Tone?.Synth || !Tone?.Panner) return false;
    if (part && synth && panner) return true;
    disposeAudio();
    panner = new Tone.Panner(0).toDestination();
    synth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.02, decay: 0.15, sustain: 0.2, release: 0.2 }
    }).connect(panner);
    synth.volume.value = volumeDb;

    const startAt = getTransportSeconds(Tone);
    part = new Tone.Part((time, val) => {
        const rawDur = val.duration / Math.max(0.01, part.playbackRate);
        const dur = Math.max(0.04, rawDur);
        const note = val.note;
        if (synth && note) {
            try { synth.triggerAttackRelease(note, dur, time); } catch (_) {}
        }
        if (val.triggerWorldPos) {
            const draw = Tone.Draw;
            if (draw && typeof draw.schedule === 'function') {
                try {
                    draw.schedule(() => queueTrailTriggerEffect(val.triggerWorldPos), time);
                } catch (_) {
                    queueTrailTriggerEffect(val.triggerWorldPos);
                }
            } else {
                queueTrailTriggerEffect(val.triggerWorldPos);
            }
        }
    }, []).start(startAt);
    part.loop = true;
    ensureContextAndTransportStarted(Tone);
    return true;
}

function applyPanAndVolumeFromCentroidWorld(centroidWorld) {
    const Tone = getTone();
    if (!Tone || !panner) return;
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    const s = LJS.worldToScreen(vec2(centroidWorld.x, centroidWorld.y));
    const panVal = convertValToRange(s.x, 0, cw, -1, 1);
    panner.pan.value = panVal * 0.9;
}

/**
 * @param {Array<{x:number,y:number}>} verts
 * @param {{ x: number, y: number }} centroidWorld
 */
function rebuildPartFromVertices(verts, centroidWorld, captureMeta) {
    const Tone = getTone();
    const ctx = Tone && (typeof Tone.getContext === 'function' ? Tone.getContext() : Tone.context);
    const raw = ctx && (ctx.rawContext || ctx._context || ctx);
    const transport = Tone ? getTransport(Tone) : null;
    lastDiagnostics.contextState = raw?.state ?? '(no context)';
    lastDiagnostics.transportState = transport?.state ?? '(no transport)';

    if (!enabled) {
        diag('rebuild', 'skipped: SYM disabled');
        return;
    }
    if (!ensureChain()) {
        diag('rebuild', 'skipped: Tone.Part / Synth / Panner missing (is Tone.js loaded?)');
        return;
    }
    ensureContextAndTransportStarted(Tone);

    const schedule = sym.buildSymScheduleFromVertices(verts, firstNoteIndex, notesInScale, tempoModifier);
    if (!schedule || schedule.events.length === 0) {
        diag('rebuild', 'skipped: empty schedule', { vertexCount: verts.length });
        return;
    }
    const captureDuration = Math.max(0, captureMeta?.durationSec ?? 0);
    const normalizedSchedule = normalizeScheduleToDuration(schedule, captureDuration > 0 ? captureDuration : schedule.loopDuration);
    if (!normalizedSchedule || normalizedSchedule.events.length === 0) {
        diag('rebuild', 'skipped: empty normalized schedule', { vertexCount: verts.length });
        return;
    }

    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    const s = LJS.worldToScreen(vec2(centroidWorld.x, centroidWorld.y));
    const noteIndexModifier = Math.round(convertValToRange(s.y, 0, ch, 5, -7));

    applyPanAndVolumeFromCentroidWorld(centroidWorld);

    const rows = [];
    for (const ev of normalizedSchedule.events) {
        const deg = ev.noteIndex + noteIndexModifier;
        const note = degreeToNoteString(deg);
        const triggerWorldPos = sampleWorldPositionAtTime(captureMeta?.samples || [], ev.time);
        rows.push([ev.time, { note, duration: ev.duration, noteIndex: ev.noteIndex, triggerWorldPos }]);
    }

    try {
        part.stop();
        if (typeof part.clear === 'function') part.clear();
        else if (typeof part.removeAll === 'function') part.removeAll();
        for (const [t, v] of rows) part.add(t, v);
        part.loop = true;
        part.loopEnd = normalizedSchedule.loopDuration;
        part.playbackRate = Math.max(0.05, symTempo / 50);
        const startAt = getTransportSeconds(Tone);
        part.start(startAt);
        ensureContextAndTransportStarted(Tone);
        diag('rebuild', 'ok', {
            vertexCount: verts.length,
            eventCount: rows.length,
            loopDuration: normalizedSchedule.loopDuration,
            contextState: raw?.state,
            transportState: transport?.state,
            transportSeconds: startAt,
            partStartTime: startAt
        });
    } catch (e) {
        console.warn('[shapeMelody] rebuild failed:', e?.message ?? e);
        diag('rebuild', 'exception', { err: String(e?.message ?? e) });
    }
}

function finishStroke() {
    if (!capture || !enabled) {
        capture = null;
        return;
    }
    const samples = capture.samples;
    const durationSec = capture.durationSec ?? 0;
    capture = null;
    lastDiagnostics.sampleCount = samples.length;
    if (samples.length < 3) {
        diag('stroke', 'too few samples (need ≥3 points after release)', { sampleCount: samples.length });
        return;
    }

    const dense = vertexMode === 'dense';
    const verts = sym.simplifyPolylineFromSamples(
        samples,
        dense,
        minSegmentWorld,
        cornerThresholdDeg,
        maxSegmentWorld
    );
    lastDiagnostics.vertexCount = verts.length;
    if (verts.length < 3) {
        diag('stroke', 'too few vertices after simplify — try "dense" vertices, lower min segment, or sharper corners', {
            sampleCount: samples.length,
            vertexCount: verts.length,
            vertexMode: dense ? 'dense' : 'corners'
        });
        return;
    }

    const c = sym.centroid2D(verts);
    rebuildPartFromVertices(verts, c, { samples, durationSec });
}

export function isEnabled() {
    return enabled;
}

export function isCapturing() {
    return !!capture;
}

export function strokeBegin(worldX, worldY) {
    if (!enabled) return;
    capture = { startTimeSec: nowSeconds(), durationSec: 0, samples: [] };
    pushCaptureSample(capture, worldX, worldY);
}

export function strokeMove(worldX, worldY) {
    if (!capture) return;
    pushCaptureSample(capture, worldX, worldY);
}

export function strokeEnd(worldX, worldY) {
    if (!capture) return;
    pushCaptureSample(capture, worldX, worldY);
    capture.durationSec = getCaptureElapsedSeconds(capture);
    finishStroke();
}

export function setEnabled(v) {
    enabled = !!v;
    if (!enabled) {
        try {
            if (part) part.stop();
        } catch (_) {}
        capture = null;
        pendingTrailTriggerEffects.length = 0;
        return;
    }
    const Tone = getTone();
    const boot = () => {
        ensureContextAndTransportStarted(Tone);
        ensureChain();
    };
    if (Tone?.start) Tone.start().then(boot).catch(boot);
    else boot();
}

export function setVertexMode(mode) {
    if (mode !== 'corners' && mode !== 'dense') return;
    vertexMode = mode;
}

export function setNotesInScale(n) {
    const v = Math.floor(Number(n));
    if (Number.isFinite(v) && v >= 3 && v <= 24) notesInScale = v;
}

export function setTempoModifier(x) {
    const v = Number(x);
    if (Number.isFinite(v) && v > 0) tempoModifier = v;
}

export function setMinSegmentWorld(x) {
    const v = Number(x);
    if (Number.isFinite(v) && v > 0) minSegmentWorld = v;
}

export function setCornerThresholdDeg(x) {
    const v = Number(x);
    if (Number.isFinite(v) && v >= 0 && v <= 180) cornerThresholdDeg = v;
}

export function setMaxSegmentWorld(x) {
    const v = Number(x);
    if (Number.isFinite(v) && v > 0) maxSegmentWorld = v;
}

export function setFirstNoteIndex(x) {
    const v = Math.floor(Number(x));
    if (Number.isFinite(v)) firstNoteIndex = v;
}

export function setSymTempo(x) {
    const v = Number(x);
    if (Number.isFinite(v) && v > 0) symTempo = v;
    if (part) part.playbackRate = Math.max(0.05, symTempo / 50);
}

export function setVolumeDb(x) {
    const v = Number(x);
    if (!Number.isFinite(v)) return;
    volumeDb = v;
    if (synth) synth.volume.value = v;
}

export function resetForScene() {
    capture = null;
    pendingTrailTriggerEffects.length = 0;
    try {
        if (part) part.stop();
    } catch (_) {}
}

/** Log stroke/build steps to the console; also set globalThis.__SHAPE_MELODY_DEBUG__ = true. */
export function setDebug(on) {
    debugLog = !!on;
}

/** @returns {typeof lastDiagnostics} */
export function getLastDiagnostics() {
    return { ...lastDiagnostics };
}

export function consumePendingTrailTriggerEffects() {
    if (pendingTrailTriggerEffects.length === 0) return [];
    const out = pendingTrailTriggerEffects.slice();
    pendingTrailTriggerEffects.length = 0;
    return out;
}
