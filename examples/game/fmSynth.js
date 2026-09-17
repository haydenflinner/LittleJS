'use strict';

/**
 * fmSynth.js — FM synthesis engine using WebAudio OscillatorNodes.
 *
 * Each note: carrier osc → gainNode → destination
 *            modulator osc → GainNode (mod depth) → carrier.frequency AudioParam
 *
 * API:
 *   fmSynth.playNote(freq, preset, velocity, ctx, dest, duration?) → noteId
 *   fmSynth.stopNote(noteId, releaseOverride?)
 *   fmSynth.stopAll()
 */

// ── Presets ───────────────────────────────────────────────────────────────────
// Each preset: { ratio, modRatio, modIndex, attack, decay, sustain, release }
// ratio      : carrier freq multiplier (usually 1)
// modRatio   : modulator freq = carrier * modRatio
// modIndex   : FM modulation index (modulator amplitude = carrier_freq * modRatio * modIndex)
// attack/decay/sustain/release: ADSR in seconds / linear level [0-1]
// Additional optional fields:
//   ops: array of {ratio, modRatio, modIndex} — extra operators layered on same carrier
//   chorus: detune second copy ±cents
//   lowpass: cutoff Hz for post-filter
//   shape: OscillatorNode.type for modulator ('sine'|'triangle'|'square'|'sawtooth')

const PRESETS = {
    electric_piano: {
        ratio: 1, modRatio: 1, modIndex: 1.8,
        attack: 0.005, decay: 0.9, sustain: 0.15, release: 0.4,
        ops: [{ ratio: 1, modRatio: 7, modIndex: 0.3 }],
        lowpass: 5000,
    },
    bass: {
        ratio: 1, modRatio: 0.5, modIndex: 3.5,
        attack: 0.008, decay: 0.3, sustain: 0.6, release: 0.15,
        shape: 'triangle',
        lowpass: 2000,
    },
    brass: {
        ratio: 1, modRatio: 1, modIndex: 5,
        attack: 0.07, decay: 0.15, sustain: 0.8, release: 0.12,
        ops: [{ ratio: 1, modRatio: 2, modIndex: 1.5 }],
        shape: 'sawtooth',
        lowpass: 8000,
    },
    bell: {
        ratio: 1, modRatio: 1.414, modIndex: 12,
        attack: 0.001, decay: 2.8, sustain: 0.0, release: 0.3,
        ops: [
            { ratio: 2, modRatio: 1.414, modIndex: 6 },
            { ratio: 3, modRatio: 1.414, modIndex: 3 },
        ],
    },
    flute: {
        ratio: 1, modRatio: 1, modIndex: 0.6,
        attack: 0.12, decay: 0.1, sustain: 0.75, release: 0.2,
        ops: [{ ratio: 1, modRatio: 3, modIndex: 0.15 }],
        chorus: 6,
    },
    organ: {
        ratio: 1, modRatio: 2, modIndex: 0,   // pure drawbar-style additive
        attack: 0.005, decay: 0.0, sustain: 1.0, release: 0.02,
        ops: [
            { ratio: 2,  modRatio: 2, modIndex: 0 },
            { ratio: 3,  modRatio: 3, modIndex: 0 },
            { ratio: 4,  modRatio: 4, modIndex: 0 },
            { ratio: 6,  modRatio: 6, modIndex: 0 },
            { ratio: 8,  modRatio: 8, modIndex: 0 },
        ],
        opGains: [1.0, 0.7, 0.55, 0.45, 0.3, 0.2], // main + each op
        lowpass: 12000,
    },
    strings: {
        ratio: 1, modRatio: 2, modIndex: 1.2,
        attack: 0.35, decay: 0.4, sustain: 0.7, release: 0.5,
        ops: [{ ratio: 1, modRatio: 3, modIndex: 0.4 }],
        chorus: 10,
        lowpass: 7000,
    },
};

// ── Active notes ──────────────────────────────────────────────────────────────
let _nextId = 1;
const _active = new Map(); // noteId → { nodes: AudioNode[], gainEnv, ctx, releaseTime }


