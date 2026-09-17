/**
 * Per-pedal audio recording and looped playback.
 *
 * Each pedal can record from the microphone while it is in 'recording' state,
 * then play back on a loop once committed.  Audio is serialised as a data-URL
 * so it can be saved and restored with the rest of the level.
 *
 * Effects chain (pedalFX) is inserted between the source and destination:
 *   BufferSource → gainNode → fxInput → [Filter → Delay → Reverb] → ctx.destination
 */

'use strict';

import { pedalFX } from './pedalFX.js';

let _audioCtx = null;

function _ctx() {
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return _audioCtx;
}

// Cached mic stream — requested once and kept alive so startRecording is synchronous after warm-up.
let _cachedStream = null;

/**
 * Request mic access once and cache the stream.  Call this proactively (e.g. on scene load)
 * so that subsequent startRecording calls don't have a getUserMedia latency gap.
 * @returns {Promise<boolean>}
 */
async function warmUpMic() {
    if (_cachedStream && _cachedStream.getTracks().some(t => t.readyState === 'live')) return true;
    try {
        _cachedStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        return true;
    } catch (e) {
        console.warn('[pedalAudio] mic warm-up failed:', e.message);
        return false;
    }
}

// pedalId → { recorder, chunks, audioBuffer, gainNode, sourceNode, dataUrl, loopDuration,
//             reversed, fxEnabled }
const _perPedal = new Map();

/**
 * Begin recording audio for a pedal.  Uses the pre-warmed stream if available so recording
 * starts with minimal latency.  Resolves false if mic access is denied.
 * @param {number} pedalId
 * @returns {Promise<boolean>}
 */
async function startRecording(pedalId) {
    stopPlayback(pedalId);
    // Reuse cached stream if still live, otherwise request a new one
    let stream = (_cachedStream && _cachedStream.getTracks().some(t => t.readyState === 'live'))
        ? _cachedStream : null;
    if (!stream) {
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            _cachedStream = stream;
        } catch (e) {
            console.warn('[pedalAudio] mic unavailable:', e.message);
            return false;
        }
    }
    const chunks = [];
    const opts = (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus'))
        ? { mimeType: 'audio/webm;codecs=opus' } : {};
    const recorder = new MediaRecorder(stream, opts);
    recorder.ondataavailable = e => { if (e.data?.size > 0) chunks.push(e.data); };
    recorder.start(50); // 50ms chunks for lower end-of-recording latency
    _perPedal.set(pedalId, {
        recorder, chunks,
        audioBuffer: null, gainNode: null, sourceNode: null,
        dataUrl: null, loopDuration: null
    });
    return true;
}

/**
 * Stop recording and decode the audio.  Resolves with the decoded AudioBuffer or null.
 * The data URL is pre-computed for synchronous serialisation.
 * @param {number} pedalId
 * @returns {Promise<AudioBuffer|null>}
 */
/**
 * Apply a short cosine fade-in and fade-out to every channel of an AudioBuffer.
 * Eliminates the click/pop that occurs when a loop boundary is a non-zero crossing.
 */
function _applyLoopFade(audioBuffer) {
    const fadeSec = 0.015; // 15 ms
    const fadeSamples = Math.min(
        Math.round(audioBuffer.sampleRate * fadeSec),
        Math.floor(audioBuffer.length / 8)
    );
    if (fadeSamples < 2) return;
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
        const d = audioBuffer.getChannelData(c);
        const n = d.length;
        for (let i = 0; i < fadeSamples; i++) {
            const t = (1 - Math.cos(Math.PI * i / fadeSamples)) / 2; // 0 → 1 (cosine)
            d[i]           *= t;
            d[n - 1 - i]   *= t;
        }
    }
}

