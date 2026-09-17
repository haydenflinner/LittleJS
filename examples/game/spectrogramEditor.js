/**
 * spectrogramEditor.js — Spectrogram viewer and editor for looper pedal recordings.
 *
 * Computes STFT (short-time Fourier transform), renders a log-frequency heatmap,
 * supports circular erase/draw brushes, and reconstructs audio via iSTFT on Apply.
 */

'use strict';

import { pedalAudio } from './pedalAudio.js';

// ---------------------------------------------------------------------------
// FFT (iterative Cooley-Tukey, power-of-2 size)
// ---------------------------------------------------------------------------

function _fft(re, im, inverse) {
    const n = re.length;
    // Bit-reversal permutation
    let j = 0;
    for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            let t = re[i]; re[i] = re[j]; re[j] = t;
            t = im[i]; im[i] = im[j]; im[j] = t;
        }
    }
    // Butterfly passes
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (inverse ? 1 : -1) * 2 * Math.PI / len;
        const wRe = Math.cos(ang), wIm = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let curRe = 1, curIm = 0;
            for (let k = 0; k < (len >> 1); k++) {
                const a = i + k, b = i + k + (len >> 1);
                const vRe = re[b] * curRe - im[b] * curIm;
                const vIm = re[b] * curIm + im[b] * curRe;
                re[b] = re[a] - vRe; im[b] = im[a] - vIm;
                re[a] += vRe; im[a] += vIm;
                const nr = curRe * wRe - curIm * wIm;
                curIm = curRe * wIm + curIm * wRe;
                curRe = nr;
            }
        }
    }
    if (inverse) { for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; } }
}

// ---------------------------------------------------------------------------
// Hann window
// ---------------------------------------------------------------------------

function _makeHann(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / n));
    return w;
}

// ---------------------------------------------------------------------------
// STFT → { magnitudes[], phases[], fftSize, hopSize, sampleRate, nFrames, nBins }
// ---------------------------------------------------------------------------

const FFT_SIZE = 1024;
const HOP_SIZE = 256;

function _computeSTFT(audioBuffer) {
    const samples = audioBuffer.getChannelData(0);
    const n = samples.length;
    const sampleRate = audioBuffer.sampleRate;
    const win = _makeHann(FFT_SIZE);
    const nBins = (FFT_SIZE >> 1) + 1;
    const nFrames = Math.max(1, Math.floor((n - FFT_SIZE) / HOP_SIZE) + 1);
    const magnitudes = new Array(nFrames);
    const phases = new Array(nFrames);
    const re = new Float64Array(FFT_SIZE);
    const im = new Float64Array(FFT_SIZE);

    for (let f = 0; f < nFrames; f++) {
        const start = f * HOP_SIZE;
        re.fill(0); im.fill(0);
        for (let i = 0; i < FFT_SIZE; i++) {
            re[i] = (start + i < n ? samples[start + i] : 0) * win[i];
        }
        _fft(re, im, false);
        const mag = new Float32Array(nBins);
        const phase = new Float32Array(nBins);
        for (let k = 0; k < nBins; k++) {
            mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
            phase[k] = Math.atan2(im[k], re[k]);
        }
        magnitudes[f] = mag;
        phases[f] = phase;
    }
    return { magnitudes, phases, fftSize: FFT_SIZE, hopSize: HOP_SIZE, sampleRate, nFrames, nBins, originalLength: n };
}

// ---------------------------------------------------------------------------
// iSTFT → Float32Array of samples (overlap-add with original phases)
// ---------------------------------------------------------------------------

function _reconstructSamples(stft, overridePhases) {
    const { magnitudes, fftSize, hopSize, nFrames, nBins, originalLength } = stft;
    const phases = overridePhases || stft.phases;
    const totalLen = (nFrames - 1) * hopSize + fftSize;
    const out = new Float64Array(totalLen);
    const winSum = new Float64Array(totalLen);
    const win = _makeHann(fftSize);
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);

    for (let f = 0; f < nFrames; f++) {
        const mag = magnitudes[f];
        const phase = phases[f];
        re.fill(0); im.fill(0);
        for (let k = 0; k < nBins; k++) {
            re[k] = mag[k] * Math.cos(phase[k]);
            im[k] = mag[k] * Math.sin(phase[k]);
        }
        // Mirror for real-valued IFFT
        for (let k = nBins; k < fftSize; k++) {
            const m = fftSize - k;
            re[k] = re[m]; im[k] = -im[m];
        }
        _fft(re, im, true);
        const start = f * hopSize;
        for (let i = 0; i < fftSize; i++) {
            out[start + i] += re[i] * win[i];
            winSum[start + i] += win[i] * win[i];
        }
    }
    // Normalize
    for (let i = 0; i < totalLen; i++) {
        if (winSum[i] > 1e-8) out[i] /= winSum[i];
    }
    const result = new Float32Array(originalLength);
    result.set(out.subarray(0, originalLength));
    return result;
}

// ---------------------------------------------------------------------------
// Colormaps — each is an array of [position, [r,g,b]] stops
// ---------------------------------------------------------------------------

