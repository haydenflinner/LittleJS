/**
 * Panning playhead that scans left-to-right on screen. When it touches an object,
 * plays that object's sound: value objects with note names (e.g. "C4") play that pitch
 * via Tone.Sampler (salamander piano, same as Tone.js sampler.html) or Tone.Synth fallback;
 * other objects play granular noise (Tone.GrainPlayer + noise buffer).
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { objectRegistry } from './objectRegistry.js';
import { noteToHz } from './whistlePitch.js';
const { vec2 } = LJS;

/** Max simultaneous granular voices (one per touched object). */
const MAX_VOICES = 12;
/** Max simultaneous synth voices for note value objects. */
const MAX_SYNTH_VOICES = 12;
/** Time after triggerRelease before synth is returned to pool (seconds). */
const SYNTH_RELEASE_TIME = 0.4;
/** Duration of the shared noise buffer in seconds. */
const NOISE_BUFFER_DURATION = 1.5;
/** Grain size range (seconds): derived from object size, clamped to this range. */
const GRAIN_SIZE_MIN = 0.02;
const GRAIN_SIZE_MAX = 0.18;
/** Overlap as fraction of grain size (0–1). */
const GRAIN_OVERLAP_RATIO = 0.4;
/** Playback rate range: derived from object position/hue, clamped. */
const PLAYBACK_RATE_MIN = 0.4;
const PLAYBACK_RATE_MAX = 2.2;
/** Base volume in dB for granular output (scaled by noiseVolumeGain). */
const GRAIN_VOLUME_DB = -10;
/** Base volume in dB for note synth/sampler (scaled by noteVolumeGain). */
const NOTE_SYNTH_VOLUME_DB = 0;

/** Salamander piano sample URLs (Tone.js sampler.html); Sampler repitches for other notes. */
export const PIANO_SAMPLER_URLS = {
    A0: 'A0.mp3', C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3', A1: 'A1.mp3',
    C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3', A2: 'A2.mp3',
    C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3', A3: 'A3.mp3',
    C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3', A4: 'A4.mp3',
    C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3', A5: 'A5.mp3',
    C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3', A6: 'A6.mp3',
    C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3', A7: 'A7.mp3',
    C8: 'C8.mp3',
};
export const PIANO_SAMPLER_BASE_URL = new URL('./vendor/salamander/', import.meta.url).href;

/** Linear gain for value-note synth (0 = mute, 1 = nominal, can be >1). Tweakpane binding. */
let noteVolumeGain = 2;
/** Linear gain for granular noise on non-note values (0 = mute, 1 = nominal). Tweakpane binding. */
let noiseVolumeGain = 0.01;

function gainToDb(gain) {
    return gain <= 0 ? -100 : 20 * Math.log10(gain);
}

let noiseBuffer = null;
let voicePool = [];
let voiceToObject = new Map();
let objectToVoice = new Map();
/** Piano sampler (Tone.Sampler) when available; otherwise null and we use synthPool. */
let pianoSampler = null;
let synthPool = [];
/** For piano: obj -> note name (e.g. "C4"); for synth fallback: obj -> synth instance. */
let objectToSynth = new Map();
/** For piano: note name -> Set of objects holding that note (so we release only when last leaves). */
let noteToObjects = new Map();
let synthToObject = new Map();
/** Keyboard-held notes: refcount per note for piano (so we only release when playhead + keyboard both released). */
let keyboardNoteRefcount = new Map();
/** Synth fallback: note name -> synth instance for keyboard-held notes (one per note). */
let keyboardNoteToSynth = new Map();
let playheadScreenX = 0;
let initialized = false;
/** If false, playhead scanning will not start/stop any audio voices (visuals still work). */
let playheadSoundEnabled = false;
/** Set of objects that were touched by the playhead in the previous frame (for detecting just-triggered). */
let touchedPreviousFrame = new Set();
/** Objects that were newly touched this frame (for particle bursts and pulse). Cleared after use. */
let justTriggeredThisFrame = [];