function stopRecording(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (!rec?.recorder || rec.recorder.state === 'inactive') return Promise.resolve(null);
    return new Promise(resolve => {
        rec.recorder.onstop = async () => {
            // Don't stop the cached stream — it's reused across recordings
            const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || 'audio/webm' });
            const fr = new FileReader();
            fr.onload = async () => {
                rec.dataUrl = fr.result;
                try {
                    const ab = await blob.arrayBuffer();
                    rec.audioBuffer = await _ctx().decodeAudioData(ab);
                    _applyLoopFade(rec.audioBuffer);
                } catch (e) {
                    console.warn('[pedalAudio] decode failed:', e);
                }
                resolve(rec.audioBuffer);
            };
            fr.onerror = () => resolve(null);
            fr.readAsDataURL(blob);
        };
        rec.recorder.stop();
    });
}

const _PLAYBACK_RATE_MIN = 0.0625;
const _PLAYBACK_RATE_MAX = 16;

/**
 * Start looped playback of the pedal's recorded audio.
 * Optional trim (source seconds) and wall loop duration compress/stretch the trimmed region to fit `loopDuration`.
 * @param {number} pedalId
 * @param {number} loopDuration  wall-clock seconds per loop
 * @param {number} [startPhase=0]  seconds into the wall loop to begin playback (for audio/visual sync)
 * @param {Object} [opts]
 * @param {number} [opts.trimStart] — drop this many seconds from the start of the buffer
 * @param {number} [opts.trimEnd] — drop this many seconds from the end of the buffer
 */
function startPlayback(pedalId, loopDuration, startPhase = 0, opts = null) {
    const rec = _perPedal.get(pedalId);
    if (!rec?.audioBuffer) return;
    _stopSource(rec);
    const bufDur = rec.audioBuffer.duration;
    const o = opts && typeof opts === 'object' ? opts : {};
    let trimS = Math.max(0, o.trimStart ?? 0);
    let trimE = Math.max(0, o.trimEnd ?? 0);
    const maxTrim = Math.max(0, bufDur - 0.03);
    if (trimS + trimE > maxTrim) {
        const sum = trimS + trimE;
        const f = sum > 0 ? maxTrim / sum : 0;
        trimS *= f;
        trimE *= f;
    }
    const contentSpan = Math.max(0.03, bufDur - trimS - trimE);
    const W = Math.max(0.03, loopDuration);
    // Apply game speed: use value from opts, or preserve existing multiplier (e.g. on replaceAudioBuffer)
    const g = Math.max(0.01, typeof o.gameSpeed === 'number' ? o.gameSpeed : (rec.gameSpeedMult ?? 1));
    const baseRate = contentSpan / W;
    const rate = Math.min(_PLAYBACK_RATE_MAX, Math.max(_PLAYBACK_RATE_MIN, baseRate * g));
    rec.loopDuration = W;
    rec.audioTrimStart = trimS;
    rec.audioTrimEnd = trimE;
    rec.audioPlaybackRate = baseRate;
    rec.gameSpeedMult = g;
    const ctx = _ctx();
    // Ensure gainNode exists; it routes into the FX chain (or directly to destination if no FX)
    if (!rec.gainNode) {
        rec.gainNode = ctx.createGain();
        if (rec.targetGain != null && rec.targetGain !== 1) {
            rec.gainNode.gain.value = rec.targetGain;
        }
        _reconnectGainNode(pedalId, rec, ctx);
    }
    // For reverse playback use a reversed copy of the buffer
    const buf = rec.reversed ? _getReversedBuffer(rec.audioBuffer, ctx) : rec.audioBuffer;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = trimS;
    src.loopEnd = trimS + contentSpan;
    src.playbackRate.value = rate;
    src.connect(rec.gainNode);
    // startPhase is in game-time seconds [0, W); position audio and epoch accordingly
    const phaseW = ((startPhase % W) + W) % W;
    const offsetBuf = trimS + (phaseW / W) * contentSpan;
    src.start(ctx.currentTime, offsetBuf);
    // Epoch for getPhase(): (ctx.currentTime - loopStart) * g % W == phaseW at start
    rec.loopStart = ctx.currentTime - phaseW / g;
    rec.sourceNode = src;
    rec.wantPlayback = true;
}