const COLORMAPS = {
    // Viridis: perceptually uniform, dark-purple → teal → yellow
    viridis: [[0,[68,1,84]],[0.5,[33,145,140]],[1,[253,231,37]]],
    // Inferno: black → deep-purple → red → orange → pale-yellow. Great for revealing quiet details.
    inferno: [[0,[0,0,4]],[0.25,[87,16,110]],[0.5,[188,55,84]],[0.75,[249,142,9]],[1,[252,255,164]]],
    // Hot: black → red → yellow → white. Classic audio spectrogram, high contrast.
    hot:     [[0,[0,0,0]],[0.33,[255,0,0]],[0.67,[255,255,0]],[1,[255,255,255]]],
    // Plasma: dark-blue → magenta → orange → yellow. Good midrange contrast.
    plasma:  [[0,[13,8,135]],[0.25,[126,3,168]],[0.5,[204,71,120]],[0.75,[248,149,64]],[1,[240,249,33]]],
    // Grayscale: simple, no colour bias.
    gray:    [[0,[0,0,0]],[1,[255,255,255]]],
    // Ice: black → deep-blue → cyan → white. Calm, good for subtle textures.
    ice:     [[0,[4,0,30]],[0.4,[10,80,180]],[0.75,[0,220,220]],[1,[255,255,255]]],
};
const COLORMAP_ORDER = ['viridis','inferno','hot','plasma','gray','ice'];

function _applyColormap(t, scheme) {
    t = Math.max(0, Math.min(1, t));
    const stops = COLORMAPS[scheme] || COLORMAPS.viridis;
    if (t <= stops[0][0]) return stops[0][1];
    if (t >= stops[stops.length - 1][0]) return stops[stops.length - 1][1];
    for (let i = 0; i < stops.length - 1; i++) {
        if (t <= stops[i + 1][0]) {
            const u = (t - stops[i][0]) / (stops[i + 1][0] - stops[i][0]);
            const a = stops[i][1], b = stops[i + 1][1];
            return [Math.round(a[0] + (b[0] - a[0]) * u),
                    Math.round(a[1] + (b[1] - a[1]) * u),
                    Math.round(a[2] + (b[2] - a[2]) * u)];
        }
    }
    return stops[stops.length - 1][1];
}

// ---------------------------------------------------------------------------
// Spectrogram image: canvas of size nFrames × DISP_H (log-freq rows)
// ---------------------------------------------------------------------------

const DISP_H = 300;   // display rows (pixels tall) for the heatmap canvas
const MIN_HZ = 20;    // lowest displayed frequency (sub-bass; bins below ~43 Hz collapse to bin 1)

// ---------------------------------------------------------------------------
// Instrument harmonic profiles — [ [harmonicMultiplier, relativeAmplitude], ... ]
// Each profile is used by _applyHarmonicBrush to stamp a spectral pattern.
// 'drum' is handled separately (broadband Gaussian smear, no harmonic series).
// ---------------------------------------------------------------------------

const HARMONIC_PROFILES = {
    // Trumpet: weak fundamental, peaks at 3rd–4th harmonic, bright rolloff
    trumpet:   [[1,.50],[2,.80],[3,1.0],[4,.90],[5,.70],[6,.50],[7,.40],[8,.30],[9,.20],[10,.15],[11,.10],[12,.08]],
    // Piano: strong fundamental, clean decay, slight inharmonicity approximated
    piano:     [[1,1.0],[2,.50],[3,.35],[4,.20],[5,.15],[6,.10],[7,.08],[8,.06],[9,.04],[10,.03]],
    // Acoustic guitar: strong fundamental, body resonance, fast rolloff
    guitar:    [[1,1.0],[2,.70],[3,.50],[4,.30],[5,.20],[6,.12],[7,.08],[8,.05]],
    // Electric guitar (clean): brighter mid-harmonics
    'e-guitar':[[1,.70],[2,1.0],[3,.85],[4,.70],[5,.55],[6,.45],[7,.35],[8,.28],[9,.20],[10,.15],[11,.10],[12,.08]],
    // Bell/marimba: inharmonic free-bar partials (not integer multiples)
    bell:      [[1,1.0],[2.0,.40],[2.76,.70],[3.76,.50],[5.40,.30],[8.93,.15]],
    // Flute: near-pure fundamental, faint overtones
    flute:     [[1,1.0],[2,.20],[3,.06],[4,.02]],
    // Strings ensemble: dense harmonics with wider frequency spread (simulates ensemble width)
    strings:   [[1,.90],[2,.60],[3,.45],[4,.35],[5,.28],[6,.22],[7,.17],[8,.13],[9,.10],[10,.08],[11,.06],[12,.05]],
    // Vocal "aah": two formant peaks (F1 ~700 Hz, F2 ~1200 Hz) approximated as overtone coloring
    // (treated as drawn near those absolute bins regardless of cursor y — special-cased below)
    vocal:     [[1,.70],[2,.60],[3,.90],[4,.80],[5,.50],[6,.30],[7,.20],[8,.10]],
};

// Per-instrument temporal envelope as a function of dx = (frame - centerFrame) / frameRadius.
// dx < 0 = attack (left of note), dx > 0 = decay (right of note).
// Returns a gain multiplier in [0, 1].
const INSTRUMENT_ENVELOPES = {
    trumpet:   dx => dx < -0.15 ? Math.exp(-12*(dx+0.15)**2) : Math.exp(-1.2*dx**2),
    piano:     dx => dx < 0     ? Math.exp(-60*dx**2)         : Math.exp(-2.5*dx**2),
    guitar:    dx => dx < 0     ? Math.exp(-40*dx**2)         : Math.exp(-5*dx**2),
    'e-guitar':dx => dx < 0     ? Math.exp(-25*dx**2)         : Math.exp(-3*dx**2),
    bell:      dx => dx < 0     ? Math.exp(-50*dx**2)         : Math.exp(-1.0*dx**2),
    flute:     dx =>                                             Math.exp(-1.4*dx**2),
    strings:   dx => dx < -0.25 ? Math.exp(-8*(dx+0.25)**2)  : Math.exp(-0.7*dx**2),
    vocal:     dx =>                                             Math.exp(-1.5*dx**2),
    drum:      dx => dx < 0     ? Math.exp(-80*dx**2)         : Math.exp(-12*dx**2),
};