// ── Helpers ───────────────────────────────────────────────────────────────────
function _adsr(gainNode, a, d, s, r, velocity, ctx, duration, startAt) {
    const g = gainNode.gain;
    const now = startAt ?? ctx.currentTime;
    const peak = velocity;
    g.cancelScheduledValues(now);
    g.setValueAtTime(0, now);
    g.linearRampToValueAtTime(peak, now + a);
    g.linearRampToValueAtTime(peak * s, now + a + d);
    if (duration != null) {
        const endT = now + Math.max(duration, a + d + 0.01);
        g.setValueAtTime(peak * s, endT);
        g.linearRampToValueAtTime(0, endT + r);
    }
    return { gainNode, sustainLevel: peak * s, release: r };
}

/**
 * Build the full oscillator graph for one note into `outputNode`.
 * Shared by playNote (real-time) and renderToBuffer (offline).
 *
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} outputNode  — final destination (dest or OfflineAudioContext.destination)
 * @param {object} preset
 * @param {number} freq           — fundamental frequency in Hz
 * @param {number} vel            — velocity [0,1], already clamped
 * @param {number} t0             — start time in ctx coordinates
 * @param {number|null} duration  — note duration in seconds, null = held until stopNote
 * @param {function} pushNode     — called with each AudioNode created (for cleanup tracking)
 * @returns {object} adsrInfo — { gainNode, sustainLevel, release } for stopNote
 */
function _renderNote(ctx, outputNode, preset, freq, vel, t0, duration, pushNode) {
    const { attack: a, decay: d, sustain: s, release: r } = preset;
    const opConfigs = [{ ratio: preset.ratio, modRatio: preset.modRatio, modIndex: preset.modIndex }];
    if (preset.ops) for (const op of preset.ops) opConfigs.push(op);
    const opGains = preset.opGains ?? opConfigs.map((_, i) => i === 0 ? 1.0 : 0.55);

    // Normalization: worst-case peak = opGainSum * (mainEnvPeak + chorusGain)
    // Chorus is at constant 0.45 independent of ADSR, so worst case uses vel=1.
    const opGainSum = opGains.reduce((sum, g) => sum + g, 0);
    const worstCasePeak = opGainSum * (preset.chorus ? 1 + 0.45 : 1);
    const normFactor = worstCasePeak > 0.35 ? 0.35 / worstCasePeak : 1;

    // Signal chain: operators+chorus → masterGain → [lowpass] → outputNode
    let filtNode = outputNode;
    if (preset.lowpass) {
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = preset.lowpass;
        filt.Q.value = 0.8;
        filt.connect(outputNode);
        pushNode(filt);
        filtNode = filt;
    }

    const masterGain = ctx.createGain();
    masterGain.gain.value = normFactor;
    masterGain.connect(filtNode);
    pushNode(masterGain);

    // Main ADSR envelope — all operators (main + chorus) sum here before masterGain
    const mainEnvGain = ctx.createGain();
    mainEnvGain.connect(masterGain);
    pushNode(mainEnvGain);
    const adsrInfo = _adsr(mainEnvGain, a, d, s, r, vel, ctx, duration, t0);

    const stopAt = duration != null ? t0 + Math.max(duration, a + d + 0.01) + r + 0.05 : null;

    // ── Main operators ─────────────────────────────────────────────────────────
    for (let oi = 0; oi < opConfigs.length; oi++) {
        const op = opConfigs[oi];
        const cFreq = freq * op.ratio;
        const carrier = ctx.createOscillator();
        carrier.type = 'sine';
        carrier.frequency.value = cFreq;
        const opGain = ctx.createGain();
        opGain.gain.value = opGains[oi] ?? 0.55;
        carrier.connect(opGain);
        opGain.connect(mainEnvGain);
        pushNode(carrier);
        pushNode(opGain);
        if (op.modIndex > 0) {
            const modFreq = cFreq * op.modRatio;
            const mod = ctx.createOscillator();
            mod.type = preset.shape ?? 'sine';
            mod.frequency.value = modFreq;
            const modGain = ctx.createGain();
            modGain.gain.value = modFreq * op.modIndex;
            mod.connect(modGain);
            modGain.connect(carrier.frequency);
            mod.start(t0);
            if (stopAt != null) mod.stop(stopAt);
            pushNode(mod);
            pushNode(modGain);
        }
        carrier.start(t0);
        if (stopAt != null) carrier.stop(stopAt);
    }

    // ── Chorus layer ───────────────────────────────────────────────────────────
    if (preset.chorus) {
        const detune = preset.chorus;
        const chorusGain = ctx.createGain();
        chorusGain.gain.value = 0.45;
        chorusGain.connect(masterGain);
        pushNode(chorusGain);
        for (let oi = 0; oi < opConfigs.length; oi++) {
            const op = opConfigs[oi];
            const cFreq = freq * op.ratio;
            const carrier2 = ctx.createOscillator();
            carrier2.type = 'sine';
            carrier2.frequency.value = cFreq;
            carrier2.detune.value = detune;
            const opGain2 = ctx.createGain();
            opGain2.gain.value = opGains[oi] ?? 0.55;
            carrier2.connect(opGain2);
            opGain2.connect(chorusGain);
            pushNode(carrier2);
            pushNode(opGain2);
            if (op.modIndex > 0) {
                const modFreq = cFreq * op.modRatio;
                const mod2 = ctx.createOscillator();
                mod2.type = preset.shape ?? 'sine';
                mod2.frequency.value = modFreq;
                mod2.detune.value = detune;
                const modGain2 = ctx.createGain();
                modGain2.gain.value = modFreq * op.modIndex;
                mod2.connect(modGain2);
                modGain2.connect(carrier2.frequency);
                mod2.start(t0);
                if (stopAt != null) mod2.stop(stopAt);
                pushNode(mod2);
                pushNode(modGain2);
            }
            carrier2.start(t0);
            if (stopAt != null) carrier2.stop(stopAt);
        }
    }

    return adsrInfo;
}

