/**
 * R-VAE realtime drums:
 * - Latent z1/z2 from cursor on screen (same normalization as R-VAE canvas). Not Shape-Your-Music.
 * - Decode with an R-VAE decoder to produce 2-bar step patterns (kk/sn/hh) + per-hit velocities.
 * - Schedule step triggers in realtime using Eval World's bar clock (musicTiming).
 * - Use Tone.Sampler to repitch using frequency inputs (no extra sample files).
 */
'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { noteToHz } from './whistlePitch.js';
import { PIANO_SAMPLER_URLS, PIANO_SAMPLER_BASE_URL } from './playheadGranular.js';

const { vec2 } = LJS;

const NUM_DRUM_CLASSES = 9;
const LOOP_DURATION = 96; // 2 bars x 16th note * 2 (matches R-VAE-JS clock contract)
const STEPS_PER_BAR = 48; // 2 bars = 96 steps => 48 per bar

const LATENT_SCALE = 3; // matches R-VAE canvas.js normalize(..., 3)

const MODEL_URLS = {
    trap: new URL('./vendor/rvae/trap/model.json', import.meta.url).href,
    footwork: new URL('./vendor/rvae/footwork/model.json', import.meta.url).href,
};

const DRUM_CLASS_KEYS = ['kk', 'sn', 'hh'];
// Base pitch per drum class (these sampler keys exist in our salamander set; Sampler will repitch around them).
const BASE_DRUM_NOTE_STRINGS = ['C1', 'D#1', 'F#1'];

let enabled = false;
let modelKey = 'trap';
let thresholdValue = 0.25;
let noiseRange = 0;
let decodeIntervalMs = 250;
let cursorPitchSpreadSemis = 2;
let globalVolumeGain = 0.9;
let triggerDurationFracOfStep = 0.35;
let maxSemisFromCursor = 24;

let decoderModel = null;
let decoderLoadPromise = null;
let lastLoadedModelKey = null;

let sampler = null;

// Per-cursor decoded step velocity arrays.
/** @type {Map<number, { cursorId: number, kkVelByStep: Int16Array, snVelByStep: Int16Array, hhVelByStep: Int16Array, hasPattern: boolean, lastDecodeAtMs: number, nextDecodeAtMs: number, requestToken: number }>} */
const cursorStates = new Map();

let lastStepIndex = -1;
let lastBarDuration = null;

let decodeInFlight = false;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const gainToDb = (gain) => gain <= 0 ? -100 : 20 * Math.log10(gain);

function getTone() {
    return typeof globalThis.Tone !== 'undefined' ? globalThis.Tone : null;
}

function getTf() {
    return typeof globalThis.tf !== 'undefined' ? globalThis.tf : null;
}

function ensureSampler() {
    const Tone = getTone();
    if (!enabled || !Tone) return false;
    if (sampler) return true;
    if (!Tone.Sampler) return false;
    sampler = new Tone.Sampler({
        urls: PIANO_SAMPLER_URLS,
        release: 0.12,
        baseUrl: PIANO_SAMPLER_BASE_URL
    }).toDestination();
    sampler.volume.value = gainToDb(globalVolumeGain);
    return true;
}

function setSamplerVolumeFromGain() {
    if (!sampler) return;
    sampler.volume.value = gainToDb(globalVolumeGain);
}

async function ensureDecoderModelLoaded() {
    const tf = getTf();
    const url = MODEL_URLS[modelKey];
    if (!tf || !url) throw new Error('tfjs or model URL not available');
    if (decoderModel && lastLoadedModelKey === modelKey) return decoderModel;
    if (decoderLoadPromise) return decoderLoadPromise;
    decoderLoadPromise = tf.loadLayersModel(url).then((m) => {
        decoderModel = m;
        lastLoadedModelKey = modelKey;
        return decoderModel;
    }).finally(() => {
        decoderLoadPromise = null;
    });
    return decoderLoadPromise;
}