/**
 * Clamp a normalized value to [0, 1] and map it to screen X.
 * @param {number} normalizedTime
 * @param {number} canvasWidth
 * @returns {number}
 */
function getPlayheadScreenXFromNormalizedTime(normalizedTime, canvasWidth) {
    const norm = Math.min(1, Math.max(0, normalizedTime));
    return norm * canvasWidth;
}

/**
 * True if the object is a value box whose value is a note name (e.g. "C4", "F#3").
 * @param {Object} obj
 * @returns {boolean}
 */
function isNoteObject(obj) {
    return obj && obj.type === 'value' && typeof obj.value === 'string' && noteToHz(obj.value) != null;
}

/** Total hold count for a note (playhead objects + keyboard refcount). Used for display/debug; each hold gets its own voice (chorusing). */
function totalNoteHoldCount(noteName) {
    const playheadCount = noteToObjects.get(noteName)?.size ?? 0;
    const keyboardCount = keyboardNoteRefcount.get(noteName) ?? 0;
    return playheadCount + keyboardCount;
}

/**
 * Get Tone from global (loaded via script tag). Returns null if not available.
 * @returns {typeof import('tone')|null}
 */
function getTone() {
    return typeof globalThis.Tone !== 'undefined' ? globalThis.Tone : null;
}

/**
 * Get raw AudioContext (from Tone or create one for buffer only).
 * @returns {AudioContext|null}
 */
function getAudioContext() {
    const Tone = getTone();
    if (Tone) {
        const ctx = (typeof Tone.getContext === 'function' ? Tone.getContext() : Tone.context) || null;
        return ctx ? (ctx.rawContext || ctx._context || null) : null;
    }
    return null;
}

/**
 * Create a white-noise AudioBuffer. Used as source for granular synthesis.
 * @param {AudioContext} ctx
 * @param {number} durationSeconds
 * @returns {AudioBuffer}
 */
function createNoiseBuffer(ctx, durationSeconds) {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSeconds);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
        channel[i] = (Math.random() * 2 - 1) * 0.8;
    }
    return buffer;
}

/**
 * Initialize Tone context and create shared noise buffer + voice pool.
 * Safe to call multiple times; only inits once.
 * @returns {Promise<boolean>} true if Tone is available and init succeeded
 */
export async function initPlayheadGranular() {
    if (initialized) return true;
    const Tone = getTone();
    if (!Tone || !Tone.GrainPlayer) return false;
    const ctx = getAudioContext();
    if (!ctx) return false;

    if (typeof Tone.start === 'function') await Tone.start();
    noiseBuffer = createNoiseBuffer(ctx, NOISE_BUFFER_DURATION);

    voicePool = [];
    for (let i = 0; i < MAX_VOICES; i++) {
        const player = new Tone.GrainPlayer(noiseBuffer);
        player.volume.value = GRAIN_VOLUME_DB + gainToDb(noiseVolumeGain);
        player.loop = true;
        player.toDestination();
        voicePool.push(player);
    }
    voiceToObject = new Map();
    objectToVoice = new Map();

    pianoSampler = null;
    synthPool = [];
    noteToObjects = new Map();
    if (Tone.Sampler) {
        try {
            pianoSampler = new Tone.Sampler({
                urls: PIANO_SAMPLER_URLS,
                release: 1,
                baseUrl: PIANO_SAMPLER_BASE_URL,
            }).toDestination();
            pianoSampler.volume.value = NOTE_SYNTH_VOLUME_DB + gainToDb(noteVolumeGain);
        } catch (_) {
            pianoSampler = null;
        }
    }
    if (!pianoSampler && Tone.Synth) {
        for (let i = 0; i < MAX_SYNTH_VOICES; i++) {
            const synth = new Tone.Synth({ volume: NOTE_SYNTH_VOLUME_DB + gainToDb(noteVolumeGain) }).toDestination();
            synthPool.push(synth);
        }
    }
    objectToSynth = new Map();
    synthToObject = new Map();
    keyboardNoteRefcount = new Map();
    keyboardNoteToSynth = new Map();

    initialized = true;
    return true;
}