// How far ahead of ctx.currentTime to schedule note start. Gives the main thread
// time to finish creating AudioNodes before the audio thread renders them, preventing
// the ADSR gain from already being non-zero when oscillators actually start.
let _scheduleLookahead = 0.001; // seconds — see setScheduleLookahead
let _loopCrossfade = 0.002;     // seconds — see setLoopCrossfade

// ── playNote ──────────────────────────────────────────────────────────────────
// startAt: absolute ctx time to begin the note (defaults to ctx.currentTime + lookahead)
function playNote(freq, presetName, velocity = 0.8, ctx, dest, duration = null, startAt = null) {
    const preset = PRESETS[presetName] ?? PRESETS.electric_piano;
    const nodes = [];
    const noteId = _nextId++;
    const t0 = startAt ?? (ctx.currentTime + _scheduleLookahead);
    const vel = Math.max(0.01, Math.min(1, velocity));

    const adsrInfo = _renderNote(ctx, dest, preset, freq, vel, t0, duration, n => nodes.push(n));

    const { attack: a, decay: d, release: r } = preset;
    const releaseEndTime = duration != null ? t0 + Math.max(duration, a + d + 0.01) + r + 0.05 : null;
    _active.set(noteId, { nodes, gainEnv: adsrInfo, ctx, releaseEndTime });

    if (duration != null) {
        const stopDelay = (t0 - ctx.currentTime + Math.max(duration, a + d + 0.01) + r + 0.1) * 1000;
        setTimeout(() => _killNote(noteId), Math.max(50, stopDelay));
    }

    return noteId;
}

// ── renderToBuffer ────────────────────────────────────────────────────────────
/**
 * Offline-render a list of fm-note spawn events into an AudioBuffer.
 * @param {Array} spawnEvents  — array of { kind, t, payload: { freq, preset, velocity, duration } }
 * @param {number} loopDuration  — seconds
 * @param {number} sampleRate
 * @returns {Promise<AudioBuffer|null>}
 */