function ensureCursorState(cursorId) {
    let st = cursorStates.get(cursorId);
    if (st) return st;
    st = {
        cursorId,
        kkVelByStep: new Int16Array(LOOP_DURATION),
        snVelByStep: new Int16Array(LOOP_DURATION),
        hhVelByStep: new Int16Array(LOOP_DURATION),
        hasPattern: false,
        lastDecodeAtMs: 0,
        nextDecodeAtMs: 0,
        requestToken: 0
    };
    cursorStates.set(cursorId, st);
    return st;
}

function worldToLatent(worldX, worldY) {
    const cw = LJS.mainCanvasSize.x;
    const ch = LJS.mainCanvasSize.y;
    const screen = LJS.worldToScreen(vec2(worldX, worldY));

    // Same normalization math as R-VAE canvas.js:
    // normalize(x, max, scaleToMax) = (x/max - 0.5) * 2 * scaleToMax
    const xClamped = clamp(screen.x, 0, cw);
    const yClamped = clamp(screen.y, 0, ch);

    const z1 = (xClamped / cw - 0.5) * 2 * LATENT_SCALE;
    const z2Raw = (yClamped / ch - 0.5) * 2 * LATENT_SCALE;
    // R-VAE inverts z2 before generation (see src/index.js)
    const z2 = -z2Raw;
    return { z1, z2 };
}

/**
 * Decode latent -> step velocity arrays for kk/sn/hh (first 3 drum classes).
 * Returns Int16Array arrays where 0 means "no hit" and positive values are velocities.
 */
function decodeLatentToVelByStep(z1, z2) {
    const tf = getTf();
    if (!tf || !decoderModel) throw new Error('tfjs/model not ready');

    // Decode outputs are [onsets, velocities, timeshift] with shapes:
    // - onsets:    [NUM_DRUM_CLASSES * LOOP_DURATION]
    // - velocities:[NUM_DRUM_CLASSES * LOOP_DURATION]
    // - timeshift: [NUM_DRUM_CLASSES * LOOP_DURATION] (unused here)
    let onArr = null;
    let velArr = null;

    tf.tidy(() => {
        let zs = tf.tensor2d([[z1, z2]]);
        if (noiseRange > 0) {
            const noise = tf.randomNormal([1, 2]).mul(tf.scalar(noiseRange));
            zs = zs.add(noise);
        }

        const outputs = decoderModel.predict(zs);
        const outArray = Array.isArray(outputs) ? outputs : [outputs];
        const outputsOn = outArray[0];
        const outputsVel = outArray[1];

        const onTensor = outputsOn.reshape([NUM_DRUM_CLASSES, LOOP_DURATION]);
        const velTensor = outputsVel.reshape([NUM_DRUM_CLASSES, LOOP_DURATION]);
        onArr = onTensor.arraySync();
        velArr = velTensor.arraySync();
    });

    const kkVelByStep = new Int16Array(LOOP_DURATION);
    const snVelByStep = new Int16Array(LOOP_DURATION);
    const hhVelByStep = new Int16Array(LOOP_DURATION);

    let any = false;
    for (let j = 0; j < LOOP_DURATION; j++) {
        // 0: Kick (kk), 1: Snare (sn), 2: Hi-hat closed (hh)
        if (onArr[0][j] > thresholdValue) {
            const v = Math.floor(velArr[0][j] * 127 + 1); // matches R-VAE-JS
            kkVelByStep[j] = v;
            any = true;
        }
        if (onArr[1][j] > thresholdValue) {
            const v = Math.floor(velArr[1][j] * 127 + 1);
            snVelByStep[j] = v;
            any = true;
        }
        if (onArr[2][j] > thresholdValue) {
            const v = Math.floor(velArr[2][j] * 127 + 1);
            hhVelByStep[j] = v;
            any = true;
        }
    }

    return { kkVelByStep, snVelByStep, hhVelByStep, hasPattern: any };
}