// Tools that use HARMONIC_PROFILES (not circle or erase)
const INSTRUMENT_TOOLS = ['trumpet','piano','guitar','e-guitar','drum','bell','flute','strings','vocal'];

// Display labels for every tool
const TOOL_LABELS = {
    erase: 'Erase', circle: '○',
    trumpet: 'Tpt', piano: 'Pno', guitar: 'Gtr', 'e-guitar': 'E.Gtr',
    drum: 'Drum', bell: 'Bell', flute: 'Flute', strings: 'Strs', vocal: 'Vocal',
};
const TOOL_ORDER = ['erase','circle','trumpet','piano','guitar','e-guitar','drum','bell','flute','strings','vocal'];

/** Build a row-to-bin lookup for the log-frequency display. */
function _makeRowBinMap(nBins, sampleRate) {
    const maxHz = sampleRate / 2;
    const map = new Int32Array(DISP_H);
    for (let row = 0; row < DISP_H; row++) {
        // row 0 = top = high freq; row DISP_H-1 = bottom = low freq
        const t = row / (DISP_H - 1);
        const hz = maxHz * Math.pow(MIN_HZ / maxHz, t);
        map[row] = Math.max(1, Math.min(nBins - 1, Math.round(hz * FFT_SIZE / sampleRate)));
    }
    return map;
}

/** Compute log(1+x) max across all frames for normalisation. */
function _logMax(magnitudes) {
    let mx = 1e-8;
    for (const mag of magnitudes) for (let k = 1; k < mag.length; k++) if (mag[k] > mx) mx = mag[k];
    return Math.log1p(mx);
}

/** Paint all columns of an ImageData from the current editMags. */
function _paintAllColumns(imgData, editMags, rowBinMap, logMx, scheme, gain) {
    scheme = scheme || 'viridis';
    gain   = gain   ?? 1;
    const nFrames = editMags.length;
    const pixels = imgData.data;
    for (let col = 0; col < nFrames; col++) {
        _paintColumn(pixels, col, nFrames, editMags[col], rowBinMap, logMx, scheme, gain);
    }
}

function _paintColumn(pixels, col, nFrames, mag, rowBinMap, logMx, scheme, gain) {
    scheme = scheme || 'viridis';
    gain   = gain   ?? 1;
    for (let row = 0; row < DISP_H; row++) {
        const bin = rowBinMap[row];
        const val = Math.min(1, (Math.log1p(mag[bin]) / logMx) * gain);
        const [r, g, b] = _applyColormap(val, scheme);
        const idx = (row * nFrames + col) * 4;
        pixels[idx] = r; pixels[idx + 1] = g; pixels[idx + 2] = b; pixels[idx + 3] = 255;
    }
}

// ---------------------------------------------------------------------------
// Editor state
// ---------------------------------------------------------------------------

// _state = {
//   pedalId, recIdx,
//   stft,            — { magnitudes (originals), phases, fftSize, hopSize, sampleRate, nFrames, nBins, originalLength }
//   editMags,        — Float32Array[] working copy of magnitudes
//   editPhases,      — Float32Array[] working copy of phases (instrument brushes write physically correct phases here)
//   rowBinMap,       — Int32Array[DISP_H]
//   logMx,           — number, log-normalisation constant (recomputed after apply)
//   offCanvas,       — HTMLCanvasElement nFrames × DISP_H
//   offCtx,          — 2D context of offCanvas
//   imgData,         — ImageData (live — putImageData writes it)
//   tool,            — 'erase' | 'draw'
//   brushSize,       — radius in display-canvas pixels
//   drawStrength,    — 0..1 magnitude fraction for draw tool
//   dragging,        — bool
//   viewStart,       — fraction [0,1] of nFrames at left edge of visible area
//   viewEnd,         — fraction [0,1] of nFrames at right edge of visible area
//   panelRect,       — screen rect of entire panel
//   spectRect,       — screen rect of heatmap within panel
//   btnRects,        — { toolBtns (keyed by tool name), plusBtn, minusBtn, resetBtn, closeBtn }
// }

let _state = null;
let _canvas = null;   // LittleJS main canvas, captured on first render
let _wheelHandler = null;

// ---------------------------------------------------------------------------
// Open / close
// ---------------------------------------------------------------------------

/**
 * Open the spectrogram editor for a recording.
 * @param {number} pedalId
 * @param {number} recIdx
 * @param {number} canvasWidth  — current screen width for centering
 * @param {number} canvasHeight — current screen height for centering
 */
export function openEditor(pedalId, recIdx, canvasWidth, canvasHeight) {
    const buf = pedalAudio.getAudioBuffer(pedalId);
    if (!buf) return; // no audio for this recording

    // Compute STFT (may take ~50-150ms for a 4s clip)
    const stft = _computeSTFT(buf);
    const editMags   = stft.magnitudes.map(m => new Float32Array(m)); // deep copy
    const editPhases = stft.phases.map(p => new Float32Array(p));     // deep copy
    const rowBinMap = _makeRowBinMap(stft.nBins, stft.sampleRate);
    const logMx = _logMax(editMags);

    // Build offscreen canvas
    const offCanvas = document.createElement('canvas');
    offCanvas.width = stft.nFrames;
    offCanvas.height = DISP_H;
    const offCtx = offCanvas.getContext('2d');
    const imgData = offCtx.createImageData(stft.nFrames, DISP_H);
    _paintAllColumns(imgData, editMags, rowBinMap, logMx);
    offCtx.putImageData(imgData, 0, 0);

    // Panel geometry (computed later in render; stash initial values)
    const pw = Math.min(900, canvasWidth - 40);
    const ph = Math.min(520, canvasHeight - 40);
    const px = Math.round((canvasWidth - pw) / 2);
    const py = Math.round((canvasHeight - ph) / 2);

    _state = {
        pedalId, recIdx,
        stft,
        editMags,
        editPhases,
        rowBinMap,
        logMx,
        offCanvas, offCtx, imgData,
        tool: 'erase',
        brushSize: 12,
        drawStrength: 0.5,
        dragging: false,
        viewStart: 0,
        viewEnd: 1,
        colorScheme: 'viridis',
        displayGain: 1.0,
        panelRect: { left: px, top: py, width: pw, height: ph },
        spectRect: null,
        btnRects: null
    };

    // Native wheel listener for zoom/pan (passive:false so we can preventDefault)
    _wheelHandler = _onWheel;
    document.addEventListener('wheel', _wheelHandler, { passive: false });
}