async function renderToBuffer(spawnEvents, loopDuration, sampleRate) {
    const fmEvents = (spawnEvents || []).filter(e => e.kind === 'fm-note');
    if (!fmEvents.length) return null;
    const dur = Math.max(0.1, loopDuration);
    const sr = sampleRate || 44100;
    const offCtx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
    for (const e of fmEvents) {
        const p = e.payload || {};
        const startAt = Math.max(0, e.t ?? 0);
        const preset = PRESETS[p.preset] ?? PRESETS.electric_piano;
        const vel = Math.max(0.01, Math.min(1, p.velocity ?? 0.75));
        const duration = p.duration ?? 0.5;
        // fire-and-forget: nodes don't need tracking in offline context
        _renderNote(offCtx, offCtx.destination, preset, p.freq ?? 440, vel, startAt, duration, () => {});
    }
    try {
        const buf = await offCtx.startRendering();
        // Crossfade loop: blend the last xf samples into the first xf samples, then
        // return a buffer xf samples shorter.  AudioBufferSourceNode loops at the new
        // end, landing on buf[N-xf] which is adjacent to buf[N-xf-1] in the original
        // rendering — the wrap is sample-continuous with no silence gap.
        const xf = Math.min(Math.round(_loopCrossfade * sr), Math.floor(buf.length / 4));
        if (xf < 2) return buf;
        const loopLen = buf.length - xf;
        const out = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: loopLen, sampleRate: buf.sampleRate });
        for (let ch = 0; ch < buf.numberOfChannels; ch++) {
            const src = buf.getChannelData(ch);
            const dst = out.getChannelData(ch);
            for (let i = 0; i < xf; i++) {
                const t = i / xf; // 0→1: head fades in, tail fades out
                dst[i] = src[i] * t + src[loopLen + i] * (1 - t);
            }
            dst.set(src.subarray(xf, loopLen), xf);
        }
        return out;
    } catch (e) {
        console.warn('[fmSynth] renderToBuffer failed:', e);
        return null;
    }
}

// ── stopNote ──────────────────────────────────────────────────────────────────
function stopNote(noteId, releaseOverride) {
    const note = _active.get(noteId);
    if (!note) return;
    const { gainEnv, ctx } = note;
    const rel = releaseOverride ?? gainEnv.release;
    const now = ctx.currentTime;
    const g = gainEnv.gainNode.gain;
    // cancelAndHoldAtTime keeps the interpolated value at `now` rather than snapping
    // to the last set value, preventing a click when stopping mid-ramp (attack/decay).
    if (g.cancelAndHoldAtTime) {
        g.cancelAndHoldAtTime(now);
    } else {
        g.cancelScheduledValues(now);
        g.setValueAtTime(g.value, now);
    }
    g.linearRampToValueAtTime(0, now + rel);
    setTimeout(() => _killNote(noteId), (rel + 0.1) * 1000);
}

function _killNote(noteId) {
    const note = _active.get(noteId);
    if (!note) return;
    for (const n of note.nodes) {
        try { if (n.stop) n.stop(); } catch (_) {}
        try { n.disconnect(); } catch (_) {}
    }
    _active.delete(noteId);
}

// ── stopAll ───────────────────────────────────────────────────────────────────
function stopAll() {
    for (const id of [..._active.keys()]) _killNote(id);
}

// ── getPresetNames ────────────────────────────────────────────────────────────
function getPresetNames() {
    return Object.keys(PRESETS);
}

export const fmSynth = {
    playNote,
    stopNote,
    stopAll,
    getPresetNames,
    renderToBuffer,
    PRESETS,
    getScheduleLookahead: () => _scheduleLookahead,
    setScheduleLookahead: (v) => { _scheduleLookahead = Math.max(0, v); },
    getLoopCrossfade: () => _loopCrossfade,
    setLoopCrossfade: (v) => { _loopCrossfade = Math.max(0, v); },
};
