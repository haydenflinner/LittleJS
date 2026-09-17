/**
 * Slideshow System - HyperCard-style interactive presentations
 *
 * Features:
 * - Paste images as slides
 * - Define rectangular hotspots
 * - Link to Pyret code, tables, programs, other slides
 * - Live data integration (slides update with game state)
 * - Edit mode vs Present mode
 * - Drawing tools for sketching on slides
 */

import * as LJS from '../../dist/littlejs.esm.js';
import { DrawingTools, createDrawingToolbar } from './slideshowDrawing.js';
import { AutosaveThrottle } from './autosaveThrottle.js';
const { vec2, rgb } = LJS;

// UI components (loaded dynamically to avoid circular dependencies)
let HotspotCreationModal, ActionExecutor;

async function loadUI() {
    if (!HotspotCreationModal) {
        const module = await import('./slideshowUI.js');
        HotspotCreationModal = module.HotspotCreationModal;
        ActionExecutor = module.ActionExecutor;
    }
}

// Leading-edge-with-trailing-coalesce throttle window for slideshow autosave — same value and
// same shape as evalWorld.js's World autosave (see _scheduleAutosave() there for the rationale).
const SLIDESHOW_AUTOSAVE_THROTTLE_MS = 1000;

// ── IndexedDB persistence ───────────────────────────────────────────────────
// Slides can carry multiple full-canvas PNG layers now, which blows past localStorage's
// ~5-10MB per-origin quota fast. IndexedDB has no such practical ceiling.
const SLIDESHOW_DB_NAME = 'evalworld_slideshows_v1';
const SLIDESHOW_STORE = 'slideshows';
let _slideshowDbPromise = null;