const _masterBus = new WeakMap();
/** Return (creating if needed) a tanh soft-clipper WaveShaperNode wired to ctx.destination. */
function getMasterOutput(ctx) {
    let bus = _masterBus.get(ctx);
    if (!bus) {
        bus = ctx.createWaveShaper();
        const n = 1024;
        const curve = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const x = (i * 2) / (n - 1) - 1;
            const abs = Math.abs(x), sign = x < 0 ? -1 : 1;
            const knee = 0.75;
            curve[i] = abs <= knee ? x : sign * (knee + (1 - knee) * (1 - Math.exp(-(abs - knee) / (1 - knee) * 5)));
        }
        bus.curve = curve;
        bus.oversample = '4x';
        bus.connect(ctx.destination);
        _masterBus.set(ctx, bus);
    }
    return bus;
}

/** Wire gainNode → fxChain input (if FX enabled) → master bus. */
function _reconnectGainNode(pedalId, rec, ctx) {
    if (!rec.gainNode) return;
    try { rec.gainNode.disconnect(); } catch (_) {}
    if (rec.fxEnabled) {
        // Ensure FX chain exists for this pedal
        const fxInput = pedalFX.setupFXChain(pedalId, ctx, getMasterOutput(ctx));
        rec.gainNode.connect(fxInput);
    } else {
        pedalFX.teardownFXChain(pedalId);
        rec.gainNode.connect(getMasterOutput(ctx));
    }
}

/** Return a new AudioBuffer that is the reverse of src (for reverse playback). */
function _getReversedBuffer(src, ctx) {
    const rev = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let c = 0; c < src.numberOfChannels; c++) {
        const orig = src.getChannelData(c);
        const dest = rev.getChannelData(c);
        const n = orig.length;
        for (let i = 0; i < n; i++) dest[i] = orig[n - 1 - i];
    }
    return rev;
}

/**
 * Downsample absolute levels from the first channel for waveform drawing (peaks per bin in [0,1]).
 * @param {number} pedalId
 * @param {number} binCount
 * @returns {Float32Array|null}
 */
function getWaveformPeaks(pedalId, binCount) {
    const rec = _perPedal.get(pedalId);
    const buf = rec?.audioBuffer;
    if (!buf || !(binCount > 0)) return null;
    const nCh = buf.numberOfChannels || 1;
    const len = buf.length;
    if (len <= 0) return null;
    const ch0 = buf.getChannelData(0);
    const peaks = new Float32Array(binCount);
    const samplesPerBin = len / binCount;
    for (let b = 0; b < binCount; b++) {
        const i0 = Math.floor(b * samplesPerBin);
        const i1 = Math.min(len, Math.floor((b + 1) * samplesPerBin));
        let m = 0;
        for (let i = i0; i < i1; i++) {
            let mag = Math.abs(ch0[i]);
            for (let c = 1; c < nCh; c++) mag = Math.max(mag, Math.abs(buf.getChannelData(c)[i]));
            if (mag > m) m = mag;
        }
        peaks[b] = m;
    }
    return peaks;
}

/**
 * Return the current playback phase (seconds into the loop) using the audio hardware clock.
 * Returns null if the pedal has no active playback.
 * @param {number} pedalId
 * @returns {number|null}
 */
function getPhase(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (!rec?.sourceNode || rec.loopStart == null || !rec.loopDuration) return null;
    const g = rec.gameSpeedMult ?? 1;
    return ((_ctx().currentTime - rec.loopStart) * g) % rec.loopDuration;
}

/**
 * Adjust all active pedal loops to run at the given game speed.
 * At gameSpeed=2 the audio loops twice as fast (in real time), matching
 * the game-time spawn-event rate so cursor and spawn events stay in sync.
 * @param {number} gameSpeed
 */