export function closeEditor() {
    if (_wheelHandler) {
        document.removeEventListener('wheel', _wheelHandler);
        _wheelHandler = null;
    }
    _state = null;
}
export function isOpen() { return _state !== null; }
export function getEditorRect() { return _state?.panelRect ?? null; }

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

const PAD = 10;
const HDR_H = 36;
const FOOT_H = 72;   // two rows: tool row + controls row
const BTN_H = 26;
const BTN_W = 60;
const BTN_SM = 26; // small square button (brush +/-)
const BTN_TOOL_W = 46; // tool selector buttons
const BTN_TOOL_H = 26;
const BTN_TOOL_GAP = 4;

function _computeLayout(panelRect) {
    const { left: pl, top: pt, width: pw, height: ph } = panelRect;

    // Spectrogram area (between header and footer)
    const spectLeft = pl + PAD + 36; // 36px for freq labels
    const spectTop = pt + HDR_H + PAD;
    const spectRight = pl + pw - PAD;
    const spectBottom = pt + ph - FOOT_H - PAD - 16; // 16 for time labels
    const spectRect = { left: spectLeft, top: spectTop, width: spectRight - spectLeft, height: spectBottom - spectTop };

    const footY = pt + ph - FOOT_H;

    // Row 1: tool selector buttons
    const toolRowY = footY + 4;
    const toolBtns = {};
    let bxT = pl + PAD;
    for (const tool of TOOL_ORDER) {
        toolBtns[tool] = { left: bxT, top: toolRowY, width: BTN_TOOL_W, height: BTN_TOOL_H };
        bxT += BTN_TOOL_W + BTN_TOOL_GAP;
    }

    // Row 2: brush size | colormap | gain | reset | close
    const ctrlRowY = footY + 4 + BTN_TOOL_H + 6;
    let bx = pl + PAD;
    const minusBtn    = { left: bx, top: ctrlRowY, width: BTN_SM, height: BTN_H }; bx += BTN_SM + 2;
    const plusBtn     = { left: bx, top: ctrlRowY, width: BTN_SM, height: BTN_H }; bx += BTN_SM + 20;
    const schemeBtn   = { left: bx, top: ctrlRowY, width: 72,     height: BTN_H }; bx += 72 + 16;
    const gainMinBtn  = { left: bx, top: ctrlRowY, width: BTN_SM, height: BTN_H }; bx += BTN_SM + 2;
    const gainPlusBtn = { left: bx, top: ctrlRowY, width: BTN_SM, height: BTN_H };

    let bxR = pl + pw - PAD;
    bxR -= BTN_W; const closeBtn = { left: bxR, top: ctrlRowY, width: BTN_W, height: BTN_H }; bxR -= 6;
    bxR -= BTN_W; const resetBtn = { left: bxR, top: ctrlRowY, width: BTN_W, height: BTN_H };

    return {
        spectRect,
        btnRects: { toolBtns, plusBtn, minusBtn, schemeBtn, gainMinBtn, gainPlusBtn, resetBtn, closeBtn }
    };
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/**
 * Draw the spectrogram editor panel onto ctx.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} canvasWidth
 * @param {number} canvasHeight
 * @param {number} totalTime  — for playhead overlay
 */
export function render(ctx, canvasWidth, canvasHeight, totalTime) {
    if (!_state) return;
    // Capture canvas reference for wheel-event coordinate mapping
    if (!_canvas && ctx?.canvas) _canvas = ctx.canvas;

    const { panelRect, stft, offCanvas, tool, brushSize } = _state;

    // Recompute layout every frame (panel may have moved / canvas resized)
    const layout = _computeLayout(panelRect);
    _state.spectRect = layout.spectRect;
    _state.btnRects = layout.btnRects;
    const { spectRect, btnRects } = layout;

    ctx.save();

    // Panel background
    ctx.fillStyle = 'rgba(18,18,28,0.97)';
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1.5;
    _roundRect(ctx, panelRect.left, panelRect.top, panelRect.width, panelRect.height, 8);
    ctx.fill(); ctx.stroke();

    // Header
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const zoomPct = Math.round(1 / (_state.viewEnd - _state.viewStart) * 100);
    ctx.fillText(
        `Spectrogram — Recording #${_state.recIdx + 1}  (${stft.sampleRate}Hz, ${(stft.originalLength / stft.sampleRate).toFixed(2)}s)` +
        (zoomPct !== 100 ? `  ${zoomPct}%` : ''),
        panelRect.left + PAD, panelRect.top + HDR_H / 2
    );
    // Close ×
    ctx.font = '18px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('×', panelRect.left + panelRect.width - PAD, panelRect.top + HDR_H / 2);

    // Spectrogram heatmap — draw only the visible slice of the offscreen canvas
    ctx.imageSmoothingEnabled = false;
    const srcX = Math.round(_state.viewStart * stft.nFrames);
    const srcW = Math.max(1, Math.round((_state.viewEnd - _state.viewStart) * stft.nFrames));
    ctx.drawImage(offCanvas, srcX, 0, srcW, DISP_H, spectRect.left, spectRect.top, spectRect.width, spectRect.height);

    // Frequency axis labels (left of spect)
    _drawFreqAxis(ctx, spectRect, stft.sampleRate);

    // Time axis labels (below spect) — show visible time range
    const totalDur = stft.originalLength / stft.sampleRate;
    const visStart = _state.viewStart * totalDur;
    const visEnd   = _state.viewEnd   * totalDur;
    _drawTimeAxis(ctx, spectRect, visStart, visEnd);

    // Playhead overlay — use audio hardware clock, only draw if in visible range
    if (typeof totalTime === 'number') {
        const loopDur = totalDur;
        const audioPhase = pedalAudio.getPhase(_state.pedalId);
        const phase = audioPhase != null ? audioPhase % loopDur : totalTime % Math.max(0.01, loopDur);
        const phaseFrac = phase / loopDur;
        if (phaseFrac >= _state.viewStart && phaseFrac <= _state.viewEnd) {
            const phX = spectRect.left + ((phaseFrac - _state.viewStart) / (_state.viewEnd - _state.viewStart)) * spectRect.width;
            ctx.strokeStyle = 'rgba(255,220,0,0.9)';
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(phX, spectRect.top); ctx.lineTo(phX, spectRect.top + spectRect.height); ctx.stroke();
        }
    }

    // Footer buttons
    _drawFooter(ctx, panelRect, btnRects, tool, brushSize);

    ctx.restore();
}

function _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

function _drawFreqAxis(ctx, spectRect, sampleRate) {
    const maxHz = sampleRate / 2;
    const ticks = [100, 250, 500, 1000, 2000, 4000, 8000, 16000].filter(h => h >= MIN_HZ && h <= maxHz);
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(200,200,200,0.7)';
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 0.5;
    for (const hz of ticks) {
        const t = Math.log(hz / maxHz) / Math.log(MIN_HZ / maxHz); // 0=high 1=low
        if (t < 0 || t > 1) continue;
        const y = spectRect.top + t * spectRect.height;
        ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, spectRect.left - 3, y);
        ctx.beginPath(); ctx.moveTo(spectRect.left, y); ctx.lineTo(spectRect.left + spectRect.width, y); ctx.stroke();
    }
}