function _openSlideshowDB() {
    if (!_slideshowDbPromise) {
        _slideshowDbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(SLIDESHOW_DB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(SLIDESHOW_STORE)) {
                    req.result.createObjectStore(SLIDESHOW_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    return _slideshowDbPromise;
}

async function _idbGet(title) {
    const db = await _openSlideshowDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(SLIDESHOW_STORE, 'readonly').objectStore(SLIDESHOW_STORE).get(title);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
    });
}

async function _idbPut(title, data) {
    const db = await _openSlideshowDB();
    return new Promise((resolve, reject) => {
        const req = db.transaction(SLIDESHOW_STORE, 'readwrite').objectStore(SLIDESHOW_STORE).put(data, title);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

// pdf.js 4.7.76 (loaded dynamically — only needed if the user actually inserts a PDF)
let pdfjsLib = null;

async function loadPdfJs() {
    if (!pdfjsLib) {
        pdfjsLib = await import('./vendor/pdfjs/pdf.min.mjs');
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    }
    return pdfjsLib;
}

/**
 * Rasterize a PDF into placed slide images (same layout as Insert PDF).
 * @returns {{ firstIndex: number, pageCount: number }}
 */
export async function appendPdfPages(slideshow, arrayBuffer, baseName, canvasW = 1920, canvasH = 1080) {
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
    const firstIndex = slideshow.slides.length;
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        const viewport = page.getViewport({ scale: 2 });
        const renderCanvas = document.createElement('canvas');
        renderCanvas.width = viewport.width;
        renderCanvas.height = viewport.height;
        await page.render({ canvasContext: renderCanvas.getContext('2d'), viewport }).promise;
        const dataUrl = renderCanvas.toDataURL('image/png');
        const slide = new Slide(`${baseName} — p${pageNum}`);
        slideshow.addSlide(slide);
        const displayHeight = canvasH * 0.8;
        const displayWidth = displayHeight * (viewport.width / viewport.height);
        const x = canvasW * 0.04;
        const y = (canvasH - displayHeight) / 2;
        slide.addImage(dataUrl, x, y, displayWidth, displayHeight);
    }
    return { firstIndex, pageCount: pdf.numPages };
}

// ============================================================================
// SLIDESHOW
// ============================================================================

export class Slideshow {
    constructor(title = "Untitled Presentation") {
        this.title = title;
        this.slides = [];
        this.currentSlideIndex = 0;
        this.editMode = true; // Start in edit mode
        /** When true, the deck is a live view of /assets (not saved to IndexedDB). */
        this.ephemeral = false;
        // Called by every mutator below (and propagated to each Slide) so anything that
        // changes persisted state schedules an autosave by construction — set by whoever
        // takes ownership of this deck (see SlideshowViewer's constructor), not by the
        // caller of each individual mutator.
        this._onDirty = () => {};
    }

    addSlide(slide) {
        slide._onDirty = this._onDirty;
        this.slides.push(slide);
        this._onDirty();
        return this.slides.length - 1; // Return index
    }

    removeSlide(index) {
        this.slides.splice(index, 1);
        if (this.currentSlideIndex >= this.slides.length) {
            this.currentSlideIndex = Math.max(0, this.slides.length - 1);
        }
        this._onDirty();
    }

    nextSlide() {
        if (this.currentSlideIndex < this.slides.length - 1) {
            this.currentSlideIndex++;
            return true;
        }
        return false;
    }

    prevSlide() {
        if (this.currentSlideIndex > 0) {
            this.currentSlideIndex--;
            return true;
        }
        return false;
    }

    getCurrentSlide() {
        return this.slides[this.currentSlideIndex];
    }

    /** Columns of the deck: each `slide.group` is a column, ungrouped slides are their own column. */
    groups() {
        const out = [];
        const byKey = new Map();
        for (let i = 0; i < this.slides.length; i++) {
            const s = this.slides[i];
            const key = s.group != null && s.group !== '' ? String(s.group) : `__slide-${i}`;
            if (!byKey.has(key)) {
                const g = { key, title: s.groupTitle || s.group || s.title, indices: [] };
                byKey.set(key, g);
                out.push(g);
            }
            byKey.get(key).indices.push(i);
        }
        return out;
    }

    nextGroup() {
        const gs = this.groups();
        const gi = gs.findIndex(g => g.indices.includes(this.currentSlideIndex));
        if (gi >= 0 && gi < gs.length - 1) {
            this.currentSlideIndex = gs[gi + 1].indices[0];
            return true;
        }
        return false;
    }

    prevGroup() {
        const gs = this.groups();
        const gi = gs.findIndex(g => g.indices.includes(this.currentSlideIndex));
        if (gi > 0) {
            this.currentSlideIndex = gs[gi - 1].indices[0];
            return true;
        }
        return false;
    }

    nextInGroup() {
        const gs = this.groups();
        const g = gs.find(gr => gr.indices.includes(this.currentSlideIndex));
        if (!g) return this.nextSlide();
        const k = g.indices.indexOf(this.currentSlideIndex);
        if (k >= 0 && k < g.indices.length - 1) {
            this.currentSlideIndex = g.indices[k + 1];
            return true;
        }
        return false;
    }

    prevInGroup() {
        const gs = this.groups();
        const g = gs.find(gr => gr.indices.includes(this.currentSlideIndex));
        if (!g) return this.prevSlide();
        const k = g.indices.indexOf(this.currentSlideIndex);
        if (k > 0) {
            this.currentSlideIndex = g.indices[k - 1];
            return true;
        }
        return false;
    }

    toggleEditMode() {
        this.editMode = !this.editMode;
    }

    async save() {
        const data = {
            title: this.title,
            slides: this.slides.map(s => s.toJSON())
        };
        await _idbPut(this.title, data);
        return data;
    }

    static async load(title) {
        let data = await _idbGet(title);
        if (!data) {
            // One-time migration path for decks saved before the IndexedDB switchover.
            const legacyKey = `slideshow_${title}`;
            const legacyRaw = localStorage.getItem(legacyKey);
            if (!legacyRaw) return null;
            data = JSON.parse(legacyRaw);
            await _idbPut(title, data);
            localStorage.removeItem(legacyKey);
        }

        const slideshow = new Slideshow(data.title);
        data.slides.forEach(slideData => {
            const slide = Slide.fromJSON(slideData);
            slideshow.addSlide(slide);
        });
        return slideshow;
    }
}

// ============================================================================
// SLIDE
// ============================================================================

export class Slide {
    constructor(title = "Untitled Slide") {
        this.title = title;
        this.backgroundImage = null; // Image object or URL
        this.backgroundImageLoaded = false;
        this.hotspots = [];
        this.audioUrl = null;
        this.transcript = "";
        this.drawingData = null; // Legacy single-flat-canvas drawing (data URL) — kept only so old saves still load; new saves use drawingLayers.
        this.drawingLayers = null; // PaintLayerStack.toJSON() shape: { activeLayerIndex, layers: [{name, visible, opacity, dataUrl}] }
        this.images = []; // Placed images: { id, src, image, imageLoaded, x, y, width, height, crop? }
        this.clips = []; // Looping camera clips: { id, frames, fps, x, y, width, height, images }
        this.group = null; // hierarchical key (e.g. Place name); null = its own group
        this.groupTitle = null;
        // Set by Slideshow.addSlide() when this slide joins a deck — see Slideshow._onDirty.
        this._onDirty = () => {};
    }

    setBackground(imageUrlOrData) {
        if (typeof imageUrlOrData === 'string') {
            // URL
            this.backgroundImage = new Image();
            this.backgroundImage.onload = () => {
                this.backgroundImageLoaded = true;
            };
            this.backgroundImage.src = imageUrlOrData;
        } else {
            // Already an Image object
            this.backgroundImage = imageUrlOrData;
            this.backgroundImageLoaded = true;
        }
        this._onDirty();
    }

    /** Place a new image at (x, y) with the given size (slide-space coordinates, same space as hotspots). */
    addImage(src, x, y, width, height, crop = null) {
        const entry = {
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            src, x, y, width, height,
            crop: crop ? { ...crop } : null,
            image: new Image(),
            imageLoaded: false,
        };
        entry.image.onload = () => {
            entry.imageLoaded = true;
            if (!entry.crop) ensureImageCrop(entry);
        };
        entry.image.src = src;
        this.images.push(entry);
        this._onDirty();
        return entry;
    }

    removeImage(id) {
        this.images = this.images.filter(img => img.id !== id);
        this._onDirty();
    }

    /** Reposition/resize/crop a placed image — the single sanctioned way to change one after placement. */
    moveImage(id, x, y, width, height, crop = undefined) {
        const entry = this.images.find(img => img.id === id);
        if (!entry) return;
        entry.x = x; entry.y = y; entry.width = width; entry.height = height;
        if (crop) entry.crop = { ...crop };
        this._onDirty();
    }

    findImageAt(x, y) {
        // Reverse order so the most recently placed (drawn on top) wins.
        for (let i = this.images.length - 1; i >= 0; i--) {
            const img = this.images[i];
            if (x >= img.x && x <= img.x + img.width && y >= img.y && y <= img.y + img.height) return img;
        }
        return null;
    }

    /** Insert a looping camera clip (array of tiny data-URL frames) onto the slide. */
    addClip(frames, x, y, width, height, fps = 8) {
        const images = (frames || []).map((src) => {
            const image = new Image();
            image.src = src;
            return image;
        });
        const entry = {
            id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            frames: (frames || []).slice(),
            fps: fps || 8,
            x, y, width, height,
            images,
        };
        this.clips.push(entry);
        this._onDirty();
        return entry;
    }

    removeClip(id) {
        this.clips = this.clips.filter(c => c.id !== id);
        this._onDirty();
    }

    addHotspot(hotspot) {
        this.hotspots.push(hotspot);
        this._onDirty();
    }

    removeHotspot(index) {
        this.hotspots.splice(index, 1);
        this._onDirty();
    }

    findHotspot(x, y) {
        // Check in reverse order (top hotspot wins)
        for (let i = this.hotspots.length - 1; i >= 0; i--) {
            const hotspot = this.hotspots[i];
            if (hotspot.contains(x, y)) {
                return hotspot;
            }
        }
        return null;
    }

    toJSON() {
        return {
            title: this.title,
            backgroundImage: this.backgroundImage ? this.backgroundImage.src : null,
            hotspots: this.hotspots.map(h => h.toJSON()),
            audioUrl: this.audioUrl,
            transcript: this.transcript,
            drawingData: this.drawingData, // legacy fallback, kept only until this slide gets drawingLayers
            drawingLayers: this.drawingLayers,
            images: this.images.map(img => ({
                id: img.id, src: img.src, x: img.x, y: img.y, width: img.width, height: img.height,
                crop: img.crop ? { ...img.crop } : null,
            })),
            clips: this.clips.map(c => ({ id: c.id, frames: c.frames, fps: c.fps, x: c.x, y: c.y, width: c.width, height: c.height })),
            group: this.group,
            groupTitle: this.groupTitle,
        };
    }

    static fromJSON(data) {
        const slide = new Slide(data.title);
        if (data.backgroundImage) {
            slide.setBackground(data.backgroundImage);
        }
        data.hotspots.forEach(hotspotData => {
            slide.addHotspot(Hotspot.fromJSON(hotspotData));
        });
        slide.audioUrl = data.audioUrl;
        slide.transcript = data.transcript;
        slide.drawingData = data.drawingData || null;
        slide.drawingLayers = data.drawingLayers || null;
        slide.group = data.group ?? null;
        slide.groupTitle = data.groupTitle ?? null;
        (data.images || []).forEach(imgData => {
            const entry = slide.addImage(imgData.src, imgData.x, imgData.y, imgData.width, imgData.height, imgData.crop || null);
            entry.id = imgData.id; // preserve original id rather than the freshly-generated one
        });
        (data.clips || []).forEach(clipData => {
            const entry = slide.addClip(clipData.frames || [], clipData.x, clipData.y, clipData.width, clipData.height, clipData.fps);
            entry.id = clipData.id;
        });
        return slide;
    }
}

// ============================================================================
// HOTSPOT
// ============================================================================

export class Hotspot {
    constructor(x, y, width, height, action) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.action = action;
    }

    contains(x, y) {
        return x >= this.x && x <= this.x + this.width &&
               y >= this.y && y <= this.y + this.height;
    }

    toJSON() {
        return {
            x: this.x,
            y: this.y,
            width: this.width,
            height: this.height,
            action: this.action
        };
    }

    static fromJSON(data) {
        return new Hotspot(
            data.x,
            data.y,
            data.width,
            data.height,
            data.action
        );
    }
}

// ============================================================================
// HOTSPOT ACTIONS
// ============================================================================

export const HotspotActionType = {
    CODE: 'code',           // Open Pyret code editor
    TABLE: 'table',         // Show table view
    PROGRAM: 'program',     // Run Pyret program
    SLIDE: 'slide',         // Navigate to slide
    AUDIO: 'audio',         // Play audio
    LIVE_DATA: 'live-data', // Show live data from elsewhere
    PLACE: 'place'          // Enter a live physics Place in the eval-world
};

export class HotspotAction {
    static code(pyretCode) {
        return {
            type: HotspotActionType.CODE,
            code: pyretCode
        };
    }

    static table(tableCode) {
        return {
            type: HotspotActionType.TABLE,
            code: tableCode
        };
    }

    static program(programPath) {
        return {
            type: HotspotActionType.PROGRAM,
            program: programPath
        };
    }

    static slide(slideIndex) {
        return {
            type: HotspotActionType.SLIDE,
            slideIndex: slideIndex
        };
    }

    static audio(audioUrl, transcript = "") {
        return {
            type: HotspotActionType.AUDIO,
            audioUrl: audioUrl,
            transcript: transcript
        };
    }

    static liveData(dataPath) {
        return {
            type: HotspotActionType.LIVE_DATA,
            dataPath: dataPath
        };
    }

    static place(levelId) {
        return {
            type: HotspotActionType.PLACE,
            levelId: levelId
        };
    }
}

// ============================================================================
// SLIDESHOW VIEWER (Renders and manages slideshow UI)
// ============================================================================

/** Size (canvas px) of a placed image's drag handles, shown when the image is selected. */
const IMAGE_HANDLE_SIZE = 16;
const IMAGE_RESIZE_HANDLE_SIZE = IMAGE_HANDLE_SIZE; // kept: PDF/resize code and tests refer to this name

const IMAGE_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const IMAGE_CORNERS = new Set(['nw', 'ne', 'se', 'sw']);

function nativeImageSize(entry) {
    const iw = entry.image?.naturalWidth || entry.image?.width || entry.width || 1;
    const ih = entry.image?.naturalHeight || entry.image?.height || entry.height || 1;
    return { iw, ih };
}

function ensureImageCrop(entry) {
    if (entry.crop && entry.crop.sw > 0 && entry.crop.sh > 0) return entry.crop;
    const { iw, ih } = nativeImageSize(entry);
    entry.crop = { sx: 0, sy: 0, sw: iw, sh: ih };
    return entry.crop;
}

function drawContainedImage(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    const scale = Math.min(w / iw, h / ih);
    const dw = iw * scale, dh = ih * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawPlacedImage(ctx, entry) {
    if (!entry.imageLoaded && !(entry.image && entry.image.complete && entry.image.naturalWidth)) return;
    const crop = ensureImageCrop(entry);
    ctx.drawImage(
        entry.image,
        crop.sx, crop.sy, crop.sw, crop.sh,
        entry.x, entry.y, entry.width, entry.height,
    );
}

function imageHandleRects(entry) {
    const hs = IMAGE_HANDLE_SIZE;
    const x = entry.x, y = entry.y, w = entry.width, h = entry.height;
    return {
        nw: { x: x - hs / 2, y: y - hs / 2, w: hs, h: hs },
        n:  { x: x + w / 2 - hs / 2, y: y - hs / 2, w: hs, h: hs },
        ne: { x: x + w - hs / 2, y: y - hs / 2, w: hs, h: hs },
        e:  { x: x + w - hs / 2, y: y + h / 2 - hs / 2, w: hs, h: hs },
        se: { x: x + w - hs / 2, y: y + h - hs / 2, w: hs, h: hs },
        s:  { x: x + w / 2 - hs / 2, y: y + h - hs / 2, w: hs, h: hs },
        sw: { x: x - hs / 2, y: y + h - hs / 2, w: hs, h: hs },
        w:  { x: x - hs / 2, y: y + h / 2 - hs / 2, w: hs, h: hs },
    };
}

function hitImageHandle(entry, px, py) {
    const rects = imageHandleRects(entry);
    for (const name of IMAGE_HANDLES) {
        const r = rects[name];
        if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return name;
    }
    return null;
}

function cursorForImageHandle(handle) {
    if (!handle) return 'move';
    if (handle === 'n' || handle === 's') return 'ns-resize';
    if (handle === 'e' || handle === 'w') return 'ew-resize';
    if (handle === 'nw' || handle === 'se') return 'nwse-resize';
    return 'nesw-resize';
}

function applyImageCornerResize(entry, handle, orig, dx, dy) {
    const aspect = orig.w / Math.max(1e-6, orig.h);
    let w = orig.w, h = orig.h, x = orig.x, y = orig.y;
    if (handle.includes('e')) w = orig.w + dx;
    if (handle.includes('w')) w = orig.w - dx;
    if (handle.includes('s')) h = orig.h + dy;
    if (handle.includes('n')) h = orig.h - dy;
    w = Math.max(24, w);
    h = w / aspect;
    if (handle.includes('w')) x = orig.x + orig.w - w;
    if (handle.includes('n')) y = orig.y + orig.h - h;
    entry.x = x;
    entry.y = y;
    entry.width = w;
    entry.height = h;
}

function applyImageSideCrop(entry, handle, orig, dx, dy) {
    const { iw, ih } = nativeImageSize(entry);
    const crop = { ...orig.crop };
    const scaleX = orig.w / Math.max(1e-6, crop.sw);
    const scaleY = orig.h / Math.max(1e-6, crop.sh);
    let x = orig.x, y = orig.y, w = orig.w, h = orig.h;
    if (handle === 'e') {
        const newW = Math.max(24, orig.w + dx);
        crop.sw = Math.max(1, Math.min(iw - crop.sx, newW / scaleX));
        w = crop.sw * scaleX;
    } else if (handle === 'w') {
        const newW = Math.max(24, orig.w - dx);
        const dSrc = (orig.w - newW) / scaleX;
        let sx = crop.sx + dSrc;
        let sw = crop.sw - dSrc;
        if (sx < 0) { sw += sx; sx = 0; }
        if (sw < 1) { sw = 1; sx = Math.min(sx, iw - 1); }
        if (sx + sw > iw) sw = iw - sx;
        crop.sx = sx;
        crop.sw = sw;
        w = sw * scaleX;
        x = orig.x + orig.w - w;
    } else if (handle === 's') {
        const newH = Math.max(24, orig.h + dy);
        crop.sh = Math.max(1, Math.min(ih - crop.sy, newH / scaleY));
        h = crop.sh * scaleY;
    } else if (handle === 'n') {
        const newH = Math.max(24, orig.h - dy);
        const dSrc = (orig.h - newH) / scaleY;
        let sy = crop.sy + dSrc;
        let sh = crop.sh - dSrc;
        if (sy < 0) { sh += sy; sy = 0; }
        if (sh < 1) { sh = 1; sy = Math.min(sy, ih - 1); }
        if (sy + sh > ih) sh = ih - sy;
        crop.sy = sy;
        crop.sh = sh;
        h = sh * scaleY;
        y = orig.y + orig.h - h;
    }
    entry.crop = crop;
    entry.x = x;
    entry.y = y;
    entry.width = w;
    entry.height = h;
}

function drawImageHandles(ctx, entry) {
    ctx.save();
    ctx.strokeStyle = 'rgba(100, 200, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.strokeRect(entry.x, entry.y, entry.width, entry.height);
    const rects = imageHandleRects(entry);
    for (const name of IMAGE_HANDLES) {
        const r = rects[name];
        ctx.fillStyle = IMAGE_CORNERS.has(name) ? 'rgba(100, 200, 255, 0.95)' : 'rgba(255, 220, 80, 0.95)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = '#0b0d14';
        ctx.lineWidth = 1;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    ctx.restore();
}

export class SlideshowViewer {
    constructor(slideshow) {
        this.slideshow = slideshow;
        this.active = false;
        this.leftForPlace = false;

        // UI state
        this.selectingHotspot = false;
        this.selectionStart = null;
        this.selectionCurrent = null;
        this.draggingImage = null; // { entry, mode: 'move'|'resize'|'crop', handle, startX, startY, orig }
        this.selectedImage = null;
        this._imagePointer = false; // mousedown hit an image; click should not advance
        this.outlineEl = null;
        this.drawingMode = false;

        // Action executor (initialized when UI loads)
        this.actionExecutor = null;

        // Drawing tools
        this.drawingTools = null;
        this.drawingToolbar = null;

        // Autosave-on-edit — flushes the live drawing (if any) into the slide, then persists
        // the whole deck. Same shared throttle World Places autosave uses.
        this._autosave = new AutosaveThrottle(
            () => this._performAutosave(),
            SLIDESHOW_AUTOSAVE_THROTTLE_MS,
            e => console.warn('[Slideshow] Autosave failed:', e?.message)
        );

        // Wire every mutator on the model to autosave-schedule itself (see Slideshow._onDirty)
        // — this is the *only* place that wiring happens, for both the deck and every slide
        // already in it. Slideshow.addSlide() propagates the same function to any slide added
        // later, so nothing else needs to remember to call _scheduleAutosave() on edit.
        this.slideshow._onDirty = () => this._scheduleAutosave();
        for (const slide of this.slideshow.slides) slide._onDirty = this.slideshow._onDirty;

        // Load UI components
        loadUI().then(() => {
            this.actionExecutor = new ActionExecutor(this);
        });

        // Create fullscreen container
        this.container = document.createElement('div');
        this.container.id = 'slideshow-viewer';
        this.container.style.position = 'fixed';
        this.container.style.top = '0';
        this.container.style.left = '0';
        this.container.style.width = '100%';
        this.container.style.height = '100%';
        this.container.style.backgroundColor = '#000';
        this.container.style.zIndex = '2000';
        this.container.style.display = 'none';

        // Create canvas for slide rendering
        this.canvas = document.createElement('canvas');
        this.canvas.width = 1920;
        this.canvas.height = 1080;
        this.canvas.style.width = '100%';
        this.canvas.style.height = '100%';
        this.canvas.style.objectFit = 'contain';
        this.container.appendChild(this.canvas);

        this.ctx = this.canvas.getContext('2d');

        // Create drawing canvas (on top of main canvas)
        this.drawingCanvas = document.createElement('canvas');
        this.drawingCanvas.width = 1920;
        this.drawingCanvas.height = 1080;
        this.drawingCanvas.style.position = 'absolute';
        this.drawingCanvas.style.top = '0';
        this.drawingCanvas.style.left = '0';
        this.drawingCanvas.style.width = '100%';
        this.drawingCanvas.style.height = '100%';
        this.drawingCanvas.style.objectFit = 'contain';
        this.drawingCanvas.style.pointerEvents = 'none'; // Disabled by default
        this.container.appendChild(this.drawingCanvas);

        // Cursor overlay: shows the brush hover ring without ever touching persisted drawing data.
        this.cursorCanvas = document.createElement('canvas');
        this.cursorCanvas.width = 1920;
        this.cursorCanvas.height = 1080;
        this.cursorCanvas.style.position = 'absolute';
        this.cursorCanvas.style.top = '0';
        this.cursorCanvas.style.left = '0';
        this.cursorCanvas.style.width = '100%';
        this.cursorCanvas.style.height = '100%';
        this.cursorCanvas.style.objectFit = 'contain';
        this.cursorCanvas.style.pointerEvents = 'none';
        this.container.appendChild(this.cursorCanvas);

        // Create controls
        this.createControls();

        // Event listeners
        this.canvas.addEventListener('click', this.handleClick.bind(this));
        this.canvas.addEventListener('mousedown', this.handleMouseDown.bind(this));
        this.canvas.addEventListener('mousemove', this.handleMouseMove.bind(this));
        this.canvas.addEventListener('mouseup', this.handleMouseUp.bind(this));

        document.addEventListener('keydown', this.handleKeyDown.bind(this));

        // Paste handler
        document.addEventListener('paste', this.handlePaste.bind(this));

        document.body.appendChild(this.container);
    }

    createControls() {
        // Control panel
        const controls = document.createElement('div');
        controls.id = 'slideshow-controls';
        controls.style.position = 'absolute';
        controls.style.bottom = '20px';
        controls.style.left = '50%';
        controls.style.transform = 'translateX(-50%)';
        controls.style.display = 'flex';
        controls.style.gap = '10px';
        controls.style.padding = '10px';
        controls.style.background = 'rgba(0, 0, 0, 0.8)';
        controls.style.borderRadius = '8px';

        // Helper to create button
        const btn = (text, onclick) => {
            const button = document.createElement('button');
            button.textContent = text;
            button.style.padding = '8px 16px';
            button.style.background = '#0e639c';
            button.style.color = 'white';
            button.style.border = 'none';
            button.style.borderRadius = '4px';
            button.style.cursor = 'pointer';
            button.style.fontFamily = 'monospace';
            button.onclick = onclick;
            return button;
        };

        // File input for images (hidden)
        this.fileInput = document.createElement('input');
        this.fileInput.type = 'file';
        this.fileInput.accept = 'image/*';
        this.fileInput.style.display = 'none';
        this.fileInput.onchange = (e) => this.handleFileSelect(e);
        controls.appendChild(this.fileInput);

        // File input for PDFs (hidden)
        this.pdfFileInput = document.createElement('input');
        this.pdfFileInput.type = 'file';
        this.pdfFileInput.accept = 'application/pdf';
        this.pdfFileInput.style.display = 'none';
        this.pdfFileInput.onchange = (e) => this.handlePdfFileSelect(e);
        controls.appendChild(this.pdfFileInput);

        // Buttons
        controls.appendChild(btn('◀ Prev', () => this.prevSlide()));
        controls.appendChild(btn('Next ▶', () => this.nextSlide()));
        controls.appendChild(btn('▲', () => this.prevInGroup()));
        controls.appendChild(btn('▼', () => this.nextInGroup()));
        controls.appendChild(btn('▦ Outline', () => this.toggleOutline()));
        controls.appendChild(btn('📁 Upload Image', () => this.fileInput.click()));
        this.insertPdfBtn = btn('📄 Insert PDF', () => this.pdfFileInput.click());
        controls.appendChild(this.insertPdfBtn);
        controls.appendChild(btn('+ Add Slide', () => this.addSlide()));
        controls.appendChild(btn('✂ Add Hotspot', () => this.startHotspotSelection()));
        this.drawModeBtn = btn('🎨 Draw', () => this.toggleDrawingMode());
        controls.appendChild(this.drawModeBtn);
        controls.appendChild(btn('📹 Insert clip', () => this.insertLastClip()));
        this.editModeBtn = btn(this.slideshow.editMode ? '▶ Present' : '✏ Edit', () => this.toggleEditMode());
        controls.appendChild(this.editModeBtn);
        controls.appendChild(btn('💾 Save', () => this.save()));
        controls.appendChild(btn('✕ Exit', () => this.close()));

        this.container.appendChild(controls);
        this.controls = controls;

        // Drawing toolbar will be created when entering drawing mode
        this.drawingToolbar = null;
    }

    open() {
        this.active = true;
        this.leftForPlace = false;
        this.container.style.display = 'block';
        this._onCurrentSlideChanged();
        this._startClipLoop();
    }

    /**
     * The only sanctioned way to jump directly to a slide index (as opposed to relative
     * next/prevSlide navigation). Structurally guarantees the drawing overlay stays in sync
     * with whichever slide is current — a caller can't change the index without also
     * triggering this, unlike the six previously-separate call sites that each had to
     * remember it individually.
     */
    async setCurrentSlide(index) {
        if (index === this.slideshow.currentSlideIndex) return;
        this.slideshow.currentSlideIndex = index;
        this.selectedImage = null;
        await this._onCurrentSlideChanged();
    }

    /**
     * Keep the drawing overlay showing the CURRENT slide's drawing at all times — not just
     * once the user has clicked "Draw" — otherwise it silently shows whatever was last on it
     * (blank, or a previous slide's drawing) until drawing mode happens to be entered.
     */
    async _onCurrentSlideChanged() {
        await this.syncDrawingCanvas();
        if (typeof this.onSlideShown === 'function') {
            await this.onSlideShown(this.slideshow.getCurrentSlide(), this);
        }
        this.render();
        this.refreshOutline();
    }

    /** Call after any edit (drawing, adding a slide/hotspot/image, ...) — same pattern as World Places autosave. */
    _scheduleAutosave() {
        this._autosave.schedule();
    }

    /** Flushes the live drawing (if any) into the slide, then persists the whole deck. */
    async _performAutosave() {
        if (this.slideshow.ephemeral) return;
        if (this.drawingMode && this.drawingTools) {
            await this.saveDrawingData();
        }
        await this.slideshow.save();
    }

    _startClipLoop() {
        if (this._clipRaf) return;
        const tick = () => {
            if (!this.active) { this._clipRaf = null; return; }
            const slide = this.slideshow.getCurrentSlide();
            if (slide?.clips?.length) this.render();
            this._clipRaf = requestAnimationFrame(tick);
        };
        this._clipRaf = requestAnimationFrame(tick);
    }

    _stopClipLoop() {
        if (this._clipRaf) cancelAnimationFrame(this._clipRaf);
        this._clipRaf = null;
    }

    async insertLastClip() {
        const slide = this.slideshow.getCurrentSlide();
        if (!slide) return;
        try {
            const EW = await import('./evalWorld.js');
            const clip = EW.getLastClip();
            if (!clip?.frames?.length) {
                alert('No camera clip yet. Click the red Record circle in Eval World, then stop to drop a clip.');
                return;
            }
            slide.addClip(clip.frames, 1200, 620, 640, 360, clip.fps);
            this.render();
        } catch (e) {
            console.warn('Insert clip failed', e);
        }
    }

    async close() {
        // Flush the current drawing into the slide, then persist the whole deck — exiting
        // must never silently discard unsaved work (drawing, added slides, hotspots, ...).
        if (!this.slideshow.ephemeral) {
            await this._performAutosave();
        }
        this._autosave.cancelPending();

        this._stopClipLoop();
        if (this.outlineEl) {
            this.outlineEl.remove();
            this.outlineEl = null;
        }
        this.active = false;
        this.container.style.display = 'none';
    }

    toggleOutline() {
        if (this.outlineEl) {
            this.outlineEl.remove();
            this.outlineEl = null;
            return;
        }
        const el = document.createElement('div');
        el.id = 'slideshow-outline';
        el.style.cssText = [
            'position:absolute', 'inset:80px 40px 90px 40px', 'z-index:5',
            'background:rgba(8,10,16,0.94)', 'border:1px solid rgba(120,160,220,0.35)',
            'border-radius:10px', 'overflow:auto', 'padding:18px 20px',
            'font-family:monospace', 'color:#ddd',
        ].join(';');
        this.container.appendChild(el);
        this.outlineEl = el;
        this.refreshOutline();
    }

    refreshOutline() {
        if (!this.outlineEl) return;
        const groups = this.slideshow.groups();
        const cur = this.slideshow.currentSlideIndex;
        this.outlineEl.innerHTML = '';
        const title = document.createElement('div');
        title.style.cssText = 'font-size:18px;color:#8ad;margin-bottom:14px';
        title.textContent = '←/→ Place   ↑/↓ clip   click a cell to jump';
        this.outlineEl.appendChild(title);
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:14px;align-items:flex-start';
        for (const g of groups) {
            const col = document.createElement('div');
            col.style.cssText = 'min-width:160px;max-width:220px;flex:0 0 auto';
            const head = document.createElement('div');
            head.style.cssText = 'font-size:14px;color:#fff;margin-bottom:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            head.textContent = g.title;
            col.appendChild(head);
            g.indices.forEach((idx, rowi) => {
                const s = this.slideshow.slides[idx];
                const cell = document.createElement('button');
                const on = idx === cur;
                cell.style.cssText = [
                    'display:block', 'width:100%', 'margin:0 0 8px', 'padding:0',
                    'border:' + (on ? '2px solid #8cf' : '1px solid #345'),
                    'background:#1a1e28', 'cursor:pointer', 'border-radius:4px',
                    'overflow:hidden', 'text-align:left',
                ].join(';');
                const thumbSrc = s.clips?.[0]?.frames?.[0] || s.images?.[0]?.src || s.backgroundImage?.src || '';
                if (thumbSrc) {
                    const im = document.createElement('img');
                    im.src = thumbSrc;
                    im.style.cssText = 'display:block;width:100%;height:90px;object-fit:contain;background:#0b0d14';
                    cell.appendChild(im);
                }
                const cap = document.createElement('div');
                cap.style.cssText = 'padding:4px 6px;font-size:11px;color:#bbb';
                cap.textContent = `${rowi + 1}. ${s.title}`;
                cell.appendChild(cap);
                cell.onclick = () => this.setCurrentSlide(idx);
                col.appendChild(cell);
            });
            row.appendChild(col);
        }
        this.outlineEl.appendChild(row);
    }

    render() {
        if (!this.active) return;

        const slide = this.slideshow.getCurrentSlide();
        if (!slide) {
            // No slides - show instructions
            this.ctx.fillStyle = '#1a1a1a';
            this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
            this.ctx.fillStyle = '#fff';
            this.ctx.font = '48px monospace';
            this.ctx.textAlign = 'center';
            this.ctx.fillText('Press "+ Add Slide" to start', this.canvas.width / 2, this.canvas.height / 2);
            this.ctx.font = '24px monospace';
            this.ctx.fillText('or paste an image (Ctrl+V)', this.canvas.width / 2, this.canvas.height / 2 + 50);
            return;
        }

        // Clear canvas
        this.ctx.fillStyle = '#1a1a1a';
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        // Draw background image without stretching (letterbox / pillarbox).
        if (slide.backgroundImage && slide.backgroundImageLoaded) {
            drawContainedImage(this.ctx, slide.backgroundImage, 0, 0, this.canvas.width, this.canvas.height);
        }

        // Draw placed images (e.g. inserted PDF pages / live snaps) — under hotspots/drawing.
        slide.images.forEach(img => {
            drawPlacedImage(this.ctx, img);
            if (this.selectedImage === img) drawImageHandles(this.ctx, img);
            else if (this.slideshow.editMode) {
                this.ctx.strokeStyle = 'rgba(100, 180, 255, 0.45)';
                this.ctx.lineWidth = 1;
                this.ctx.strokeRect(img.x, img.y, img.width, img.height);
            }
        });

        const now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
        (slide.clips || []).forEach(clip => {
            const n = clip.images?.length || 0;
            if (!n) return;
            const fps = clip.fps || 8;
            const i = Math.floor(now * fps) % n;
            let img = null;
            for (let k = 0; k < n; k++) {
                const cand = clip.images[(i - k + n) % n];
                if (cand && cand.complete && cand.naturalWidth) { img = cand; break; }
            }
            if (img) {
                drawContainedImage(this.ctx, img, clip.x, clip.y, clip.width, clip.height);
            }
            if (this.slideshow.editMode) {
                this.ctx.strokeStyle = 'rgba(255, 80, 80, 0.9)';
                this.ctx.lineWidth = 2;
                this.ctx.strokeRect(clip.x, clip.y, clip.width, clip.height);
            }
        });

        // Drawing layer is rendered on the separate drawingCanvas overlay, kept live-composited
        // by DrawingTools itself (see loadDrawingData/initDrawingTools) — nothing to do here.

        // Draw hotspots (in edit mode)
        if (this.slideshow.editMode) {
            slide.hotspots.forEach((hotspot, i) => {
                this.ctx.strokeStyle = '#ffcc00';
                this.ctx.lineWidth = 3;
                this.ctx.strokeRect(hotspot.x, hotspot.y, hotspot.width, hotspot.height);

                // Label
                this.ctx.fillStyle = 'rgba(255, 204, 0, 0.8)';
                this.ctx.font = '20px monospace';
                this.ctx.fillText(`${i + 1}: ${hotspot.action.type}`, hotspot.x + 5, hotspot.y - 5);
            });
        }

        // Draw selection rectangle (while selecting)
        if (this.selectingHotspot && this.selectionStart && this.selectionCurrent) {
            const x = Math.min(this.selectionStart.x, this.selectionCurrent.x);
            const y = Math.min(this.selectionStart.y, this.selectionCurrent.y);
            const w = Math.abs(this.selectionCurrent.x - this.selectionStart.x);
            const h = Math.abs(this.selectionCurrent.y - this.selectionStart.y);

            this.ctx.strokeStyle = '#00ff00';
            this.ctx.lineWidth = 2;
            this.ctx.strokeRect(x, y, w, h);
        }

        // Draw slide number
        this.ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        this.ctx.fillRect(this.canvas.width - 120, 20, 100, 40);
        this.ctx.fillStyle = '#fff';
        this.ctx.font = '20px monospace';
        this.ctx.textAlign = 'right';
        const gs = this.slideshow.groups();
        const g = gs.find(gr => gr.indices.includes(this.slideshow.currentSlideIndex));
        const gi = g ? gs.indexOf(g) + 1 : 0;
        const ri = g ? g.indices.indexOf(this.slideshow.currentSlideIndex) + 1 : 0;
        const label = g
            ? `${gi}/${gs.length} · ${ri}/${g.indices.length}`
            : `${this.slideshow.currentSlideIndex + 1} / ${this.slideshow.slides.length}`;
        this.ctx.fillText(label, this.canvas.width - 30, 50);
    }

    async handleClick(e) {
        try {
            console.log('handleClick called, event:', e);
            console.log('Line 2: About to check selectingHotspot, this:', this);
            console.log('Line 3: this.selectingHotspot =', this.selectingHotspot);

            if (this.selectingHotspot) {
                console.log('Ignoring click - selecting hotspot');
                return; // Don't handle clicks while selecting
            }

            console.log('Line 4: About to preventDefault');
            e.preventDefault();
            console.log('Line 5: About to stopPropagation');
            e.stopPropagation();
            console.log('Event prevented and stopped');

            const rect = this.canvas.getBoundingClientRect();
            console.log('Canvas rect:', rect);

            const x = ((e.clientX - rect.left) / rect.width) * this.canvas.width;
            const y = ((e.clientY - rect.top) / rect.height) * this.canvas.height;

            console.log('Click at canvas coords:', x, y);

            const slide = this.slideshow.getCurrentSlide();
            console.log('Current slide:', slide);

            if (!slide) {
                console.log('No current slide');
                return;
            }

            console.log('Edit mode?', this.slideshow.editMode);

            if (this._imagePointer) {
                this._imagePointer = false;
                return;
            }

            if (this.slideshow.editMode) {
                console.log('Edit mode - looking for hotspot to edit');
                // Edit mode: select hotspot
                const hotspot = slide.findHotspot(x, y);
                if (hotspot) {
                    console.log('Found hotspot in edit mode:', hotspot);
                    this.editHotspot(hotspot);
                } else {
                    console.log('No hotspot found at click position');
                }
            } else {
                console.log('Present mode - looking for hotspot to execute');
                // Present mode: execute action
                const hotspot = slide.findHotspot(x, y);
                console.log('Hotspot search result:', hotspot);

                if (hotspot) {
                    console.log('Found hotspot, executing action:', hotspot.action);
                    await this.executeAction(hotspot.action);
                } else {
                    console.log('No hotspot found, advancing in group');
                    if (!this.slideshow.nextInGroup()) this.slideshow.nextGroup();
                    await this._onCurrentSlideChanged();
                }
            }

            console.log('handleClick completed successfully');
        } catch (error) {
            console.error('ERROR in handleClick:', error);
            console.error('Stack:', error.stack);
        }
    }

    canvasCoords(e) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: ((e.clientX - rect.left) / rect.width) * this.canvas.width,
            y: ((e.clientY - rect.top) / rect.height) * this.canvas.height,
        };
    }

    handleMouseDown(e) {
        if (!this.selectingHotspot) {
            const { x, y } = this.canvasCoords(e);
            const slide = this.slideshow.getCurrentSlide();
            const selected = this.selectedImage && slide?.images.includes(this.selectedImage)
                ? this.selectedImage : null;
            const handle = selected ? hitImageHandle(selected, x, y) : null;
            const img = handle ? selected : slide?.findImageAt(x, y);
            if (img) {
                this._imagePointer = true;
                this.selectedImage = img;
                ensureImageCrop(img);
                this.draggingImage = {
                    entry: img,
                    mode: handle ? (IMAGE_CORNERS.has(handle) ? 'resize' : 'crop') : 'move',
                    handle: handle || null,
                    startX: x, startY: y,
                    orig: {
                        x: img.x, y: img.y, w: img.width, h: img.height,
                        crop: img.crop ? { ...img.crop } : { ...ensureImageCrop(img) },
                    },
                };
                this.render();
            } else {
                this.selectedImage = null;
                this.render();
            }
            return;
        }

        const { x, y } = this.canvasCoords(e);
        this.selectionStart = { x, y };
        this.selectionCurrent = { x, y };
    }

    handleMouseMove(e) {
        const { x, y } = this.canvasCoords(e);
        if (this.draggingImage) {
            const { entry, mode, handle, startX, startY, orig } = this.draggingImage;
            const dx = x - startX, dy = y - startY;
            if (mode === 'move') {
                entry.x = orig.x + dx;
                entry.y = orig.y + dy;
            } else if (mode === 'resize') {
                applyImageCornerResize(entry, handle, orig, dx, dy);
            } else if (mode === 'crop') {
                applyImageSideCrop(entry, handle, orig, dx, dy);
            }
            this.canvas.style.cursor = cursorForImageHandle(handle);
            this.render();
            return;
        }
        const slide = this.slideshow.getCurrentSlide();
        const selected = this.selectedImage && slide?.images.includes(this.selectedImage)
            ? this.selectedImage : null;
        const handle = selected ? hitImageHandle(selected, x, y) : null;
        if (handle) this.canvas.style.cursor = cursorForImageHandle(handle);
        else if (slide?.findImageAt(x, y)) this.canvas.style.cursor = 'move';
        else this.canvas.style.cursor = 'default';

        if (!this.selectingHotspot || !this.selectionStart) return;

        this.selectionCurrent = { x, y };
        this.render();
    }

    handleMouseUp(e) {
        if (this.draggingImage) {
            const { entry } = this.draggingImage;
            this.draggingImage = null;
            this.slideshow.getCurrentSlide()?.moveImage(
                entry.id, entry.x, entry.y, entry.width, entry.height, entry.crop,
            );
            this.render();
            return;
        }
        if (!this.selectingHotspot || !this.selectionStart || !this.selectionCurrent) return;

        const x = Math.min(this.selectionStart.x, this.selectionCurrent.x);
        const y = Math.min(this.selectionStart.y, this.selectionCurrent.y);
        const width = Math.abs(this.selectionCurrent.x - this.selectionStart.x);
        const height = Math.abs(this.selectionCurrent.y - this.selectionStart.y);

        // Only create hotspot if selection is big enough
        if (width > 10 && height > 10) {
            this.createHotspot(x, y, width, height);
        }

        // Reset selection
        this.selectingHotspot = false;
        this.selectionStart = null;
        this.selectionCurrent = null;
        this.render();
    }

    handleKeyDown(e) {
        if (!this.active) return;
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;

        switch(e.key) {
            case 'ArrowRight':
            case ' ':
                e.preventDefault();
                this.nextSlide();
                break;
            case 'ArrowLeft':
                e.preventDefault();
                this.prevSlide();
                break;
            case 'ArrowDown':
                e.preventDefault();
                this.nextInGroup();
                break;
            case 'ArrowUp':
                e.preventDefault();
                this.prevInGroup();
                break;
            case 'g':
            case 'G':
            case 'o':
            case 'O':
                this.toggleOutline();
                break;
            case 'Delete':
            case 'Backspace':
                if (this.selectedImage) {
                    e.preventDefault();
                    this.slideshow.getCurrentSlide()?.removeImage(this.selectedImage.id);
                    this.selectedImage = null;
                    this.render();
                    this.refreshOutline();
                }
                break;
            case 'Escape':
                if (this.outlineEl) {
                    this.toggleOutline();
                } else if (this.selectingHotspot) {
                    this.selectingHotspot = false;
                    this.selectionStart = null;
                    this.selectionCurrent = null;
                    this.render();
                } else if (this.selectedImage) {
                    this.selectedImage = null;
                    this.render();
                } else {
                    this.close();
                }
                break;
        }
    }

    handlePaste(e) {
        if (!this.active) return;

        const items = e.clipboardData.items;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
                e.preventDefault();
                const blob = items[i].getAsFile();
                const url = URL.createObjectURL(blob);
                const slide = this.slideshow.getCurrentSlide()
                    || (() => {
                        const s = new Slide(`Slide ${this.slideshow.slides.length + 1}`);
                        this.slideshow.addSlide(s);
                        return s;
                    })();
                this.placeImageOnSlide(slide, url);
                break;
            }
        }
    }

    handleFileSelect(e) {
        const file = e.target.files[0];
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            alert('Please select an image file');
            return;
        }

        const url = URL.createObjectURL(file);
        const currentSlide = this.slideshow.getCurrentSlide();
        if (currentSlide) this.placeImageOnSlide(currentSlide, url);
        else {
            const slide = new Slide(`Slide ${this.slideshow.slides.length + 1}`);
            this.slideshow.addSlide(slide);
            this.setCurrentSlide(this.slideshow.slides.length - 1);
            this.placeImageOnSlide(slide, url);
        }
        this.fileInput.value = '';
    }

    placeImageOnSlide(slide, url) {
        const img = new Image();
        img.onload = () => {
            const maxW = this.canvas.width * 0.92;
            const maxH = this.canvas.height * 0.82;
            const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1);
            const w = img.naturalWidth * scale;
            const h = img.naturalHeight * scale;
            const x = (this.canvas.width - w) / 2;
            const y = (this.canvas.height - h) / 2;
            const entry = slide.addImage(url, x, y, w, h);
            this.selectedImage = entry;
            this.render();
            this.refreshOutline();
        };
        img.src = url;
    }

    /** Render every page of a chosen PDF to an image, one new slide per page, appended to the deck. */
    async handlePdfFileSelect(e) {
        const file = e.target.files[0];
        this.pdfFileInput.value = ''; // clear now so the same file can be re-picked even if this throws below
        if (!file) return;
        if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
            alert('Please select a PDF file');
            return;
        }

        let pdfjs;
        try {
            pdfjs = await loadPdfJs();
        } catch (err) {
            console.error('Failed to load pdf.js:', err);
            alert('Could not load the PDF renderer (pdf.js). Check your connection and try again.');
            return;
        }

        const baseName = file.name.replace(/\.pdf$/i, '');
        const origBtnText = this.insertPdfBtn?.textContent;
        try {
            const arrayBuffer = await file.arrayBuffer();
            if (this.insertPdfBtn) this.insertPdfBtn.textContent = 'Importing PDF…';
            const { firstIndex, pageCount } = await appendPdfPages(
                this.slideshow, arrayBuffer, baseName, this.canvas.width, this.canvas.height
            );
            if (this.insertPdfBtn) this.insertPdfBtn.textContent = `Imported ${pageCount} pages`;
            this.setCurrentSlide(firstIndex);
            setTimeout(() => this.render(), 50);
        } catch (err) {
            console.error('Failed to import PDF:', err);
            alert('Failed to import that PDF: ' + (err?.message || err));
        } finally {
            if (this.insertPdfBtn) this.insertPdfBtn.textContent = origBtnText;
        }
    }

    // Navigation: left/right = next Place (group), up/down = snaps within that Place.
    async nextSlide() {
        if (this.drawingMode) {
            await this.saveDrawingData();
            this._scheduleAutosave();
        }
        if (this.slideshow.nextGroup()) {
            this.selectedImage = null;
            await this._onCurrentSlideChanged();
            this.refreshOutline();
        }
    }

    async prevSlide() {
        if (this.drawingMode) {
            await this.saveDrawingData();
            this._scheduleAutosave();
        }
        if (this.slideshow.prevGroup()) {
            this.selectedImage = null;
            await this._onCurrentSlideChanged();
            this.refreshOutline();
        }
    }

    async nextInGroup() {
        if (this.drawingMode) {
            await this.saveDrawingData();
            this._scheduleAutosave();
        }
        if (this.slideshow.nextInGroup()) {
            this.selectedImage = null;
            await this._onCurrentSlideChanged();
            this.refreshOutline();
        }
    }

    async prevInGroup() {
        if (this.drawingMode) {
            await this.saveDrawingData();
            this._scheduleAutosave();
        }
        if (this.slideshow.prevInGroup()) {
            this.selectedImage = null;
            await this._onCurrentSlideChanged();
            this.refreshOutline();
        }
    }

    addSlide() {
        const slide = new Slide(`Slide ${this.slideshow.slides.length + 1}`);
        this.slideshow.addSlide(slide);
        this.setCurrentSlide(this.slideshow.slides.length - 1);
    }

    // Hotspot management
    startHotspotSelection() {
        if (!this.slideshow.editMode) {
            alert('Switch to Edit mode first');
            return;
        }

        this.selectingHotspot = true;
        alert('Click and drag to select a region');
    }

    async createHotspot(x, y, width, height) {
        // Ensure UI is loaded
        await loadUI();

        // Show modal for hotspot creation
        const modal = new HotspotCreationModal((action) => {
            const hotspot = new Hotspot(x, y, width, height, action);
            const slide = this.slideshow.getCurrentSlide();
            slide.addHotspot(hotspot);

            this.render();
            console.log('Created hotspot:', hotspot);
        });

        modal.show();
    }

    editHotspot(hotspot) {
        const action = prompt('Current action: ' + JSON.stringify(hotspot.action) + '\n\nEdit action (JSON):');
        if (action) {
            try {
                // Mutates the Hotspot directly rather than through a Slide mutator (hotspots
                // aren't wired into Slide._onDirty individually) — genuine exception to Part B,
                // needs its own explicit schedule call.
                hotspot.action = JSON.parse(action);
                this._scheduleAutosave();
                this.render();
            } catch(e) {
                alert('Invalid JSON');
            }
        }
    }

    async executeAction(action) {
        console.log('SlideshowViewer.executeAction called with:', action);

        if (!this.actionExecutor) {
            console.log('ActionExecutor not loaded yet, loading...');
            await loadUI();
            this.actionExecutor = new ActionExecutor(this);
        }

        if (this.actionExecutor) {
            console.log('Calling actionExecutor.execute...');
            await this.actionExecutor.execute(action);
        } else {
            console.error('Failed to load ActionExecutor');
        }
    }

    toggleEditMode() {
        this.slideshow.toggleEditMode();
        if (this.editModeBtn) this.editModeBtn.textContent = this.slideshow.editMode ? '▶ Present' : '✏ Edit';
        this.render();
    }

    async toggleDrawingMode() {
        this.drawingMode = !this.drawingMode;

        if (this.drawingMode) {
            // Enter drawing mode. The canvas content is already in sync (see syncDrawingCanvas,
            // called whenever the current slide changes) — this only needs to make it
            // interactive and show its toolbar.
            await this._ensureDrawingTools();
            this.drawingCanvas.style.pointerEvents = 'auto';
            if (this.drawingToolbar) {
                this.drawingToolbar.style.display = 'block';
            }
            this.drawModeBtn.style.background = '#00aa00';
            this.drawModeBtn.textContent = '🎨 Drawing...';
        } else {
            // Exit drawing mode
            await this.saveDrawingData();
            this.drawingCanvas.style.pointerEvents = 'none';
            if (this.drawingToolbar) {
                this.drawingToolbar.style.display = 'none';
            }
            this.drawModeBtn.style.background = '#0e639c';
            this.drawModeBtn.textContent = '🎨 Draw';
        }
    }

    /** Lazily construct the DrawingTools instance + toolbar — once per viewer, regardless of which slide is current. */
    async _ensureDrawingTools() {
        if (this.drawingTools) return;
        this.drawingTools = new DrawingTools(
            this.drawingCanvas,
            this.cursorCanvas,
            () => this._scheduleAutosave()
        );
        await this.drawingTools.brushesReady;
        this.drawingToolbar = createDrawingToolbar(this.drawingTools, this.container);
        // Toolbar starts hidden (its own default) — shown only once drawing mode is entered.
    }

    /**
     * Make the drawing overlay reflect whichever slide is current. Call this any time the
     * current slide changes (opening the viewer, next/prev, jumping to a newly created slide)
     * — not just when drawing mode happens to be active, otherwise the overlay silently shows
     * stale content (blank, or a previous slide's drawing) until the user opens the draw tool.
     */
    async syncDrawingCanvas() {
        await this._ensureDrawingTools();
        await this.loadDrawingData();
    }

    async loadDrawingData() {
        const slide = this.slideshow.getCurrentSlide();
        if (!this.drawingTools) return;
        // Prefer the new layered format; fall back to synthesizing a single layer from an
        // old-format flat drawingData data URL so pre-existing sketches still show up.
        const layersData = slide?.drawingLayers
            ?? (slide?.drawingData
                ? { activeLayerIndex: 0, layers: [{ name: 'Layer 1', visible: true, opacity: 1, dataUrl: slide.drawingData }] }
                : null);
        await this.drawingTools.loadLayers(layersData);
        this.drawingToolbar?.rebuildLayersPanel?.();
    }

    async saveDrawingData() {
        const slide = this.slideshow.getCurrentSlide();
        if (!slide || !this.drawingTools) return;

        slide.drawingLayers = this.drawingTools.toLayersJSON();
        slide.drawingData = null; // superseded by drawingLayers now that this slide has been migrated
        console.log('Saved drawing data to slide');
    }

    async save() {
        // Flush whatever's currently on the drawing canvas first — otherwise clicking Save
        // mid-stroke (without first leaving drawing mode) would persist everything except
        // the drawing itself, since it only otherwise gets synced into the slide on mode-exit.
        await this._performAutosave();
        this._autosave.cancelPending(); // just saved explicitly — no need for a stale trailing autosave to also fire
        console.log('Saved slideshow');

        // Show save confirmation (briefly)
        const saveMsg = document.createElement('div');
        saveMsg.textContent = '✓ Saved!';
        saveMsg.style.cssText = `
            position: fixed;
            top: 80px;
            right: 20px;
            background: #0a0;
            color: white;
            padding: 10px 20px;
            border-radius: 4px;
            font-family: monospace;
            z-index: 4000;
        `;
        document.body.appendChild(saveMsg);

        setTimeout(() => {
            saveMsg.remove();
        }, 2000);
    }
}

// ============================================================================
// GLOBAL SLIDESHOW MANAGER
// ============================================================================

let activeSlideshowViewer = null;

// Flush a pending trailing autosave immediately when the tab backgrounds/closes, so a burst of
// edits within the last throttle window isn't lost — same reasoning as the World's autosave.
if (typeof document !== 'undefined') {
    const flushActiveAutosave = () => activeSlideshowViewer?._autosave.flush();
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushActiveAutosave(); });
    window.addEventListener('beforeunload', flushActiveAutosave);
}

export async function openSlideshow(slideshow) {
    if (activeSlideshowViewer) {
        await activeSlideshowViewer.close();
    }

    activeSlideshowViewer = new SlideshowViewer(slideshow);
    activeSlideshowViewer.open();
    return activeSlideshowViewer;
}

export async function createNewSlideshow(title = "My Presentation") {
    const slideshow = new Slideshow(title);
    return openSlideshow(slideshow);
}

export async function loadSlideshow(title) {
    const slideshow = await Slideshow.load(title);
    if (slideshow) {
        return openSlideshow(slideshow);
    } else {
        console.error('Slideshow not found:', title);
        return null;
    }
}