function setGameSpeed(gameSpeed) {
    const g = Math.max(0.01, typeof gameSpeed === 'number' ? gameSpeed : 1);
    const ctx = _ctx();
    for (const [, rec] of _perPedal) {
        if (!rec.sourceNode || !rec.audioBuffer) continue;
        const ld = rec.loopDuration;
        if (!ld) continue;
        // Capture game-time phase before changing speed (uses current gameSpeedMult)
        const prevG = rec.gameSpeedMult ?? 1;
        const wallPhase = rec.loopStart != null
            ? ((ctx.currentTime - rec.loopStart) * prevG) % ld
            : null;
        // New playback rate: speed up/slow down audio to match game speed
        const bufDur = rec.audioBuffer.duration;
        const contentSpan = Math.max(0.03, bufDur - (rec.audioTrimStart ?? 0) - (rec.audioTrimEnd ?? 0));
        const baseRate = contentSpan / Math.max(0.03, ld); // rate at 1× speed
        const newRate = Math.min(_PLAYBACK_RATE_MAX, Math.max(_PLAYBACK_RATE_MIN, baseRate * g));
        rec.sourceNode.playbackRate.value = newRate;
        rec.gameSpeedMult = g;
        // Re-sync epoch: new getPhase = (ctx.currentTime - newLoopStart) * g % ld = wallPhase
        // => newLoopStart = ctx.currentTime - wallPhase / g
        if (wallPhase !== null) {
            rec.loopStart = ctx.currentTime - wallPhase / g;
        }
    }
}

function _stopSource(rec) {
    try { rec.sourceNode?.stop(); } catch (_) {}
    rec.sourceNode = null;
}

/** Stop playback for this pedal (does not discard the recorded buffer). */
function stopPlayback(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (rec) {
        rec.wantPlayback = false;
        _stopSource(rec);
    }
}

/** Smoothly mute or unmute playback (respects targetGain when unmuting). */
function setMuted(pedalId, muted) {
    const rec = _perPedal.get(pedalId);
    if (!rec?.gainNode) return;
    const target = muted ? 0 : (rec.targetGain ?? 1);
    rec.gainNode.gain.setTargetAtTime(target, _ctx().currentTime, 0.05);
}

/** Set the output gain (volume) for a pedal. 0 = silent, 1 = unity, 2 = double. */
function setGain(pedalId, gain) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return;
    rec.targetGain = Math.max(0, gain);
    if (rec.gainNode) {
        rec.gainNode.gain.setTargetAtTime(rec.targetGain, _ctx().currentTime, 0.02);
    }
}

/** Return current target gain (default 1). */
function getGain(pedalId) {
    return _perPedal.get(pedalId)?.targetGain ?? 1;
}

/** Permanently remove a pedal's audio (on pedal delete). */
function deleteRecording(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return;
    _stopSource(rec);
    rec.gainNode?.disconnect();
    pedalFX.teardownFXChain(pedalId);
    _perPedal.delete(pedalId);
}

/** True if audio was successfully recorded and decoded for this pedal. */
function hasAudio(pedalId) {
    return !!_perPedal.get(pedalId)?.audioBuffer;
}

/** Return the raw AudioBuffer for a pedal (for external analysis). */
function getAudioBuffer(pedalId) {
    return _perPedal.get(pedalId)?.audioBuffer ?? null;
}

