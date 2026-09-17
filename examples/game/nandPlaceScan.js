/**
 * Live Project 01 Place scan: simulate each chip Place, record a zoomed-out
 * tracking clip (camera pans only to keep events on-screen), and drop it onto
 * a hierarchical slideshow (←/→ Place, ↓ clip). Extra times: PLACE_SCAN_EXTRA.
 * Recording uses the live world so frames actually capture; entering a Place
 * mid-scan aborts so the camera is not hijacked onto later clips.
 */
import * as LJS from '../../dist/littlejs.esm.js';
import { Slideshow, Slide, Hotspot, HotspotAction, openSlideshow } from './slideshowSystem.js';
import { objectRegistry } from './objectRegistry.js';
import { mouseRecorderSystem } from './mouseRecorderSystem.js';
import { musicTiming } from './musicTiming.js';
import {
    CHIP_SPECS, evalChip, PLACE_SCAN_EXTRA, busInValue,
    chipPlaceInputRows, placeValueEquals, NAND2TETRIS_LAYOUT_VERSION,
} from './nand2tetris.js';
import { MIMAS_CHIPS_LAYOUT_VERSION, mimasFnSpecs, evalMimasFn } from './mimasChips.js';
import { setPortEventSink } from './logicalObjects.js';
import { getEvalWorldCameraZoom, setEvalWorldCameraZoom } from './game.js';

const SCAN_CLIP_FPS = 8;
const SCAN_CLIP_MAX_S = 6;
const SCAN_CLIP_W = 640;
const clipCache = new Map();
const SLIDE_W = 1920;
const SLIDE_H = 1080;
const CAPTION_H = 72;