function _drawTimeAxis(ctx, spectRect, visStart, visEnd) {
    const visDur = visEnd - visStart;
    const step = visDur <= 0.5 ? 0.05 : visDur <= 1 ? 0.1 : visDur <= 2 ? 0.25 : visDur <= 5 ? 0.5 : visDur <= 10 ? 1 : visDur <= 20 ? 2 : 5;
    ctx.font = '9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(200,200,200,0.7)';
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 0.5;
    // First tick at or after visStart aligned to step grid
    const tFirst = Math.ceil(visStart / step) * step;
    for (let t = tFirst; t <= visEnd + 1e-6; t += step) {
        const x = spectRect.left + ((t - visStart) / visDur) * spectRect.width;
        ctx.fillText(`${t.toFixed(t < 10 ? (step < 0.1 ? 2 : 1) : 0)}s`, x, spectRect.top + spectRect.height + 2);
        ctx.beginPath(); ctx.moveTo(x, spectRect.top); ctx.lineTo(x, spectRect.top + spectRect.height); ctx.stroke();
    }
}

function _drawFooter(ctx, panelRect, btnRects, tool, brushSize) {
    const { toolBtns, plusBtn, minusBtn, schemeBtn, gainMinBtn, gainPlusBtn, resetBtn, closeBtn } = btnRects;

    function _btn(rect, label, active, color, fontSize) {
        ctx.fillStyle = active ? (color || 'rgba(80,140,255,0.9)') : 'rgba(50,50,70,0.9)';
        ctx.strokeStyle = active ? 'rgba(150,200,255,0.9)' : 'rgba(120,120,160,0.6)';
        ctx.lineWidth = 1;
        _roundRect(ctx, rect.left, rect.top, rect.width, rect.height, 4);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.font = `${fontSize || 11}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, rect.left + rect.width / 2, rect.top + rect.height / 2);
    }

    // Row 1: tool buttons
    for (const t of TOOL_ORDER) {
        const isInstrument = INSTRUMENT_TOOLS.includes(t);
        const activeColor = t === 'erase' ? 'rgba(180,60,60,0.9)'
            : isInstrument ? 'rgba(60,160,80,0.9)'
            : 'rgba(80,140,255,0.9)';
        _btn(toolBtns[t], TOOL_LABELS[t], tool === t, activeColor);
    }

    // Row 2: brush size | colormap cycle | gain | reset | close
    _btn(minusBtn, '−', false);
    _btn(plusBtn,  '+', false);
    ctx.fillStyle = 'rgba(180,180,200,0.8)';
    ctx.font = '11px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(`sz:${brushSize}`, plusBtn.left + BTN_SM + 6, plusBtn.top + plusBtn.height / 2);

    // Colormap button — draw a small gradient swatch inside it
    const cs = _state?.colorScheme || 'viridis';
    _btn(schemeBtn, '', false, null);
    const swatchX = schemeBtn.left + 4, swatchY = schemeBtn.top + 5;
    const swatchW = 22, swatchH = schemeBtn.height - 10;
    const grad = ctx.createLinearGradient(swatchX, 0, swatchX + swatchW, 0);
    const stops = COLORMAPS[cs] || COLORMAPS.viridis;
    for (const [pos, [r, g, b]] of stops) grad.addColorStop(pos, `rgb(${r},${g},${b})`);
    ctx.fillStyle = grad;
    ctx.fillRect(swatchX, swatchY, swatchW, swatchH);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(cs, schemeBtn.left + swatchW + 8, schemeBtn.top + schemeBtn.height / 2);

    _btn(gainMinBtn,  '−', false);
    _btn(gainPlusBtn, '+', false);
    const gainVal = _state?.displayGain ?? 1;
    ctx.fillStyle = 'rgba(180,180,200,0.8)';
    ctx.font = '11px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(`gain:${gainVal.toFixed(1)}×`, gainPlusBtn.left + BTN_SM + 6, gainPlusBtn.top + gainPlusBtn.height / 2);

    _btn(resetBtn, 'Reset', false, 'rgba(120,60,40,0.9)');
    _btn(closeBtn, 'Close', false);
}

// ---------------------------------------------------------------------------
// Brush application
// ---------------------------------------------------------------------------

function _screenToCanvas(sx, sy) {
    // Map screen coords within spectRect to offCanvas coords, accounting for view zoom/pan
    const { spectRect, stft, viewStart, viewEnd } = _state;
    const fracX = (sx - spectRect.left) / spectRect.width;
    const cx = (viewStart + fracX * (viewEnd - viewStart)) * stft.nFrames;
    const cy = ((sy - spectRect.top) / spectRect.height) * DISP_H;
    return { cx, cy };
}

/** Convert a display row index (0=high freq, DISP_H-1=low freq) to Hz. */
function _rowToHz(row, sampleRate) {
    const maxHz = sampleRate / 2;
    const t = Math.max(0, Math.min(1, row / (DISP_H - 1)));
    return maxHz * Math.pow(MIN_HZ / maxHz, t);
}

/** Circle brush: erase or freeform draw within an elliptical region. */
function _applyCircleBrush(sx, sy) {
    const { spectRect, editMags, rowBinMap, logMx, offCtx, imgData, stft, tool, brushSize } = _state;
    if (!spectRect) return;
    if (sx < spectRect.left || sx > spectRect.left + spectRect.width ||
        sy < spectRect.top  || sy > spectRect.top  + spectRect.height) return;

    const { cx, cy } = _screenToCanvas(sx, sy);
    const nFrames = stft.nFrames;

    const visibleFrames = (_state.viewEnd - _state.viewStart) * nFrames;
    const rxCanvas = (brushSize / spectRect.width) * visibleFrames;
    const ryCanvas = (brushSize / spectRect.height) * DISP_H;

    const f0 = Math.max(0, Math.floor(cx - rxCanvas));
    const f1 = Math.min(nFrames - 1, Math.ceil(cx + rxCanvas));
    const row0 = Math.max(0, Math.floor(cy - ryCanvas));
    const row1 = Math.min(DISP_H - 1, Math.ceil(cy + ryCanvas));
    const drawMag = _state.drawStrength * (Math.exp(_state.logMx) - 1);

    for (let f = f0; f <= f1; f++) {
        let modified = false;
        const mag = editMags[f];
        for (let row = row0; row <= row1; row++) {
            const dx = (f - cx) / rxCanvas;
            const dy = (row - cy) / ryCanvas;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > 1) continue;
            const softness = Math.max(0, 1 - dist);
            const bin = rowBinMap[row];
            if (tool === 'erase') {
                mag[bin] = Math.max(0, mag[bin] - mag[bin] * softness);
            } else {
                mag[bin] = Math.min(drawMag * 2, mag[bin] + drawMag * softness * 0.4);
            }
            modified = true;
        }
        if (modified) _paintColumn(imgData.data, f, nFrames, mag, rowBinMap, logMx, _state.colorScheme, _state.displayGain);
    }
    if (f0 <= f1) offCtx.putImageData(imgData, 0, 0);
}

/**
 * Harmonic/instrument brush: stamps a spectral fingerprint of the chosen instrument.
 * Y position determines the fundamental frequency; brushSize controls time width.
 * Writes both magnitude AND phase so iSTFT reconstruction sounds clean and tonal.
 */
function _applyHarmonicBrush(sx, sy) {
    const { spectRect, editMags, editPhases, rowBinMap, logMx, offCtx, imgData, stft, tool, brushSize } = _state;
    if (!spectRect) return;
    if (sx < spectRect.left || sx > spectRect.left + spectRect.width ||
        sy < spectRect.top  || sy > spectRect.top  + spectRect.height) return;

    const { cx: centerFrame, cy: centerRow } = _screenToCanvas(sx, sy);
    const nFrames = stft.nFrames;
    const maxHz = stft.sampleRate / 2;
    const drawMag = _state.drawStrength * (Math.exp(_state.logMx) - 1);
    const TWO_PI = 2 * Math.PI;

    const visibleFrames = (_state.viewEnd - _state.viewStart) * nFrames;
    const frameRadius = Math.max(1, (brushSize / spectRect.width) * visibleFrames);
    const f0 = Math.max(0, Math.floor(centerFrame - frameRadius));
    const f1 = Math.min(nFrames - 1, Math.ceil(centerFrame + frameRadius));

    const fundamentalHz = _rowToHz(centerRow, stft.sampleRate);
    if (fundamentalHz <= 0) return;

    const envFn = INSTRUMENT_ENVELOPES[tool] || (dx => Math.exp(-1.5 * dx * dx));

    if (tool === 'drum') {
        // Drum: broadband Gaussian smear + sharp attack envelope
        const spreadOctaves = 2.2;
        for (let f = f0; f <= f1; f++) {
            const dx = (f - centerFrame) / frameRadius;
            const xFade = envFn(dx);
            const mag = editMags[f];
            for (let bin = 1; bin < stft.nBins; bin++) {
                const hz = bin * stft.sampleRate / FFT_SIZE;
                if (hz < 1) continue;
                const octaves = Math.log2(hz / fundamentalHz);
                const yFade = Math.exp(-0.5 * (octaves / spreadOctaves) ** 2);
                const add = drawMag * xFade * yFade * 0.5;
                if (add > 0.001) mag[bin] = Math.min(drawMag * 2, mag[bin] + add);
            }
            _paintColumn(imgData.data, f, nFrames, mag, rowBinMap, logMx, _state.colorScheme, _state.displayGain);
        }
    } else {
        const profile = HARMONIC_PROFILES[tool];
        if (!profile) return;

        // Strings get extra frequency spread to simulate ensemble width
        const binSpread = tool === 'strings' ? 2.5 : 1.0;

        for (let f = f0; f <= f1; f++) {
            const dx = (f - centerFrame) / frameRadius;
            const xFade = envFn(dx);
            if (xFade < 0.001) continue;
            const mag   = editMags[f];
            const phase = editPhases[f];

            for (const [mult, relAmp] of profile) {
                const hz = fundamentalHz * mult;
                if (hz > maxHz || hz < 1) continue;
                const centerBin = hz * FFT_SIZE / stft.sampleRate;

                // Physically correct phase: each harmonic is a pure sine advancing
                // at its frequency each hop. This makes iSTFT reconstruction tonal.
                const harmonicPhase = (TWO_PI * hz / stft.sampleRate * f * stft.hopSize) % TWO_PI;

                const binR = Math.ceil(binSpread * 3 + 1);
                const b0 = Math.max(1, Math.floor(centerBin - binR));
                const b1 = Math.min(stft.nBins - 1, Math.ceil(centerBin + binR));
                for (let b = b0; b <= b1; b++) {
                    const bFade = Math.exp(-0.5 * ((b - centerBin) / binSpread) ** 2);
                    const add = drawMag * xFade * relAmp * bFade * 0.7;
                    if (add < 0.001) continue;
                    const newMag = Math.min(drawMag * 2, mag[b] + add);
                    // Blend phase towards the harmonic phase weighted by how much we're adding
                    const blend = add / (newMag + 1e-9);
                    phase[b] = phase[b] * (1 - blend) + harmonicPhase * blend;
                    mag[b]   = newMag;
                }
            }
            _paintColumn(imgData.data, f, nFrames, mag, rowBinMap, logMx, _state.colorScheme, _state.displayGain);
        }
    }
    if (f0 <= f1) offCtx.putImageData(imgData, 0, 0);
}

/** Dispatch to the correct brush implementation. */
function _applyBrush(sx, sy) {
    const tool = _state?.tool;
    if (tool === 'erase' || tool === 'circle') {
        _applyCircleBrush(sx, sy);
    } else {
        _applyHarmonicBrush(sx, sy);
    }
}

// ---------------------------------------------------------------------------
// Zoom / pan helpers
// ---------------------------------------------------------------------------

/** Zoom around a screen X pivot (in spectRect space). factor > 1 = zoom in. */
function _applyZoom(factor, pivotScreenX) {
    if (!_state) return;
    const { spectRect } = _state;
    const pivotFrac = spectRect
        ? Math.max(0, Math.min(1, (pivotScreenX - spectRect.left) / spectRect.width))
        : 0.5;
    const span = _state.viewEnd - _state.viewStart;
    const minSpan = 4 / _state.stft.nFrames; // at least 4 frames visible
    const newSpan = Math.max(minSpan, Math.min(1.0, span / factor));
    const pivotAbs = _state.viewStart + pivotFrac * span;
    let newStart = pivotAbs - pivotFrac * newSpan;
    let newEnd = newStart + newSpan;
    if (newStart < 0) { newStart = 0; newEnd = newSpan; }
    if (newEnd > 1)   { newEnd = 1; newStart = 1 - newSpan; }
    _state.viewStart = newStart;
    _state.viewEnd   = newEnd;
}

/** Pan by deltaScreenX pixels (positive = scroll right = move view right). */
function _applyPan(deltaScreenX) {
    if (!_state?.spectRect) return;
    const span = _state.viewEnd - _state.viewStart;
    const deltaFrac = (deltaScreenX / _state.spectRect.width) * span;
    let newStart = _state.viewStart + deltaFrac;
    if (newStart < 0) newStart = 0;
    if (newStart + span > 1) newStart = 1 - span;
    _state.viewStart = newStart;
    _state.viewEnd   = newStart + span;
}

/** Native wheel handler — attached/detached with openEditor/closeEditor. */
function _onWheel(e) {
    if (!_state) return;
    const rect = _state.panelRect;
    if (!rect) return;

    // Convert clientX/Y to canvas pixels
    const cvs = _canvas || document.querySelector('canvas');
    if (!cvs) return;
    const cr = cvs.getBoundingClientRect();
    const sx = (e.clientX - cr.left) * (cvs.width  / cr.width);
    const sy = (e.clientY - cr.top)  * (cvs.height / cr.height);

    if (!_pointInRect(sx, sy, rect)) return;
    if (!_state.spectRect || !_pointInRect(sx, sy, _state.spectRect)) return;

    e.preventDefault();
    e.stopPropagation();

    if (e.ctrlKey) {
        // Trackpad pinch-to-zoom sends wheel+ctrlKey; also ctrl+scroll on mouse
        const factor = Math.exp(-e.deltaY * 0.01);
        _applyZoom(factor, sx);
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        // Horizontal swipe → pan
        _applyPan(e.deltaX);
    } else {
        // Vertical scroll → zoom (natural direction: scroll up = zoom in)
        const factor = Math.exp(-e.deltaY * 0.003);
        _applyZoom(factor, sx);
    }
}

/** Called from game.js touch pinch handler when the spectrogram is open. */
export function handlePinch(currentDist, prevDist, centerClientX) {
    if (!_state || prevDist <= 0 || currentDist <= 0) return;
    const factor = currentDist / prevDist;
    const cvs = _canvas || document.querySelector('canvas');
    const cr = cvs?.getBoundingClientRect();
    const sx = cr ? (centerClientX - cr.left) * (cvs.width / cr.width) : (_state.spectRect?.left ?? 0) + (_state.spectRect?.width ?? 0) / 2;
    _applyZoom(factor, sx);
}

// ---------------------------------------------------------------------------
// Input handling
// ---------------------------------------------------------------------------

/**
 * Returns true if the event was consumed.
 * @param {number} sx screen X
 * @param {number} sy screen Y
 */
export function handlePointerDown(sx, sy) {
    if (!_state) return false;
    const { panelRect, btnRects, spectRect } = _state;
    if (!panelRect) return false;

    // Check close button (header ×): quick rect
    const hx = panelRect.left + panelRect.width - PAD - 24;
    if (sx >= hx && sx <= panelRect.left + panelRect.width - PAD &&
        sy >= panelRect.top && sy <= panelRect.top + HDR_H) {
        closeEditor(); return true;
    }

    if (!_pointInRect(sx, sy, panelRect)) return false; // not in panel at all

    if (btnRects) {
        const { toolBtns, plusBtn, minusBtn, schemeBtn, gainMinBtn, gainPlusBtn, resetBtn, closeBtn } = btnRects;
        for (const t of TOOL_ORDER) {
            if (toolBtns[t] && _pointInRect(sx, sy, toolBtns[t])) { _state.tool = t; return true; }
        }
        if (_pointInRect(sx, sy, plusBtn))  { _state.brushSize = Math.min(80, _state.brushSize + 4); return true; }
        if (_pointInRect(sx, sy, minusBtn)) { _state.brushSize = Math.max(4, _state.brushSize - 4); return true; }
        if (_pointInRect(sx, sy, schemeBtn)) {
            const idx = COLORMAP_ORDER.indexOf(_state.colorScheme);
            _state.colorScheme = COLORMAP_ORDER[(idx + 1) % COLORMAP_ORDER.length];
            _repaintAll(); return true;
        }
        if (_pointInRect(sx, sy, gainPlusBtn)) {
            _state.displayGain = Math.min(8, parseFloat((_state.displayGain * 1.5).toFixed(1)));
            _repaintAll(); return true;
        }
        if (_pointInRect(sx, sy, gainMinBtn)) {
            _state.displayGain = Math.max(0.25, parseFloat((_state.displayGain / 1.5).toFixed(1)));
            _repaintAll(); return true;
        }
        if (_pointInRect(sx, sy, closeBtn)) { closeEditor(); return true; }
        if (_pointInRect(sx, sy, resetBtn)) { _resetEdit(); return true; }
    }

    // Brush in spectrogram area
    if (spectRect && _pointInRect(sx, sy, spectRect)) {
        _state.dragging = true;
        _applyBrush(sx, sy);
    }
    return true; // always consume clicks inside panel
}

export function handlePointerMove(sx, sy) {
    if (!_state) return false;
    if (_state.dragging) { _applyBrush(sx, sy); return true; }
    return _state.panelRect ? _pointInRect(sx, sy, _state.panelRect) : false;
}

export function handlePointerUp() {
    if (!_state) return;
    if (_state.dragging) {
        _state.dragging = false;
        _applyEdit(); // auto-apply after each brush stroke
    } else {
        _state.dragging = false;
    }
}

// ---------------------------------------------------------------------------
// Apply (iSTFT) and Reset
// ---------------------------------------------------------------------------

/** Redraw the full offCanvas with current colorScheme and displayGain. */
function _repaintAll() {
    if (!_state) return;
    const { offCtx, imgData, editMags, rowBinMap, logMx, colorScheme, displayGain, stft } = _state;
    _paintAllColumns(imgData, editMags, rowBinMap, logMx, colorScheme, displayGain);
    offCtx.putImageData(imgData, 0, 0);
}

function _applyEdit() {
    const { stft, editMags, editPhases, pedalId } = _state;
    // Reconstruct using edited mags and edited phases
    const savedMags   = stft.magnitudes;
    stft.magnitudes   = editMags;
    const newSamples  = _reconstructSamples(stft, editPhases);
    stft.magnitudes   = savedMags;

    const audioCtx = pedalAudio.getAudioContext();
    const newBuffer = audioCtx.createBuffer(1, newSamples.length, stft.sampleRate);
    newBuffer.copyToChannel(newSamples, 0);
    pedalAudio.replaceAudioBuffer(pedalId, newBuffer, stft.originalLength / stft.sampleRate);

    // Commit: make current edits the new baseline for future resets
    for (let f = 0; f < stft.nFrames; f++) {
        stft.magnitudes[f].set(editMags[f]);
        stft.phases[f].set(editPhases[f]);
    }
    _state.logMx = _logMax(editMags);
    _repaintAll();
}

function _resetEdit() {
    const { stft, editMags, editPhases } = _state;
    for (let f = 0; f < stft.nFrames; f++) {
        editMags[f].set(stft.magnitudes[f]);
        editPhases[f].set(stft.phases[f]);
    }
    _state.logMx = _logMax(editMags);
    _repaintAll();
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

function _pointInRect(x, y, r) {
    return x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
}
