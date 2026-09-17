'use strict';

/**
 * pedalFX.js — Per-pedal WebAudio effects chain: Filter → Delay → Reverb.
 *
 * Effects are always wired in the signal path; bypass is achieved by setting
 * wet gains to zero or the filter to allpass, avoiding click-prone reconnections.
 *
 * Usage:
 *   const inputNode = pedalFX.setupFXChain(pedalId, ctx, ctx.destination);
 *   sourceNode.connect(inputNode);
 *   pedalFX.setFilter(pedalId, { enabled: true, type: 'lowpass', frequency: 800 });
 */

// Shared reverb impulse response (generated once, reused across all pedals)
let _reverbIR = null;

function _makeReverbIR(ctx) {
    if (_reverbIR) return _reverbIR;
    const sr = ctx.sampleRate;
    const dur = 2.8;
    const len = Math.floor(sr * dur);
    _reverbIR = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
        const d = _reverbIR.getChannelData(c);
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            // Exponentially decaying noise
            d[i] = (Math.random() * 2 - 1) * Math.exp(-3.5 * t);
            // A few early reflections for realism
            if (i > 0.018 * sr && i < 0.045 * sr) d[i] += (Math.random() * 2 - 1) * 0.28;
        }
    }
    return _reverbIR;
}

// Map<pedalId, chain>
const _chains = new Map();

/**
 * Create an effects chain for a pedal and return the input GainNode.
 * Connect your source to the returned node; output flows to `destination`.
 */
export function setupFXChain(pedalId, ctx, destination) {
    teardownFXChain(pedalId);

    const input  = ctx.createGain();
    const output = ctx.createGain();
    output.connect(destination);

    // ── Filter (BiquadFilterNode) ─────────────────────────────────────────────
    const filterNode = ctx.createBiquadFilter();
    filterNode.type = 'allpass';  // allpass = transparent until enabled
    filterNode.frequency.value = 1000;
    filterNode.Q.value = 2.0;

    // ── Delay ────────────────────────────────────────────────────────────────
    const delayNode    = ctx.createDelay(4.0);
    const feedbackNode = ctx.createGain();
    const delayWet     = ctx.createGain();
    delayNode.delayTime.value = 0.375;
    feedbackNode.gain.value   = 0.35;
    delayWet.gain.value       = 0;
    // Feedback loop (legal via DelayNode)
    delayNode.connect(feedbackNode);
    feedbackNode.connect(delayNode);
    delayNode.connect(delayWet);

    // ── Reverb (ConvolverNode) ────────────────────────────────────────────────
    const convolver = ctx.createConvolver();
    convolver.buffer = _makeReverbIR(ctx);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0;

    // ── Routing ──────────────────────────────────────────────────────────────
    // input → filter → output            (dry path)
    //                → delayNode         (delay send)
    //       delayWet → output            (delay wet return)
    //                → convolver         (reverb send)
    //       reverbWet → output           (reverb wet return)
    input.connect(filterNode);
    filterNode.connect(output);
    filterNode.connect(delayNode);
    delayWet.connect(output);
    filterNode.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(output);

    _chains.set(pedalId, {
        input, output,
        filter: { node: filterNode, enabled: false, type: 'lowpass', frequency: 800, q: 2.0 },
        delay:  { node: delayNode, feedback: feedbackNode, wetGain: delayWet,
                  enabled: false, time: 0.375, feedbackAmt: 0.35, wet: 0 },
        reverb: { conv: convolver, wetGain: reverbWet, enabled: false, wet: 0 },
    });

    return input;
}

export function teardownFXChain(pedalId) {
    const c = _chains.get(pedalId);
    if (!c) return;
    try { c.input.disconnect(); }  catch (_) {}
    try { c.output.disconnect(); } catch (_) {}
    _chains.delete(pedalId);
}

export function getInputNode(pedalId) {
    return _chains.get(pedalId)?.input ?? null;
}

// ── Filter ────────────────────────────────────────────────────────────────────

export function setFilter(pedalId, params = {}) {
    const c = _chains.get(pedalId);
    if (!c) return;
    const f = c.filter;
    if (params.enabled   !== undefined) f.enabled   = params.enabled;
    if (params.type      !== undefined) f.type      = params.type;
    if (params.frequency !== undefined) f.frequency = params.frequency;
    if (params.q         !== undefined) f.q         = params.q;
    if (!f.enabled) {
        f.node.type = 'allpass';
    } else {
        f.node.type = f.type;
        f.node.frequency.setTargetAtTime(f.frequency, 0, 0.015);
        f.node.Q.setTargetAtTime(f.q, 0, 0.015);
    }
}

// ── Delay ─────────────────────────────────────────────────────────────────────

export function setDelay(pedalId, params = {}) {
    const c = _chains.get(pedalId);
    if (!c) return;
    const d = c.delay;
    if (params.enabled     !== undefined) d.enabled     = params.enabled;
    if (params.time        !== undefined) { d.time        = params.time;        d.node.delayTime.setTargetAtTime(params.time, 0, 0.01); }
    if (params.feedbackAmt !== undefined) { d.feedbackAmt = params.feedbackAmt; d.feedback.gain.setTargetAtTime(Math.min(0.92, params.feedbackAmt), 0, 0.01); }
    if (params.wet         !== undefined) d.wet         = params.wet;
    d.wetGain.gain.setTargetAtTime(d.enabled ? d.wet : 0, 0, 0.02);
}

// ── Reverb ────────────────────────────────────────────────────────────────────

export function setReverb(pedalId, params = {}) {
    const c = _chains.get(pedalId);
    if (!c) return;
    const r = c.reverb;
    if (params.enabled !== undefined) r.enabled = params.enabled;
    if (params.wet     !== undefined) r.wet     = params.wet;
    r.wetGain.gain.setTargetAtTime(r.enabled ? r.wet : 0, 0, 0.02);
}

// ── Read current params ───────────────────────────────────────────────────────

export function getParams(pedalId) {
    const c = _chains.get(pedalId);
    if (!c) return null;
    const { filter: f, delay: d, reverb: r } = c;
    return {
        filter: { enabled: f.enabled, type: f.type, frequency: f.frequency, q: f.q },
        delay:  { enabled: d.enabled, time: d.time, feedbackAmt: d.feedbackAmt, wet: d.wet },
        reverb: { enabled: r.enabled, wet: r.wet },
    };
}

export function clearAll() {
    for (const id of [..._chains.keys()]) teardownFXChain(id);
    _reverbIR = null;
}

export const pedalFX = {
    setupFXChain, teardownFXChain, getInputNode,
    setFilter, setDelay, setReverb, getParams, clearAll,
};
