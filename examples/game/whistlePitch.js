/**
 * Whistle/hum pitch input using Tone.js UserMedia and Tone.FFT / Tone.Waveform / Tone.Meter.
 * Matches Tone.js examples: mic.html (UserMedia) and analysis.html (FFT, Waveform, Meter).
 * Calibrate with low pitch (L) and high pitch (U), then hold N, whistle, release N to get 0–10 value.
 * P (handled in game) plays back the last recorded mic sound.
 *
 * Debug: add ?debugMic to the page URL for console logs (init, context state, ~1/sec while listening).
 * In console: import('...whistlePitch.js').then(m => console.log(m.getStatus())) for current state.
 * To verify mic output: open mic (press N in Eval World), then run runMicLevelCheck() — logs level every 500ms.
 * Mic requires HTTPS (or localhost); if Tone's mic example works but this doesn't, check same origin and that init ran on user gesture.
 */

'use strict';

/** Set to true to log init, open, and pitch state to console. */
const DEBUG_MIC = typeof globalThis !== 'undefined' && globalThis.location && globalThis.location.search.includes('debugMic');

const PITCH_SCALE_MIN = 0;
const PITCH_SCALE_MAX = 10;

/** Human whistle/hum range (Hz); bins outside are ignored for peak. */
const PITCH_MIN_HZ = 200;
const PITCH_MAX_HZ = 4000;

/** Minimum FFT magnitude (dB) to consider as a pitch; avoids noise. */
const PITCH_THRESHOLD_DB = -50;

/** Smoothing of reported pitch (0 = no smoothing, 1 = max). Reduces jitter. */
const PITCH_SMOOTHING = 0.35;

/** Note names for equal temperament (A4 = 440 Hz). */
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Tone.UserMedia instance (opened on init). Mic feeds Tone.FFT, Tone.Waveform, Tone.Meter. */
let userMedia = null;
/** Tone.FFT instance (analysis.html style); used for pitch and getFFTData(). */
let toneFFT = null;
/** Tone.Waveform instance (analysis.html style); used for getWaveformData(). */
let toneWaveform = null;
/** Tone.Meter instance (analysis.html style); used for getLevel(). */
let toneMeter = null;
let calibrationLowHz = 300;
let calibrationHighHz = 2500;
let listening = false;
let lastPitchHz = null;
/** Smoothed pitch (EMA) for stable display; null when no pitch. */
let smoothedPitchHz = null;
let initPromise = null;
let lastDebugLogTime = 0;
/** When listening, we run our own rAF loop so pitch is sampled at display rate instead of game tick rate (avoids trailing when game loop is under load). */
let listenRafId = null;
/** MediaRecorder for voice playback on release; chunks collected while N is held. */
let mediaRecorder = null;
let recordedChunks = [];
/** Volume for mic echo playback (0–3+, linear gain). Applied when playing back recorded audio on N release. */
let echoPlaybackVolume = 10;
/** Last decoded recording (AudioBuffer) for replay via playLastRecording(). */
let lastRecordedBuffer = null;

/**
 * Get the raw AudioContext from Tone (for creating AnalyserNode).
 * Handles both Tone.getContext() and Tone.context (CDN/UMD builds).
 * @returns {AudioContext|null}
 */
function getRawContext() {
    if (typeof globalThis.Tone === 'undefined') return null;
    const Tone = globalThis.Tone;
    const ctx = (typeof Tone.getContext === 'function' ? Tone.getContext() : Tone.context) || null;
    if (!ctx) return null;
    return ctx.rawContext || ctx._context || null;
}

/**
 * Initialize mic and analyser. Call once (e.g. on first N or L/U). Returns a promise.
 * Follows Tone.js mic example: Tone.start() then UserMedia.open() so context is resumed and mic opens in one user gesture.
 * @returns {Promise<void>}
 */