function getBaseHzByClass() {
    // Cache-free: noteToHz is cheap and called only a few times per step.
    return [
        noteToHz(BASE_DRUM_NOTE_STRINGS[0]),
        noteToHz(BASE_DRUM_NOTE_STRINGS[1]),
        noteToHz(BASE_DRUM_NOTE_STRINGS[2])
    ];
}

function computeStepIndex(barNumber, currentBarTime, barDuration) {
    if (!Number.isFinite(barDuration) || barDuration <= 0) return 0;
    const frac = clamp(currentBarTime / barDuration, 0, 0.999999);
    const stepInBar = Math.floor(frac * STEPS_PER_BAR); // 0..47
    const cycleBar = ((barNumber ?? 0) % 2 + 2) % 2;
    return cycleBar * STEPS_PER_BAR + stepInBar; // 0..95
}

async function decodeCursorAsync(cursorId, worldX, worldY) {
    try {
        if (!enabled) return;
        const st = ensureCursorState(cursorId);
        const token = ++st.requestToken;
        const { z1, z2 } = worldToLatent(worldX, worldY);

        await ensureDecoderModelLoaded();
        if (!enabled) return;
        if (token !== st.requestToken) return;

        // Yield once so we don't stall the frame too hard (tfjs is still synchronous during predict/arraySync).
        const tf = getTf();
        if (tf?.nextFrame) await tf.nextFrame();

        const decoded = decodeLatentToVelByStep(z1, z2);
        if (!enabled) return;
        if (token !== st.requestToken) return;

        st.kkVelByStep.set(decoded.kkVelByStep);
        st.snVelByStep.set(decoded.snVelByStep);
        st.hhVelByStep.set(decoded.hhVelByStep);
        st.hasPattern = decoded.hasPattern;
        st.lastDecodeAtMs = performance.now();
    } catch (e) {
        console.warn('[R-VAE Drums] decode failed:', e?.message ?? e);
    }
}

/**
 * @param {Array<{ cursorId: number, worldX: number, worldY: number }>} activeCursors - only include held cursors
 * @param {{ barNumber: number, currentBarTime: number, barDuration: number }} timing
 */
export function updateCursorsAndSchedule(activeCursors, timing) {
    if (!enabled) {
        lastStepIndex = -1;
        lastBarDuration = null;
        decodeInFlight = false;
        return;
    }

    if (!ensureSampler()) return;
    const Tone = getTone();
    if (!Tone) return;

    const { barNumber, currentBarTime, barDuration } = timing || {};
    const stepIndex = computeStepIndex(barNumber, currentBarTime, barDuration);
    if (lastBarDuration == null || Math.abs((barDuration ?? 0) - lastBarDuration) > 1e-6) {
        lastStepIndex = -1;
        lastBarDuration = barDuration;
    }

    const nowMs = performance.now();

    // Decode (rate-limited, sequential) while cursors are held.
    // We only start one decode at a time to keep frame stalls reasonable.
    if (!decodeInFlight && Array.isArray(activeCursors) && activeCursors.length > 0) {
        for (const c of activeCursors) {
            const st = ensureCursorState(c.cursorId);
            if (nowMs >= st.nextDecodeAtMs) {
                st.nextDecodeAtMs = nowMs + decodeIntervalMs;
                decodeInFlight = true;
                decodeCursorAsync(c.cursorId, c.worldX, c.worldY).finally(() => {
                    decodeInFlight = false;
                });
                break;
            }
        }
    }

    // Schedule triggers only on step transitions.
    if (stepIndex === lastStepIndex) return;
    lastStepIndex = stepIndex;

    const baseHzByClass = getBaseHzByClass();
    const stepSeconds = (Number.isFinite(barDuration) && barDuration > 0) ? (barDuration / STEPS_PER_BAR) : 0.083333;
    const durationSeconds = Math.max(0.01, stepSeconds * triggerDurationFracOfStep);

    for (const c of activeCursors) {
        const st = cursorStates.get(c.cursorId);
        if (!st || !st.hasPattern) continue;

        const semisOffsetRaw = c.cursorId * cursorPitchSpreadSemis;
        const semisOffset = clamp(semisOffsetRaw, -maxSemisFromCursor, maxSemisFromCursor);
        const pitchMul = Math.pow(2, semisOffset / 12);

        const kkVel = st.kkVelByStep[stepIndex];
        if (kkVel > 0 && baseHzByClass[0] != null) {
            const velNorm = Math.min(1, kkVel / 127);
            const freqHz = baseHzByClass[0] * pitchMul;
            try { sampler.triggerAttackRelease(freqHz, durationSeconds, Tone.now(), velNorm); } catch (_) {}
        }

        const snVel = st.snVelByStep[stepIndex];
        if (snVel > 0 && baseHzByClass[1] != null) {
            const velNorm = Math.min(1, snVel / 127);
            const freqHz = baseHzByClass[1] * pitchMul;
            try { sampler.triggerAttackRelease(freqHz, durationSeconds, Tone.now(), velNorm); } catch (_) {}
        }

        const hhVel = st.hhVelByStep[stepIndex];
        if (hhVel > 0 && baseHzByClass[2] != null) {
            const velNorm = Math.min(1, hhVel / 127);
            const freqHz = baseHzByClass[2] * pitchMul;
            try { sampler.triggerAttackRelease(freqHz, durationSeconds, Tone.now(), velNorm); } catch (_) {}
        }
    }
}