/** Encode an AudioBuffer to a WAV data URL (16-bit PCM). Synchronous so world save never races the encoder. */
function _bytesToBase64(bytes) {
    let binary = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function _wavDataUrlFromBuffer(audioBuffer) {
    const numCh = audioBuffer.numberOfChannels;
    const numFrames = audioBuffer.length;
    const sr = audioBuffer.sampleRate;
    const bytesPerSample = 2;
    const dataLen = numFrames * numCh * bytesPerSample;
    const ab = new ArrayBuffer(44 + dataLen);
    const v = new DataView(ab);
    const ws = (off, str) => { for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE');
    ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, numCh, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * numCh * bytesPerSample, true);
    v.setUint16(32, numCh * bytesPerSample, true); v.setUint16(34, 16, true);
    ws(36, 'data'); v.setUint32(40, dataLen, true);
    let off = 44;
    for (let i = 0; i < numFrames; i++) {
        for (let ch = 0; ch < numCh; ch++) {
            const s = Math.max(-1, Math.min(1, audioBuffer.getChannelData(ch)[i]));
            v.setInt16(off, s < 0 ? s * 32768 : s * 32767, true);
            off += 2;
        }
    }
    return 'data:audio/wav;base64,' + _bytesToBase64(new Uint8Array(ab));
}

function replaceAudioBuffer(pedalId, newBuffer, loopDuration) {
    let rec = _perPedal.get(pedalId);
    if (!rec) {
        rec = { recorder: null, chunks: [], audioBuffer: null, gainNode: null, sourceNode: null, dataUrl: null, loopDuration: null };
        _perPedal.set(pedalId, rec);
    }
    const wasPlaying = !!rec.sourceNode || !!rec.wantPlayback;
    const ld = loopDuration ?? rec.loopDuration ?? newBuffer.duration;
    const currentPhase = wasPlaying ? getPhase(pedalId) ?? 0 : 0;
    _applyLoopFade(newBuffer);
    rec.audioBuffer = newBuffer;
    try {
        rec.dataUrl = _wavDataUrlFromBuffer(newBuffer);
    } catch (e) {
        console.warn('[pedalAudio] WAV encode failed:', e);
        rec.dataUrl = rec.dataUrl || null;
    }
    if (wasPlaying) startPlayback(pedalId, ld, currentPhase);
}

/** Expose the shared AudioContext (for creating buffers externally). */
function getAudioContext() { return _ctx(); }

/** Decoded buffer length in seconds (for aligning waveform time with trim). */
function getAudioBufferDuration(pedalId) {
    const d = _perPedal.get(pedalId)?.audioBuffer?.duration;
    return typeof d === 'number' && d > 0 ? d : 0;
}

/**
 * Synchronous — WAV data URL for save/load. Encodes from the live buffer if the URL is missing
 * (spectrogram/FM bake used to clear it and fill it in later, which dropped audio from world saves).
 * @param {number} pedalId
 * @returns {string|null}
 */
function getDataUrl(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return null;
    if (rec.dataUrl) return rec.dataUrl;
    if (rec.audioBuffer) {
        try {
            rec.dataUrl = _wavDataUrlFromBuffer(rec.audioBuffer);
            return rec.dataUrl;
        } catch (e) {
            console.warn('[pedalAudio] WAV encode failed:', e);
            return null;
        }
    }
    return null;
}

/**
 * Load audio from a saved data URL (async decode; does not auto-start playback).
 * @param {number} pedalId
 * @param {string} dataUrl
 * @param {number} loopDuration
 */
async function loadFromDataUrl(pedalId, dataUrl, loopDuration) {
    if (!dataUrl) return;
    try {
        const resp = await fetch(dataUrl);
        const ab = await resp.arrayBuffer();
        const audioBuffer = await _ctx().decodeAudioData(ab);
        const existing = _perPedal.get(pedalId) || {};
        existing.audioBuffer = audioBuffer;
        existing.dataUrl = dataUrl;
        existing.loopDuration = loopDuration;
        if (!existing.gainNode) existing.gainNode = null;
        existing.sourceNode = null;
        _perPedal.set(pedalId, existing);
    } catch (e) {
        console.warn('[pedalAudio] loadFromDataUrl failed:', e);
    }
}

/** Stop and remove all pedal audio (e.g. on scene clear). */
/**
 * Play an AudioBuffer once as a fire-and-forget one-shot (for pedal composition preview).
 * @param {AudioBuffer} audioBuf
 */
function playOneShotBuffer(audioBuf) {
    if (!audioBuf) return;
    const ctx = _ctx();
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.loop = false;
    src.connect(getMasterOutput(ctx));
    src.start(ctx.currentTime);
    src.onended = () => { try { src.disconnect(); } catch (_) {} };
}

function clearAll() {
    for (const id of [..._perPedal.keys()]) deleteRecording(id);
    pedalFX.clearAll();
}

/** New tabs often restore buffers (spectrograms/waveforms) while AudioContext is still suspended. */
function _kickAudioContext() {
    const ctx = _ctx();
    if (ctx.state === 'running') return;
    ctx.resume().then(() => {
        if (ctx.state !== 'running') return;
        for (const [id, rec] of _perPedal) {
            if (!rec?.wantPlayback || !rec.audioBuffer) continue;
            const ld = rec.loopDuration || rec.audioBuffer.duration;
            startPlayback(id, ld, 0, {
                trimStart: rec.audioTrimStart ?? 0,
                trimEnd: rec.audioTrimEnd ?? 0,
                gameSpeed: rec.gameSpeedMult
            });
        }
    });
}

if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', _kickAudioContext);
    document.addEventListener('keydown', _kickAudioContext);
}