export function initPitchInput() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        const Tone = globalThis.Tone;
        if (!Tone) throw new Error('Tone.js not loaded');
        if (!Tone.UserMedia || !Tone.UserMedia.supported) throw new Error('Tone.UserMedia not available or not supported');
        const rawCtx = getRawContext();
        if (!rawCtx) throw new Error('Tone context not available');
        if (DEBUG_MIC) console.log('[whistlePitch] Tone OK, context state:', rawCtx.state);

        // Start Tone first (resume AudioContext) — required before getUserMedia in Tone examples
        if (typeof Tone.start === 'function') await Tone.start();
        if (DEBUG_MIC) console.log('[whistlePitch] Tone.start done, context state:', rawCtx.state);

        // Analysis chain like Tone.js analysis.html: FFT, Waveform, Meter
        // Larger FFT (4096) improves frequency resolution (~10.8 Hz/bin at 44.1 kHz) for more accurate pitch
        toneFFT = new Tone.FFT(4096);
        toneFFT.smoothing = 0.5; // lower = less lag; 0.7 caused debug peak Hz to trail mic when game loop slowed
        toneWaveform = new Tone.Waveform(1024);
        toneMeter = new Tone.Meter();
        toneMeter.normalRange = true;

        // Use Tone.UserMedia like the official mic example: open() on user gesture; connect to all analysers.
        // Do not set userMedia.mute = true: that mutes the Volume node's output to every connection, including
        // the FFT/Waveform/Meter, so you get -Infinity / no signal. We don't connect mic to destination, so no feedback.
        userMedia = new Tone.UserMedia();
        userMedia.connect(toneFFT);
        userMedia.connect(toneWaveform);
        userMedia.connect(toneMeter);
        await userMedia.open();
        if (DEBUG_MIC) console.log('[whistlePitch] Tone.UserMedia open done');
    })();
    return initPromise;
}

/**
 * Parabolic interpolation: given magnitudes at bins i-1, i, i+1 (linear scale), return fractional bin of peak (0..2 with 1 = center).
 * See e.g. Smith, "Spectral Audio Signal Processing", peak interpolation.
 */
function parabolicPeakOffset(y0, y1, y2) {
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (denom === 0) return 1;
    const d = (y0 - y2) / denom;
    return Math.max(0, Math.min(2, 1 + d));
}

/**
 * Update pitch from Tone.FFT (call every frame while listening). Sets lastPitchHz.
 * Uses parabolic interpolation for sub-bin frequency accuracy and optional EMA smoothing.
 */
function updatePitch() {
    if (!toneFFT || !listening) return;
    const data = toneFFT.getValue();
    const binCount = data.length;
    const sampleRate = getRawContext()?.sampleRate ?? 44100;
    const binToHz = sampleRate / (binCount * 2);
    const minBin = Math.max(0, Math.floor(PITCH_MIN_HZ / binToHz));
    const maxBin = Math.min(binCount - 1, Math.ceil(PITCH_MAX_HZ / binToHz));

    let maxVal = -Infinity;
    let maxBinIndex = -1;
    for (let i = minBin; i <= maxBin; i++) {
        if (data[i] > maxVal) {
            maxVal = data[i];
            maxBinIndex = i;
        }
    }

    let rawHz = null;
    if (maxBinIndex >= 0 && maxVal > PITCH_THRESHOLD_DB) {
        // Sub-bin accuracy: parabolic interpolation on linear magnitude (dB -> linear for peak finding)
        const dbToLin = (db) => (db > -100 ? 10 ** (db / 20) : 0);
        const y0 = maxBinIndex > 0 ? dbToLin(data[maxBinIndex - 1]) : 0;
        const y1 = dbToLin(data[maxBinIndex]);
        const y2 = maxBinIndex < binCount - 1 ? dbToLin(data[maxBinIndex + 1]) : 0;
        const offset = parabolicPeakOffset(y0, y1, y2);
        const fractionalBin = maxBinIndex + offset - 1; // offset is 0..2 with 1 = center, so fractional bin = maxBinIndex + (offset - 1)
        rawHz = fractionalBin * binToHz;
        rawHz = Math.max(PITCH_MIN_HZ, Math.min(PITCH_MAX_HZ, rawHz));
    }

    if (rawHz != null) {
        const alpha = 1 - PITCH_SMOOTHING;
        lastPitchHz = smoothedPitchHz != null ? alpha * smoothedPitchHz + (1 - alpha) * rawHz : rawHz;
        smoothedPitchHz = lastPitchHz;
    } else {
        lastPitchHz = null;
        smoothedPitchHz = null;
    }

    if (DEBUG_MIC && listening) {
        const now = performance.now();
        if (now - lastDebugLogTime >= 1000) {
            lastDebugLogTime = now;
            const peak = lastPitchHz != null ? lastPitchHz : 0;
            const note = lastPitchHz != null ? hzToNote(lastPitchHz) : null;
            console.log('[whistlePitch] listening: maxDb=', maxVal.toFixed(1), 'peakHz=', peak.toFixed(1), 'note=', note ? note.name + note.octave + (note.cents !== 0 ? ' ' + (note.cents > 0 ? '+' : '') + note.cents.toFixed(0) + 'c' : '') : '-');
        }
    }
}