function stopAllPlayheadAudioVoices() {
    // Stop granular voices for any objects currently held by the playhead.
    for (const [obj, voice] of objectToVoice.entries()) {
        try { voice.stop(); } catch (_) {}
        voiceToObject.delete(voice);
        objectToVoice.delete(obj);
        voicePool.push(voice);
    }

    // Release playhead-held note voices (keyboard-held notes are tracked separately).
    if (pianoSampler) {
        const noteNames = new Set();
        for (const noteName of objectToSynth.values()) noteNames.add(noteName);
        for (const noteName of noteNames) {
            try { pianoSampler.triggerRelease(noteName); } catch (_) {}
        }
        noteToObjects.clear();
    } else {
        for (const [obj, voiceOrNote] of objectToSynth.entries()) {
            const synth = voiceOrNote;
            try { synth.triggerRelease?.(); } catch (_) {}
            synthToObject.delete(synth);
            const releaseMs = SYNTH_RELEASE_TIME * 1000;
            globalThis.setTimeout(() => {
                if (synthPool) synthPool.push(synth);
            }, releaseMs);
        }
    }

    objectToSynth.clear();
}

/** Enable/disable playhead-driven audio (value notes + granular noise). */
export function setPlayheadSoundEnabled(enabled) {
    playheadSoundEnabled = !!enabled;
    if (!playheadSoundEnabled) stopAllPlayheadAudioVoices();
}

export function getPlayheadSoundEnabled() {
    return playheadSoundEnabled;
}

/**
 * Derive granular params from an object (size, position, optional .noise override).
 * @param {Object} obj - has .pos, .size, optional .color, optional .noise { grainSize?, playbackRate?, overlap? }
 * @returns {{ grainSize: number, overlap: number, playbackRate: number }}
 */
function getNoiseParamsFromObject(obj) {
    const custom = obj.noise && typeof obj.noise === 'object' ? obj.noise : {};
    const size = obj.size || vec2(1, 1);
    const pos = obj.pos || vec2(0, 0);
    const area = (size.x * size.y) || 1;
    // Grain size: larger objects → larger grains (more area → longer grain)
    const grainSizeNorm = Math.min(1, Math.max(0, area / 4));
    const grainSize = custom.grainSize != null
        ? custom.grainSize
        : GRAIN_SIZE_MIN + grainSizeNorm * (GRAIN_SIZE_MAX - GRAIN_SIZE_MIN);
    const overlap = custom.overlap != null
        ? custom.overlap
        : grainSize * GRAIN_OVERLAP_RATIO;
    // Playback rate: use position + optional hue so different objects sound different
    let rateNorm = ((pos.x + pos.y) * 0.1) % 1;
    if (rateNorm < 0) rateNorm += 1;
    if (obj.color != null && typeof obj.color === 'object' && typeof obj.color.h === 'number') {
        rateNorm = (rateNorm + obj.color.h) / 2;
    }
    const playbackRate = custom.playbackRate != null
        ? custom.playbackRate
        : PLAYBACK_RATE_MIN + rateNorm * (PLAYBACK_RATE_MAX - PLAYBACK_RATE_MIN);
    return { grainSize, overlap, playbackRate };
}

/**
 * Get screen X extent of an object (min and max X of its four corners in screen space).
 * @param {Object} obj - has .pos, .size, .localToWorld
 * @returns {{ minX: number, maxX: number }|null}
 */