export function resetForScene() {
    cursorStates.clear();
    lastStepIndex = -1;
    lastBarDuration = null;
    decodeInFlight = false;
}

export function setEnabled(nextEnabled) {
    enabled = !!nextEnabled;
    if (!enabled) {
        resetForScene();
    } else {
        const Tone = getTone();
        if (Tone && typeof Tone.start === 'function') {
            // Resumes AudioContext on user gesture (tweakpane toggle).
            Tone.start().catch(() => {});
        }
        // Attempt to initialize early so toggling ON yields immediate sound.
        ensureSampler();
    }
}

export function setModel(nextModelKey) {
    if (nextModelKey !== 'trap' && nextModelKey !== 'footwork') return;
    if (modelKey === nextModelKey) return;
    modelKey = nextModelKey;
    decoderModel = null;
    lastLoadedModelKey = null;
    decoderLoadPromise = null;
    // Patterns depend on the model, so clear cursor state.
    resetForScene();
}

export function setThreshold(nextThreshold) {
    const v = Number(nextThreshold);
    if (!Number.isFinite(v)) return;
    thresholdValue = clamp(v, 0, 1);
}

export function setNoise(nextNoise) {
    const v = Number(nextNoise);
    if (!Number.isFinite(v)) return;
    noiseRange = Math.max(0, v);
}

export function setDecodeIntervalMs(nextMs) {
    const v = Number(nextMs);
    if (!Number.isFinite(v) || v <= 0) return;
    decodeIntervalMs = v;
}

export function setCursorPitchSpreadSemis(nextSemis) {
    const v = Number(nextSemis);
    if (!Number.isFinite(v)) return;
    cursorPitchSpreadSemis = v;
}

export function setGlobalVolumeGain(nextGain) {
    const v = Number(nextGain);
    if (!Number.isFinite(v)) return;
    globalVolumeGain = Math.max(0, v);
    setSamplerVolumeFromGain();
}

export function setTriggerDurationFracOfStep(nextFrac) {
    const v = Number(nextFrac);
    if (!Number.isFinite(v)) return;
    triggerDurationFracOfStep = clamp(v, 0.05, 1);
}

export function getEnabled() {
    return enabled;
}

export function getModelKey() {
    return modelKey;
}