// ── Reverse ───────────────────────────────────────────────────────────────────

/**
 * Toggle reverse playback. If currently playing, restarts at the mirrored phase.
 * @param {number} pedalId
 * @param {boolean} reversed
 */
function setReverse(pedalId, reversed) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return;
    if (rec.reversed === reversed) return;
    rec.reversed = reversed;
    if (rec.sourceNode && rec.loopDuration) {
        // Mirror phase: reversed playback starts at (W - phase) so the loop appears seamless
        const phase = getPhase(pedalId) ?? 0;
        const mirroredPhase = rec.loopDuration - phase;
        startPlayback(pedalId, rec.loopDuration, mirroredPhase);
    }
}

function isReversed(pedalId) {
    return !!_perPedal.get(pedalId)?.reversed;
}

// ── Effects routing ───────────────────────────────────────────────────────────

/**
 * Enable or disable the FX chain for this pedal and apply effect params.
 * @param {number} pedalId
 * @param {{ enabled?: boolean, filter?: object, delay?: object, reverb?: object }} params
 */
function setEffects(pedalId, params = {}) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return;
    const ctx = _ctx();
    const wasEnabled = rec.fxEnabled;
    if (params.enabled !== undefined) rec.fxEnabled = params.enabled;
    // Re-wire gain node if enable state changed
    if (rec.gainNode && rec.fxEnabled !== wasEnabled) {
        _reconnectGainNode(pedalId, rec, ctx);
    }
    // Apply individual effect params
    if (params.filter) pedalFX.setFilter(pedalId, params.filter);
    if (params.delay)  pedalFX.setDelay(pedalId, params.delay);
    if (params.reverb) pedalFX.setReverb(pedalId, params.reverb);
}

/**
 * Get current effect params for a pedal.
 * @param {number} pedalId
 * @returns {{ enabled: boolean, filter: object, delay: object, reverb: object }|null}
 */
function getEffects(pedalId) {
    const rec = _perPedal.get(pedalId);
    if (!rec) return null;
    const fxParams = pedalFX.getParams(pedalId) ?? { filter: {}, delay: {}, reverb: {} };
    return { enabled: !!rec.fxEnabled, ...fxParams };
}

export const pedalAudio = {
    getMasterOutput,
    playOneShotBuffer,
    warmUpMic,
    startRecording,
    stopRecording,
    startPlayback,
    stopPlayback,
    setMuted,
    deleteRecording,
    hasAudio,
    getAudioBuffer,
    getAudioBufferDuration,
    getDataUrl,
    getPhase,
    getWaveformPeaks,
    replaceAudioBuffer,
    getAudioContext,
    loadFromDataUrl,
    clearAll,
    setReverse,
    isReversed,
    setEffects,
    getEffects,
    setGain,
    getGain,
    setGameSpeed,
};