function getObjectScreenXExtent(obj) {
    if (!obj.pos || !obj.size || typeof obj.localToWorld !== 'function') return null;
    const sx = obj.size.x / 2;
    const sy = obj.size.y / 2;
    const corners = [
        vec2(-sx, -sy),
        vec2(sx, -sy),
        vec2(sx, sy),
        vec2(-sx, sy)
    ];
    let minX = Infinity;
    let maxX = -Infinity;
    for (const local of corners) {
        const world = obj.localToWorld(local);
        const screen = LJS.worldToScreen(world);
        minX = Math.min(minX, screen.x);
        maxX = Math.max(maxX, screen.x);
    }
    return { minX, maxX };
}

/**
 * Check if the playhead (vertical line at playheadScreenX) is touching the object.
 */
function isPlayheadTouchingObject(obj) {
    const extent = getObjectScreenXExtent(obj);
    if (!extent) return false;
    return playheadScreenX >= extent.minX && playheadScreenX <= extent.maxX;
}

/**
 * Update playhead position and granular voices. Call every frame when in Eval World.
 * @param {number} dt - time delta in seconds
 * @param {Object} gameWorld - has physicsObjects, etc.
 * @param {number|null} normalizedBarTime - optional bar-time normalized to [0, 1]
 */
export function updatePlayheadGranular(dt, gameWorld, gameSpeed = 1, normalizedBarTime = null) {
    if (!initialized || !gameWorld) return;
    const cw = LJS.mainCanvasSize.x;
    if (cw <= 0) return;

    // Keep yellow playhead visually locked to the global bar clock when available.
    if (typeof normalizedBarTime === 'number' && Number.isFinite(normalizedBarTime)) {
        playheadScreenX = getPlayheadScreenXFromNormalizedTime(normalizedBarTime, cw);
    } else {
        playheadScreenX = getPlayheadScreenXFromNormalizedTime(0, cw);
    }

    const Tone = getTone();
    if (!Tone) return;

    const objects = objectRegistry.getAllRenderableObjects(gameWorld);
    const touched = [];
    for (const obj of objects) {
        if (obj.destroyed || !obj.body) continue;
        if (isPlayheadTouchingObject(obj)) touched.push(obj);
    }

    // Detect just-triggered: in touched this frame but not in previous frame
    const nowSec = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
    justTriggeredThisFrame = touched.filter((o) => !touchedPreviousFrame.has(o));
    for (const obj of justTriggeredThisFrame) {
        obj.playheadTriggerTime = nowSec;
        obj.playheadTriggerGameSpeed = gameSpeed;
    }
    touchedPreviousFrame.clear();
    for (const o of touched) touchedPreviousFrame.add(o);

    const touchedNotes = touched.filter(isNoteObject);
    const touchedNoise = touched.filter((o) => !isNoteObject(o));

    if (playheadSoundEnabled) {
        // Stop granular voices for objects no longer touched
        for (const [obj, voice] of objectToVoice.entries()) {
            if (!touched.includes(obj)) {
                try { voice.stop(); } catch (_) {}
                voiceToObject.delete(voice);
                objectToVoice.delete(obj);
                voicePool.push(voice);
            }
        }

        // Release note voices for objects no longer touched (piano: one release per object; synth: release and return to pool)
        for (const [obj, voiceOrNote] of objectToSynth.entries()) {
            if (touchedNotes.includes(obj)) continue;
            if (pianoSampler) {
                const noteName = voiceOrNote;
                const objs = noteToObjects.get(noteName);
                if (objs && objs.has(obj)) {
                    objs.delete(obj);
                    if (objs.size === 0) noteToObjects.delete(noteName);
                    try { pianoSampler.triggerRelease(noteName); } catch (_) {}
                }
            } else {
                try { voiceOrNote.triggerRelease(); } catch (_) {}
                synthToObject.delete(voiceOrNote);
                const releaseMs = SYNTH_RELEASE_TIME * 1000;
                globalThis.setTimeout(() => {
                    if (synthPool) synthPool.push(voiceOrNote);
                }, releaseMs);
            }
            objectToSynth.delete(obj);
        }

        // Start or keep playing granular noise for non-note touched objects
        for (const obj of touchedNoise) {
            let voice = objectToVoice.get(obj);
            if (voice) {
                const params = getNoiseParamsFromObject(obj);
                voice.grainSize = params.grainSize;
                voice.overlap = params.overlap;
                voice.playbackRate = params.playbackRate;
                voice.volume.value = GRAIN_VOLUME_DB + gainToDb(noiseVolumeGain);
                continue;
            }
            if (voicePool.length === 0) break;
            voice = voicePool.pop();
            const params = getNoiseParamsFromObject(obj);
            voice.grainSize = params.grainSize;
            voice.overlap = params.overlap;
            voice.playbackRate = params.playbackRate;
            voice.volume.value = GRAIN_VOLUME_DB + gainToDb(noiseVolumeGain);
            voice.start();
            voiceToObject.set(voice, obj);
            objectToVoice.set(obj, voice);
        }

        // Start or keep playing note for touched note objects (piano sampler or synth fallback).
        // Piano: one voice per object (chorusing when playhead hits many same-note objects); synth: one voice per object from pool.
        const noteDb = NOTE_SYNTH_VOLUME_DB + gainToDb(noteVolumeGain);
        if (pianoSampler) {
            pianoSampler.volume.value = noteDb;
            for (const obj of touchedNotes) {
                const noteName = String(obj.value).trim();
                if (!noteName || noteToHz(obj.value) == null) continue;
                let objs = noteToObjects.get(noteName);
                if (!objs) objs = new Set();
                const wasAlreadyHeld = objs.has(obj);
                objs.add(obj);
                noteToObjects.set(noteName, objs);
                objectToSynth.set(obj, noteName);
                if (!wasAlreadyHeld) try { pianoSampler.triggerAttack(noteName, Tone.now()); } catch (_) {}
            }
        } else if (synthPool.length > 0) {
            for (const obj of touchedNotes) {
                let synth = objectToSynth.get(obj);
                const hz = noteToHz(obj.value);
                if (hz == null) continue;
                if (synth) {
                    synth.volume.value = noteDb;
                    continue;
                }
                if (synthPool.length === 0) break;
                synth = synthPool.pop();
                synth.volume.value = noteDb;
                synth.frequency.value = hz;
                synth.triggerAttack(Tone.now());
                objectToSynth.set(obj, synth);
                synthToObject.set(synth, obj);
            }
        }
    }
}