function waitFrames(n = 2) {
    return new Promise((resolve) => {
        let left = n;
        const tick = () => {
            if (--left <= 0) resolve();
            else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

function fmtVal(v) {
    if (v === undefined) return '—';
    if (Array.isArray(v)) return v.length > 8 ? `[${v.length}]` : `[${v.join('')}]`;
    return String(v);
}

function fmtMap(obj) {
    if (!obj) return '';
    return Object.entries(obj).map(([k, v]) => `${k}=${fmtVal(v)}`).join('  ');
}

function expectedFromSpec(spec) {
    try {
        if (typeof spec.eval === 'function') return spec.eval(spec.demo || {}) || {};
        return evalChip(spec.name, spec.demo) || {};
    } catch (_) {
        return {};
    }
}

function diagnosePlace(EW, spec, kind) {
    let expected = {};
    try { expected = spec ? expectedFromSpec(spec) : {}; } catch (_) {}
    const ctx = EW.getEvalWorldContext();
    const objs = objectRegistry.getAllRenderableObjects(ctx?.gameWorld) || [];
    const floor = [];
    const outs = {};
    for (const o of objs) {
        if (o.type === 'value' && o.pos && o.pos.y < 1.2) {
            floor.push({ value: o.value, x: +o.pos.x.toFixed(2), y: +o.pos.y.toFixed(2) });
        }
        if (o.type === 'out' && o.paramName) outs[o.paramName] = o.lastOutValue;
    }
    const issues = [];
    if (floor.length) {
        issues.push(`${floor.length} on floor (${floor.map((v) => fmtVal(v.value)).join(', ')})`);
    }
    if (kind === 'out-received' && spec) {
        for (const p of spec.outPorts) {
            if (outs[p] === undefined) issues.push(`out ${p} empty`);
            else if (expected[p] !== undefined && String(outs[p]) !== String(expected[p])) {
                issues.push(`out ${p}=${fmtVal(outs[p])} want ${fmtVal(expected[p])}`);
            }
        }
    }
    return { floor, outs, expected, issues };
}

function captionBackground(chipName, label, t, spec, diag) {
    const c = document.createElement('canvas');
    c.width = SLIDE_W;
    c.height = SLIDE_H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0b0d14';
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
    ctx.fillStyle = '#161924';
    ctx.fillRect(0, 0, SLIDE_W, CAPTION_H);
    const issue = diag.issues.length ? diag.issues.join(' · ') : 'ok';
    const ok = diag.issues.length === 0;
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${spec?.name || ''}  ·  ${label}  ·  t=${t.toFixed(2)}s`, 28, 32);
    ctx.font = '18px monospace';
    ctx.fillStyle = ok ? '#7d7' : '#f66';
    ctx.fillText(ok ? 'ok' : issue, 28, 58);
    ctx.fillStyle = '#8ad';
    ctx.textAlign = 'right';
    ctx.fillText(`demo ${fmtMap(spec?.demo)}  →  ${fmtMap(diag.expected)}`, SLIDE_W - 28, 32);
    if (fmtMap(diag.outs)) {
        ctx.fillStyle = '#aaa';
        ctx.fillText(`outs ${fmtMap(diag.outs)}`, SLIDE_W - 28, 58);
    }
    return c.toDataURL('image/png');
}

function makeCover(specs) {
    const extra = Object.keys(PLACE_SCAN_EXTRA).length
        ? `Extra snaps: ${JSON.stringify(PLACE_SCAN_EXTRA)}`
        : 'Add extra times in PLACE_SCAN_EXTRA, e.g. { DMux: [2.4] }.';
    const c = document.createElement('canvas');
    c.width = SLIDE_W;
    c.height = SLIDE_H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 64px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Project 01 — live Place scan', 960, 160);
    ctx.fillStyle = '#8ad';
    ctx.font = '28px monospace';
    ctx.fillText('←/→ Place    ↓ live clip    G outline', 960, 230);
    ctx.fillStyle = '#7d7';
    ctx.font = '24px monospace';
    ctx.fillText('One zoomed-out tracking video per Place. Camera pans only to keep events on-screen.', 960, 290);
    ctx.fillStyle = '#aaa';
    ctx.font = '22px monospace';
    ctx.fillText(extra, 960, 340);
    ctx.fillStyle = '#888';
    ctx.font = '20px monospace';
    ctx.fillText('Click a snapshot to select it — corners resize, sides crop, drag to move.', 960, 980);
    specs.forEach((s, i) => {
        const col = i % 4, row = Math.floor(i / 4);
        ctx.fillStyle = '#ccc';
        ctx.font = '26px monospace';
        ctx.fillText(s.name, 360 + col * 400, 480 + row * 56);
    });
    return c.toDataURL('image/png');
}

const MACHINE_TYPES = new Set(['in', 'out', 'module', 'function', 'nand', 'pyret-code']);

function measurePlaceBounds(EW) {
    const gw = EW.getEvalWorldContext()?.gameWorld;
    const objs = objectRegistry.getAllRenderableObjects(gw) || [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const o of objs) {
        if (!o.pos || !MACHINE_TYPES.has(o.type)) continue;
        const hx = (o.size?.x || 1) / 2;
        const hy = (o.size?.y || 1) / 2;
        minX = Math.min(minX, o.pos.x - hx);
        maxX = Math.max(maxX, o.pos.x + hx);
        minY = Math.min(minY, o.pos.y - hy);
        maxY = Math.max(maxY, o.pos.y + hy);
    }
    if (!Number.isFinite(minX)) return { minX: 8, maxX: 32, minY: 6, maxY: 24 };
    const pad = 3.2;
    return { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad };
}

function lerp(a, b, t) { return a + (b - a) * t; }

/** Fit the chip (not the ground walls) and set game zoom so the next frame doesn't overwrite it. */
function frameCameraOnPlace(EW) {
    const b = measurePlaceBounds(EW);
    const home = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    LJS.setCameraPos(LJS.vec2(home.x, home.y));
    const cs = LJS.mainCanvasSize || { x: 1280, y: 720 };
    const fit = Math.min(cs.x / Math.max(4, b.maxX - b.minX), cs.y / Math.max(4, b.maxY - b.minY));
    const homeScale = Math.max(12, Math.min(36, fit * 0.8));
    const base = (cs.y || 1080) * 48 / 1080;
    setEvalWorldCameraZoom(homeScale / Math.max(1e-6, base));
    if (typeof LJS.setCameraScale === 'function') LJS.setCameraScale(homeScale);
    return { home, homeScale, cs };
}

/** Stay zoomed out on the Place; pan only far enough that recent events stay on-screen. */
function createTrackingCam(EW) {
    const { home, homeScale, cs } = frameCameraOnPlace(EW);
    return {
        x: home.x,
        y: home.y,
        home,
        homeScale,
        foci: [],
        note(x, y) {
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            this.foci.push({ x, y, t: musicTiming.getTotalTime() });
        },
        apply() {
            const now = musicTiming.getTotalTime();
            this.foci = this.foci.filter((f) => now - f.t < 1.4);
            const viewW = cs.x / Math.max(8, this.homeScale);
            const viewH = cs.y / Math.max(8, this.homeScale);
            let tx = this.home.x, ty = this.home.y;
            if (this.foci.length) {
                const latest = this.foci[this.foci.length - 1];
                const marginX = viewW * 0.28, marginY = viewH * 0.28;
                const left = tx - viewW / 2 + marginX;
                const right = tx + viewW / 2 - marginX;
                const bot = ty - viewH / 2 + marginY;
                const top = ty + viewH / 2 - marginY;
                if (latest.x < left) tx -= (left - latest.x);
                if (latest.x > right) tx += (latest.x - right);
                if (latest.y < bot) ty -= (bot - latest.y);
                if (latest.y > top) ty += (latest.y - top);
            }
            this.x = lerp(this.x, tx, 0.18);
            this.y = lerp(this.y, ty, 0.18);
            LJS.setCameraPos(LJS.vec2(this.x, this.y));
            setEvalWorldCameraZoom(this.homeScale / Math.max(1e-6, (cs.y || 1080) * 48 / 1080));
            if (typeof LJS.setCameraScale === 'function') LJS.setCameraScale(this.homeScale);
        },
    };
}

function probeWorld(EW) {
    const gw = EW.getEvalWorldContext()?.gameWorld;
    const objs = objectRegistry.getAllRenderableObjects(gw) || [];
    const state = mouseRecorderSystem.getState();
    const held = state.replayMouseHeldStates || [];
    const cursors = (state.replayPositions || []).map((rp, i) => ({
        i, x: rp?.x ?? 0, y: rp?.y ?? 0, held: !!held[i],
    }));
    const values = [];
    for (const o of objs) {
        if (o.type === 'value' && o.pos) {
            values.push({ obj: o, v: o.value, x: o.pos.x, y: o.pos.y });
        }
    }
    return { t: musicTiming.getTotalTime(), cursors, values };
}

function diffProbe(prev, now) {
    const events = [];
    const t = now.t;
    for (const c of now.cursors) {
        const p = prev.cursors.find((x) => x.i === c.i);
        if (c.held && !p?.held) {
            events.push({ kind: 'poke-started', t, x: c.x, y: c.y, label: 'poke started' });
        }
    }
    for (const n of now.values) {
        if (n.y < 1.2) {
            const was = prev.values.find((x) => x.obj === n.obj);
            if (!was || was.y >= 1.2) {
                events.push({ kind: 'floor', t, x: n.x, y: n.y, label: `floor ${fmtVal(n.v)}` });
            }
        }
    }
    return events;
}

function placeClipOnSlide(slide, frames, fps) {
    if (!frames?.length) return Promise.resolve();
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const maxW = SLIDE_W * 0.94;
            const maxH = SLIDE_H - CAPTION_H - 16;
            const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
            const w = img.naturalWidth * scale;
            const h = img.naturalHeight * scale;
            const x = (SLIDE_W - w) / 2;
            const y = CAPTION_H + (maxH - h) / 2;
            const entry = slide.addClip(frames, x, y, w, h, fps);
            const first = entry?.images?.[0];
            if (first && !(first.complete && first.naturalWidth)) {
                first.onload = () => resolve();
                first.onerror = () => resolve();
                return;
            }
            resolve();
        };
        img.onerror = () => resolve();
        img.src = frames[0];
    });
}

async function recordPlaceClip(EW, spec, untilT, shouldAbort) {
    const cam = createTrackingCam(EW);
    cam.apply();
    await waitFrames(1);

    const frames = [];
    const events = [];
    const ctx = EW.getEvalWorldContext();
    const prevOnOutput = ctx?.onOutput;
    const note = (ev) => {
        events.push(ev);
        cam.note(ev.x, ev.y);
    };
    setPortEventSink((ev) => note({ ...ev, t: musicTiming.getTotalTime() }));
    if (ctx) {
        ctx.onOutput = (outObj, value) => {
            note({
                kind: 'out-received',
                t: musicTiming.getTotalTime(),
                x: outObj?.pos?.x ?? 0,
                y: outObj?.pos?.y ?? 0,
                label: `out ${outObj?.paramName || '?'}=${fmtVal(value)}`,
            });
            if (typeof prevOnOutput === 'function') prevOnOutput(outObj, value);
        };
    }

    const interval = 1 / SCAN_CLIP_FPS;
    let nextShot = musicTiming.getTotalTime();
    const capT = Math.min(untilT, SCAN_CLIP_MAX_S);
    const maxFrames = Math.ceil(SCAN_CLIP_FPS * SCAN_CLIP_MAX_S);

    try {
        while (musicTiming.getTotalTime() < capT && frames.length < maxFrames) {
            if (shouldAbort?.()) break;
            EW.fastForwardEvalWorld(Math.min(capT, nextShot), capT + 2);
            cam.apply();
            await waitFrames(1);
            if (shouldAbort?.()) break;
            const raw = EW.captureEvalWorldFrame({
                width: SCAN_CLIP_W,
                mime: 'image/jpeg',
                quality: 0.72,
            });
            if (raw) frames.push(raw);
            nextShot += interval;
        }
    } finally {
        setPortEventSink(null);
        if (ctx) ctx.onOutput = prevOnOutput;
    }

    const last = events[events.length - 1];
    const diag = diagnosePlace(EW, spec, last?.kind || 'overview');
    return { frames, fps: SCAN_CLIP_FPS, events, diag, t: musicTiming.getTotalTime() };
}

function preparePlace(EW, id) {
    if (!EW.enterPlace(id)) return null;
    const recs = mouseRecorderSystem.getState().allRecordings || [];
    for (const r of recs) {
        r.startTotalTime = 0;
        r.muted = false;
    }
    const loop = Math.max(4, ...recs.map((r) => r.loopDuration || 0));
    musicTiming.setBarDuration(loop);
    musicTiming.reset();
    frameCameraOnPlace(EW);
    EW.setEvalWorldCheckpoint();
    EW.instantReplay();
    return { recs, loop };
}

function liveObjects(EW) {
    return objectRegistry.getAllRenderableObjects(EW.getEvalWorldContext()?.gameWorld) || [];
}

/**
 * Run one Place's loopers + physics (not nested evalChip of this Place) and
 * return seated out-port values. Child modules may still evalChip internally.
 */
function recMaxT() {
    const recs = mouseRecorderSystem.getState().allRecordings || [];
    let maxT = 0;
    for (const r of recs) {
        for (const e of r.mouseEvents || []) maxT = Math.max(maxT, e.timestamp ?? 0);
        for (const e of r.spawnEvents || []) maxT = Math.max(maxT, e.timestamp ?? 0);
    }
    return maxT;
}

function applyChipInputs(EW, chipName, inputs) {
    for (const o of liveObjects(EW)) {
        if (o.type === 'in' && inputs[o.paramName] !== undefined) {
            o.inValue = busInValue(chipName, o.paramName, inputs[o.paramName]);
        }
        if (o.type === 'out') o.lastOutValue = undefined;
        if (o.inQueues) {
            for (const k of Object.keys(o.inQueues)) o.inQueues[k] = null;
        }
        if (o.outQueues) {
            for (const k of Object.keys(o.outQueues)) o.outQueues[k] = [];
        }
    }
}

function readChipResult(EW, spec, inputs, until, maxT) {
    const got = {};
    for (const o of liveObjects(EW)) {
        if (o.type === 'out' && o.paramName) got[o.paramName] = o.lastOutValue;
    }
    let expected = {};
    try { expected = evalChip(spec.name, inputs) || {}; } catch (_) {}
    const mismatches = [];
    for (const p of spec.outPorts) {
        if (!placeValueEquals(got[p], expected[p])) {
            mismatches.push(`${p}=${fmtVal(got[p])} want ${fmtVal(expected[p])}`);
        }
    }
    const seating = liveObjects(EW).filter((o) => o.type === 'module' || o.type === 'function').map((o) => ({
        name: o.label || o.moduleDef?.name,
        y: o.pos ? +o.pos.y.toFixed(1) : null,
        in: o.inQueues ? { ...o.inQueues } : null,
        eval: o._lastEval ? { in: o._lastEval.inputSet, out: o._lastEval.captured } : null,
    }));
    const floor = liveObjects(EW).filter((o) => o.type === 'value' && o.pos && o.pos.y < 1.2)
        .map((o) => ({ v: o.value, x: +o.pos.x.toFixed(1) }));
    const air = liveObjects(EW).filter((o) => o.type === 'value' && o.pos && o.pos.y >= 1.2)
        .map((o) => ({ v: o.value, x: +o.pos.x.toFixed(1), y: +o.pos.y.toFixed(1) }));
    return {
        ok: mismatches.length === 0, got, expected, mismatches, loop: until, maxT,
        seating, floor, air,
    };
}

/**
 * Run one Place's loopers + physics (not nested evalChip of this Place) and
 * return seated out-port values. Child modules may still evalChip internally.
 */
export function simulateChipPlace(EW, chipName, inputs) {
    const spec = CHIP_SPECS.find((s) => s.name === chipName);
    if (typeof EW.rebuildNandChipPlace === 'function') EW.rebuildNandChipPlace(chipName);
    const id = EW.findPlaceIdByName(chipName);
    if (!spec || !id || !preparePlace(EW, id)) {
        return { ok: false, error: `no Place for ${chipName}`, got: {}, expected: {} };
    }
    applyChipInputs(EW, chipName, inputs);
    const maxT = recMaxT();
    const until = Math.max(4, maxT + 0.7);
    EW.setEvalWorldCheckpoint();
    EW.instantReplay();
    EW.fastForwardEvalWorld(until, until + 2);
    return readChipResult(EW, spec, inputs, until, maxT);
}

/** Compare every chip Place's animated loop against evalChip for chipPlaceInputRows. */
export function simulateAllChipPlaces(EW, names) {
    const specs = names?.length
        ? CHIP_SPECS.filter((s) => names.includes(s.name))
        : CHIP_SPECS;
    const results = [];
    EW.setReplayGrabNearby(false);
    EW.setArrangementPanelOpen(false);
    EW.setEvalWorldChromeHidden(true);
    EW.setPaused(true);
    try {
        for (const spec of specs) {
            if (typeof EW.rebuildNandChipPlace === 'function') EW.rebuildNandChipPlace(spec.name);
            const id = EW.findPlaceIdByName(spec.name);
            if (!id || !preparePlace(EW, id)) {
                for (const inputs of chipPlaceInputRows(spec.name)) {
                    results.push({ name: spec.name, inputs, ok: false, error: `no Place for ${spec.name}`, got: {}, expected: {} });
                }
                continue;
            }
            EW.setEvalWorldCheckpoint();
            const maxT = recMaxT();
            const until = Math.max(4, maxT + 0.7);
            for (const inputs of chipPlaceInputRows(spec.name)) {
                if (typeof EW.restorePhysicsSnapshot === 'function') EW.restorePhysicsSnapshot();
                applyChipInputs(EW, spec.name, inputs);
                EW.setEvalWorldCheckpoint();
                EW.instantReplay();
                EW.fastForwardEvalWorld(until, until + 2);
                results.push({ name: spec.name, inputs, ...readChipResult(EW, spec, inputs, until, maxT) });
            }
        }
    } finally {
        EW.setEvalWorldChromeHidden(false);
    }
    return results;
}

function specCacheKey(spec) {
    const v = spec.kind === 'mimas' ? MIMAS_CHIPS_LAYOUT_VERSION : NAND2TETRIS_LAYOUT_VERSION;
    return `${spec.kind || 'nand'}:${spec.name}:${v}`;
}

export function mimasScanSpecs() {
    return mimasFnSpecs().map((s) => ({
        ...s,
        kind: 'mimas',
        eval: (i) => evalMimasFn(s.name, i),
    }));
}

function scanAbandoned(viewer) {
    return !!(viewer && (viewer.leftForPlace || viewer.container?.style?.display === 'none'));
}

function pendingCaption(spec) {
    return captionBackground(spec.name, 'live', 0, spec, {
        issues: [], floor: [], outs: {}, expected: expectedFromSpec(spec),
    });
}

export function addPendingScanSlides(slideshow, specs, findPlaceId) {
    for (const spec of specs) {
        const slide = new Slide(`${spec.name} · live`);
        slide.group = spec.name;
        slide.groupTitle = spec.name;
        slide.scanSpec = spec;
        slide.setBackground(pendingCaption(spec));
        const id = findPlaceId?.(spec.name);
        if (id) slide.addHotspot(new Hotspot(20, 4, 640, 64, HotspotAction.place(id)));
        slideshow.addSlide(slide);
    }
}

export async function fillPlaceScanSlide(slide, viewer, spec) {
    if (!slide || slide.scanReady || slide.scanBusy) return;
    const spec0 = spec || slide.scanSpec;
    if (!spec0) return;
    slide.scanBusy = true;
    const EW = await import('./evalWorld.js');
    await EW.whenWorldReady();
    const key = specCacheKey(spec0);
    const cached = clipCache.get(key);
    const applyClip = async (clip, id) => {
        slide.scanDiag = clip.diag;
        slide.setBackground(captionBackground(spec0.name, 'live', clip.t, spec0, clip.diag));
        slide.clips = [];
        await placeClipOnSlide(slide, clip.frames, clip.fps);
        if (id && !(slide.hotspots || []).length) {
            slide.addHotspot(new Hotspot(20, 4, 640, 64, HotspotAction.place(id)));
        }
        slide.scanReady = true;
        if (viewer?.active && !scanAbandoned(viewer)) {
            viewer.render();
            viewer.refreshOutline();
        }
    };
    if (cached?.frames?.length) {
        await applyClip(cached, EW.findPlaceIdByName(spec0.name));
        slide.scanBusy = false;
        return;
    }

    const prevCam = LJS.cameraPos ? LJS.vec2(LJS.cameraPos.x, LJS.cameraPos.y) : LJS.vec2(20, 16);
    const prevScale = LJS.cameraScale;
    const prevZoom = getEvalWorldCameraZoom();
    const prevArr = EW.isArrangementPanelOpen();
    const wasPaused = EW.isPaused();
    const prevWatermark = LJS.debugWatermark;
    EW.setArrangementPanelOpen(false);
    EW.setReplayGrabNearby(false);
    EW.setEvalWorldChromeHidden(true);
    EW.setPaused(true);
    if (typeof LJS.setDebugWatermark === 'function') LJS.setDebugWatermark(false);

    try {
        if (spec0.kind !== 'mimas' && typeof EW.rebuildNandChipPlace === 'function') {
            EW.rebuildNandChipPlace(spec0.name);
        }
        const id = EW.findPlaceIdByName(spec0.name);
        if (!id || !preparePlace(EW, id) || scanAbandoned(viewer)) return;
        slide.setBackground(captionBackground(spec0.name, 'recording', 0, spec0, {
            issues: ['recording this Place…'], floor: [], outs: {}, expected: expectedFromSpec(spec0),
        }));
        if (viewer?.active) viewer.render();
        const recs = mouseRecorderSystem.getState().allRecordings || [];
        const until = Math.max(4, ...recs.map((r) => r.loopDuration || 0));
        const clip = await recordPlaceClip(EW, spec0, until, () => scanAbandoned(viewer));
        if (scanAbandoned(viewer)) return;
        if (clip.frames?.length) clipCache.set(key, clip);
        await applyClip(clip, id);
    } finally {
        setPortEventSink(null);
        EW.setEvalWorldChromeHidden(false);
        EW.setArrangementPanelOpen(prevArr);
        if (typeof LJS.setDebugWatermark === 'function') LJS.setDebugWatermark(prevWatermark);
        if (scanAbandoned(viewer)) EW.setPaused(false);
        else {
            EW.setPaused(wasPaused);
            LJS.setCameraPos(prevCam);
            if (typeof LJS.setCameraScale === 'function' && prevScale) LJS.setCameraScale(prevScale);
            setEvalWorldCameraZoom(prevZoom);
        }
        slide.scanBusy = false;
    }
}

export function attachLazyPlaceClips(viewer) {
    const prev = viewer.onSlideShown;
    viewer.onSlideShown = async (slide, v) => {
        if (typeof prev === 'function') await prev(slide, v);
        if (slide?.scanSpec && !slide.scanReady) await fillPlaceScanSlide(slide, v, slide.scanSpec);
    };
}

/** Simulate each chip Place and append live-clip slides (same `slide.group` as the Place). */
export async function appendPlaceScanSlides(slideshow, viewer, specs) {
    const EW = await import('./evalWorld.js');
    await EW.whenWorldReady();
    addPendingScanSlides(slideshow, specs, (name) => EW.findPlaceIdByName(name));
    for (const slide of slideshow.slides) {
        if (!slide.scanSpec || slide.scanReady) continue;
        if (!viewer?.active || scanAbandoned(viewer)) break;
        await fillPlaceScanSlide(slide, viewer, slide.scanSpec);
    }
}

export async function openNandPlaceScanSlideshow(opts = {}) {
    const only = opts.only;
    const specs = only?.length ? CHIP_SPECS.filter((s) => only.includes(s.name)) : CHIP_SPECS;
    const EW = await import('./evalWorld.js');
    await EW.whenWorldReady();

    const slideshow = new Slideshow('Project 01 — live Place scan');
    slideshow.ephemeral = true;
    slideshow.editMode = false;

    const cover = new Slide('Scan');
    cover.group = 'cover';
    cover.groupTitle = 'Scan';
    cover.setBackground(makeCover(specs));
    slideshow.addSlide(cover);
    addPendingScanSlides(slideshow, specs, (name) => EW.findPlaceIdByName(name));

    const viewer = await openSlideshow(slideshow);
    attachLazyPlaceClips(viewer);
    if (opts.preload) {
        for (const slide of slideshow.slides) {
            if (!slide.scanSpec || slide.scanReady) continue;
            if (!viewer?.active || scanAbandoned(viewer)) break;
            await fillPlaceScanSlide(slide, viewer, slide.scanSpec);
        }
    }
    return viewer;
}