/**
 * Map frequency (Hz) to musical note (equal temperament, A4 = 440 Hz).
 * @param {number} hz
 * @returns {{ name: string, octave: number, cents: number, midi: number }}
 */
export function hzToNote(hz) {
    if (!Number.isFinite(hz) || hz <= 0) return { name: '?', octave: 0, cents: 0, midi: 0 };
    const midi = 69 + 12 * Math.log2(hz / 440);
    const midiRounded = Math.round(midi);
    const noteIndex = ((midiRounded % 12) + 12) % 12;
    const octave = Math.floor(midiRounded / 12) - 1;
    const cents = (midi - midiRounded) * 100;
    return {
        name: NOTE_NAMES[noteIndex],
        octave,
        cents,
        midi: midiRounded,
    };
}

/**
 * Map note name (e.g. "C4", "F#3") to frequency in Hz (equal temperament, A4 = 440 Hz).
 * @param {string} noteStr - note name with optional #, e.g. "C4", "G#5"
 * @returns {number|null} frequency in Hz, or null if not a valid note string
 */
export function noteToHz(noteStr) {
    const s = String(noteStr).trim();
    const m = s.match(/^([A-G]#?)(\d+)$/);
    if (!m) return null;
    const noteIndex = NOTE_NAMES.indexOf(m[1]);
    if (noteIndex === -1) return null;
    const octave = parseInt(m[2], 10);
    const midi = (octave + 1) * 12 + noteIndex;
    return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Map frequency (Hz) to 0–10 using calibration. Clamped.
 * @param {number} hz
 * @returns {number}
 */
function mapToScale(hz) {
    const range = calibrationHighHz - calibrationLowHz;
    if (range <= 0) return PITCH_SCALE_MIN;
    const t = (hz - calibrationLowHz) / range;
    const v = PITCH_SCALE_MIN + t * (PITCH_SCALE_MAX - PITCH_SCALE_MIN);
    return Math.max(PITCH_SCALE_MIN, Math.min(PITCH_SCALE_MAX, v));
}

/**
 * Set calibration low (0) to current pitch. Call when user presses L after whistling low.
 */
export function setCalibrationLow() {
    if (lastPitchHz != null && lastPitchHz >= PITCH_MIN_HZ && lastPitchHz <= PITCH_MAX_HZ) {
        calibrationLowHz = lastPitchHz;
    }
}

/**
 * Set calibration high (10) to current pitch. Call when user presses H after whistling high.
 */
export function setCalibrationHigh() {
    if (lastPitchHz != null && lastPitchHz >= PITCH_MIN_HZ && lastPitchHz <= PITCH_MAX_HZ) {
        calibrationHighHz = lastPitchHz;
    }
}

/**
 * Run one tick of the listen loop: update pitch from FFT, then schedule next frame.
 * Keeps pitch sampling at display refresh rate so it doesn't trail when the game loop is under load.
 */
function listenLoop() {
    listenRafId = null;
    if (!listening || !toneFFT) return;
    updatePitch();
    listenRafId = globalThis.requestAnimationFrame(listenLoop);
}

/**
 * Get the current mic MediaStream from Tone.UserMedia (for recording). Uses _stream from Tone's UserMedia.
 * @returns {MediaStream|null}
 */
function getMicStream() {
    if (!userMedia || userMedia.state !== 'started') return null;
    return userMedia._stream || userMedia.stream || null;
}

/**
 * Play an AudioBuffer through the Tone context with echoPlaybackVolume gain.
 * @param {AudioBuffer} buffer
 */
function playBuffer(buffer) {
    const ctx = getRawContext();
    if (!ctx || !buffer) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gainNode = ctx.createGain();
    gainNode.gain.value = echoPlaybackVolume;
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.start(0);
}

/**
 * Start recording the mic to memory. Playback happens in stopRecordingAndPlayback().
 */
function startRecording() {
    const stream = getMicStream();
    if (!stream || typeof globalThis.MediaRecorder === 'undefined') return;
    recordedChunks = [];
    try {
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
        mediaRecorder = new MediaRecorder(stream, { mimeType });
        mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) recordedChunks.push(e.data); };
        mediaRecorder.onstop = async () => {
            const recorder = mediaRecorder;
            mediaRecorder = null;
            if (recordedChunks.length === 0) return;
            const blob = new Blob(recordedChunks, { type: recorder.mimeType });
            recordedChunks = [];
            const ctx = getRawContext();
            if (!ctx) return;
            try {
                const arrayBuffer = await blob.arrayBuffer();
                const buffer = await ctx.decodeAudioData(arrayBuffer);
                lastRecordedBuffer = buffer;
                playBuffer(buffer);
            } catch (_) {}
        };
        mediaRecorder.start();
    } catch (_) {
        mediaRecorder = null;
        recordedChunks = [];
    }
}

/**
 * Set volume for mic echo playback (linear gain; can be > 1 to boost). Used when playing back recorded audio on N release.
 * @param {number} v - Volume (0 = mute, 1 = normal, >1 = boost)
 */
export function setEchoPlaybackVolume(v) {
    const n = Number(v);
    echoPlaybackVolume = Number.isFinite(n) && n >= 0 ? n : 1;
}

/**
 * Get current mic echo playback volume (linear gain; may be > 1).
 * @returns {number}
 */
export function getEchoPlaybackVolume() {
    return echoPlaybackVolume;
}

/**
 * Play back the last recorded mic sound (from the most recent N hold+release). No-op if none recorded yet.
 */
export function playLastRecording() {
    if (lastRecordedBuffer) playBuffer(lastRecordedBuffer);
}

/**
 * Stop recording and trigger playback of what was recorded (runs in mediaRecorder.onstop).
 */
function stopRecordingAndPlayback() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop();
        // mediaRecorder is cleared in onstop callback
    } else {
        mediaRecorder = null;
    }
}