/**
 * Draw the playhead as a vertical line in screen space (left-to-right scanner).
 */
export function renderPlayheadGranular() {
    if (!initialized) return;
    const ctx = LJS.mainContext;
    const ch = LJS.mainCanvasSize.y;
    if (!ctx || ch <= 0) return;

    const x = Math.floor(playheadScreenX) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 200, 80, 0.9)';
    ctx.lineWidth = 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, ch);
    ctx.stroke();
    ctx.restore();
}

export function isPlayheadGranularInitialized() {
    return initialized;
}

/**
 * Returns the list of objects that were newly touched by the playhead this frame (for visual feedback).
 * Call after updatePlayheadGranular; typically used to spawn particle bursts.
 * @returns {Object[]}
 */
export function getJustTriggeredObjects() {
    return justTriggeredThisFrame;
}

/**
 * Start playing a note (e.g. when user presses a number key). Use triggerNoteRelease with the same note when they release.
 * Shares the piano sampler/synth with playhead-triggered notes; refcounted so release only when keyboard and playhead both released.
 * @param {string} noteName - e.g. "C4", "D5"
 */
export function triggerNoteAttack(noteName) {
    if (!initialized || !noteName) return;
    const n = String(noteName).trim();
    if (noteToHz(n) == null) return;
    const Tone = getTone();
    if (!Tone) return;

    const noteDb = NOTE_SYNTH_VOLUME_DB + gainToDb(noteVolumeGain);
    if (pianoSampler) {
        const prev = keyboardNoteRefcount.get(n) ?? 0;
        keyboardNoteRefcount.set(n, prev + 1);
        if (prev === 0) {
            try {
                pianoSampler.volume.value = noteDb;
                pianoSampler.triggerAttack(n, Tone.now());
            } catch (_) {}
        }
    } else if (synthPool.length > 0 && !keyboardNoteToSynth.has(n)) {
        const synth = synthPool.pop();
        synth.volume.value = noteDb;
        synth.frequency.value = noteToHz(n);
        synth.triggerAttack(Tone.now());
        keyboardNoteToSynth.set(n, synth);
    }
}