/**
 * Start listening (e.g. when N is pressed). Ensures mic is open and sets listening flag.
 * Also starts recording for playback on release.
 * Call initPitchInput first if you haven't.
 * Pitch is sampled on a dedicated rAF loop so it doesn't trail when the game loop slows.
 */
export function startListening() {
    if (!userMedia || !toneFFT) return;
    listening = true;
    lastPitchHz = null;
    smoothedPitchHz = null;
    startRecording();
    if (!listenRafId) listenRafId = globalThis.requestAnimationFrame(listenLoop);
}

/**
 * Stop listening and return the current pitch as a 0–10 value (rounded integer), or null if no valid pitch.
 * Also stops recording and plays back the recorded audio.
 * @returns {number|null}
 */
export function stopListeningAndGetValue() {
    if (listenRafId != null) {
        globalThis.cancelAnimationFrame(listenRafId);
        listenRafId = null;
    }
    updatePitch(); // one more read while still listening so lastPitchHz is current
    listening = false;
    stopRecordingAndPlayback();
    if (lastPitchHz == null || lastPitchHz < PITCH_MIN_HZ || lastPitchHz > PITCH_MAX_HZ) return null;
    const value = mapToScale(lastPitchHz);
    return Math.round(value);
}

/**
 * Whether we have both low and high calibration set (and low < high).
 */
export function isCalibrated() {
    return calibrationLowHz < calibrationHighHz;
}

/**
 * Current pitch in Hz (for UI). Updated when listening. Null if no tone detected.
 * @returns {number|null}
 */
export function getCurrentPitchHz() {
    return lastPitchHz;
}

/**
 * Current pitch as musical note (for UI). Updated when listening. Null if no tone detected.
 * @returns {{ name: string, octave: number, cents: number, midi: number }|null}
 */
export function getCurrentPitchNote() {
    if (lastPitchHz == null) return null;
    return hzToNote(lastPitchHz);
}

/**
 * Call every frame from the game update when in Eval World (so pitch stays updated while N is held).
 */
export function updatePitchInput() {
    if (listening) updatePitch();
}

/**
 * Get calibration values for UI.
 * @returns {{ lowHz: number, highHz: number }}
 */
export function getCalibration() {
    return { lowHz: calibrationLowHz, highHz: calibrationHighHz };
}

/**
 * Debug: get current state of Tone/mic integration. Call from console, e.g. whistlePitch.getStatus().
 * @returns {{ toneLoaded: boolean, contextState?: string, micOpen: boolean, listening: boolean, lastPitchHz: number|null, calibration: { lowHz: number, highHz: number } }}
 */
export function getStatus() {
    const rawCtx = getRawContext();
    const toneLoaded = typeof globalThis.Tone !== 'undefined';
    return {
        toneLoaded,
        contextState: rawCtx ? rawCtx.state : undefined,
        micOpen: !!(userMedia && userMedia.state === 'started'),
        listening,
        lastPitchHz: lastPitchHz ?? null,
        calibration: { lowHz: calibrationLowHz, highHz: calibrationHighHz },
        level: toneMeter ? toneMeter.getValue() : undefined,
    };
}

/**
 * Get current FFT frequency data for visualization (Tone.FFT, analysis.html style).
 * Returns null if mic/FFT not ready. Call each frame when drawing.
 * @returns {{ data: Float32Array, binCount: number }|null}
 */
export function getFFTData() {
    if (!toneFFT) return null;
    const data = toneFFT.getValue();
    return { data, binCount: data.length };
}

/**
 * Get current waveform data for visualization (Tone.Waveform, analysis.html style).
 * Returns null if mic/waveform not ready. Values are typically -1 to 1.
 * @returns {{ data: Float32Array, length: number }|null}
 */
export function getWaveformData() {
    if (!toneWaveform) return null;
    const data = toneWaveform.getValue();
    return { data, length: data.length };
}

/**
 * Get current input level (Tone.Meter, analysis.html style). 0–1 if meter.normalRange, else dB.
 * @returns {number}
 */
export function getLevel() {
    if (!toneMeter) return 0;
    return toneMeter.getValue();
}

/**
 * Debug: run for ~5s and log mic level every 500ms so you can see if ANY signal reaches the meter.
 * Call from console after opening mic (e.g. press N in Eval World): import('./whistlePitch.js').then(m => m.runMicLevelCheck())
 * If level stays 0 while you talk/whistle, the mic stream isn't reaching Tone's analysers (e.g. secure context, or init failed).
 */
export function runMicLevelCheck() {
    const log = (msg) => console.log('[whistlePitch]', msg);
    log('runMicLevelCheck: current status = ' + JSON.stringify(getStatus(), null, 2));
    if (!userMedia || userMedia.state !== 'started') {
        log('Mic not open. Press N (or L/U) in Eval World to open mic, then run runMicLevelCheck() again.');
        return;
    }
    let count = 0;
    const maxCount = 10;
    const id = setInterval(() => {
        const level = getLevel();
        log(`level (${count + 1}/${maxCount}): ${level.toFixed(4)} ${level > 0 ? '<-- signal!' : ''}`);
        count++;
        if (count >= maxCount) {
            clearInterval(id);
            log('runMicLevelCheck done. If level was always 0, mic may not be feeding analysers (check HTTPS, permissions).');
        }
    }, 500);
}