/**
 * Stop playing a note started with triggerNoteAttack (e.g. when user releases the number key).
 * @param {string} noteName - same as passed to triggerNoteAttack
 */
export function triggerNoteRelease(noteName) {
    if (!initialized || !noteName) return;
    const n = String(noteName).trim();
    if (noteToHz(n) == null) return;
    const Tone = getTone();
    if (!Tone) return;

    if (pianoSampler) {
        const prev = keyboardNoteRefcount.get(n) ?? 0;
        if (prev <= 0) return;
        keyboardNoteRefcount.set(n, prev - 1);
        if (prev === 1) {
            try { pianoSampler.triggerRelease(n); } catch (_) {}
        }
    } else if (keyboardNoteToSynth.has(n)) {
        const synth = keyboardNoteToSynth.get(n);
        keyboardNoteToSynth.delete(n);
        try { synth.triggerRelease(); } catch (_) {}
        const releaseMs = SYNTH_RELEASE_TIME * 1000;
        globalThis.setTimeout(() => {
            if (synthPool) synthPool.push(synth);
        }, releaseMs);
    }
}

/**
 * Move the playhead back to the first (leftmost) note/object it would collide with.
 * Use to restart playing the onscreen sequence. Call e.g. on KeyS.
 * @param {Object} gameWorld - has physicsObjects, etc. (objectRegistry.getAllRenderableObjects)
 */
export function seekPlayheadToFirstNote(gameWorld) {
    if (!initialized || !gameWorld) return;
    const cw = LJS.mainCanvasSize.x;
    if (cw <= 0) return;

    const objects = objectRegistry.getAllRenderableObjects(gameWorld);
    let leftmostMinX = null;
    for (const obj of objects) {
        if (obj.destroyed || !obj.body) continue;
        const extent = getObjectScreenXExtent(obj);
        if (!extent) continue;
        if (leftmostMinX == null || extent.minX < leftmostMinX) {
            leftmostMinX = extent.minX;
        }
    }
    playheadScreenX = leftmostMinX != null ? leftmostMinX : 0;
    if (playheadScreenX >= cw) playheadScreenX = 0;
    if (playheadScreenX < 0) playheadScreenX = 0;
}

/** Get/set volume gain for value-note synth/sampler (0 = mute, 1 = nominal, can be >1). Setters update all active voices. */
export function getNoteVolumeGain() { return noteVolumeGain; }
export function setNoteVolumeGain(gain) {
    noteVolumeGain = Math.max(0, gain);
    const db = NOTE_SYNTH_VOLUME_DB + gainToDb(noteVolumeGain);
    if (pianoSampler) {
        try { pianoSampler.volume.value = db; } catch (_) {}
    } else {
        for (const v of objectToSynth.values()) {
            try { v.volume.value = db; } catch (_) {}
        }
    }
}

/** Get/set volume gain for granular noise (non-note values). Setters update all active grain voices. */
export function getNoiseVolumeGain() { return noiseVolumeGain; }
export function setNoiseVolumeGain(gain) {
    noiseVolumeGain = Math.max(0, gain);
    const db = GRAIN_VOLUME_DB + gainToDb(noiseVolumeGain);
    for (const voice of objectToVoice.values()) {
        try { voice.volume.value = db; } catch (_) {}
    }
}
