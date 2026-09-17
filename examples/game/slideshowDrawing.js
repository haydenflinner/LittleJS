/**
 * Drawing Tools for Slideshow System
 *
 * Draws directly on slides using the same MyPaint brush engine as the main game
 * (examples/game/myPaintBrush.js) over a small, renderer-agnostic layer stack
 * (examples/game/paintLayerStack.js) — real brush dabs, adjustable size/opacity, a live
 * hover cursor, and layers, without any of the world-space/WebGL/pulsing machinery the main
 * game's own paint layers carry (not needed here, and deliberately not reused).
 */

import { MyPaintBrush, MyPaintEngine } from './myPaintBrush.js';
import { PaintLayerStack } from './paintLayerStack.js';

const BRUSH_PRESETS = {
    pen: 'classic/pen.myb',
    charcoal: 'classic/charcoal.myb',
    blur: 'classic/blur.myb',
};
const BRUSHES_BASE_PATH = '../../assets/mypaint-brushes/brushes/';

export class DrawingTools {
    /**
     * @param {HTMLCanvasElement} canvas - the persistent, composited drawing surface (visible)
     * @param {HTMLCanvasElement} cursorCanvas - transparent overlay, cleared/redrawn every
     *   pointermove, purely for the hover-radius ring; never touches the persistent drawing
     * @param {Function} onDrawingChanged
     */
    constructor(canvas, cursorCanvas, onDrawingChanged) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.cursorCanvas = cursorCanvas;
        this.cursorCtx = cursorCanvas ? cursorCanvas.getContext('2d') : null;
        this.onDrawingChanged = onDrawingChanged;

        // Drawing state
        this.isDrawing = false;
        this.currentTool = 'pen';
        this.currentColor = '#ff0000';
        this.sizeMul = 1;
        this.opacityMul = 1;
        this.hardnessOverride = null; // null = use the active brush's own hardness curve
        this.currentBrush = 'pen';
        this.lastPos = null;
        this.shapeStart = null;
        this._shapePreviewBaseline = null; // ImageData captured at shape-drag start, for live preview redraw

        this.stack = new PaintLayerStack(canvas.width, canvas.height, (layer, entry) => this._applyLogEntry(layer, entry));
        this.engine = new MyPaintEngine(this.stack.activeLayer.canvas, this.currentColor);
        this._syncEngineTarget();

        // Brush presets load lazily (small JSON fetches); strokes just no-op until the chosen
        // one is ready (MyPaintEngine.beginStroke is a no-op with no brush set).
        this.brushes = {};
        this.brushesReady = this._loadBrushes();

        this.setupEventListeners();
    }

    async _loadBrushes() {
        await Promise.all(Object.entries(BRUSH_PRESETS).map(async ([key, file]) => {
            try {
                this.brushes[key] = await MyPaintBrush.loadFromFile(BRUSHES_BASE_PATH + file);
            } catch (e) {
                console.warn('Failed to load brush preset:', key, e);
            }
        }));
        this.setBrushPreset(this.currentBrush);
    }

    setupEventListeners() {
        this.canvas.addEventListener('pointerdown', this.handlePointerDown.bind(this));
        this.canvas.addEventListener('pointermove', this.handlePointerMove.bind(this));
        this.canvas.addEventListener('pointerup', this.handlePointerUp.bind(this));
        this.canvas.addEventListener('pointercancel', this.handlePointerUp.bind(this));
        this.canvas.addEventListener('pointerleave', this.handlePointerLeave.bind(this));
    }

    getCanvasCoordinates(e) {
        const rect = this.canvas.getBoundingClientRect();

        // Calculate the actual rendered size accounting for objectFit: contain
        const canvasAspect = this.canvas.width / this.canvas.height;
        const rectAspect = rect.width / rect.height;

        let renderWidth, renderHeight, offsetX, offsetY;

        if (rectAspect > canvasAspect) {
            // Letterboxed on left/right
            renderHeight = rect.height;
            renderWidth = renderHeight * canvasAspect;
            offsetX = (rect.width - renderWidth) / 2;
            offsetY = 0;
        } else {
            // Letterboxed on top/bottom
            renderWidth = rect.width;
            renderHeight = renderWidth / canvasAspect;
            offsetX = 0;
            offsetY = (rect.height - renderHeight) / 2;
        }

        // Get pointer position relative to the actual rendered canvas
        const mouseX = e.clientX - rect.left - offsetX;
        const mouseY = e.clientY - rect.top - offsetY;

        // Check if pointer is outside the rendered canvas
        if (mouseX < 0 || mouseX > renderWidth || mouseY < 0 || mouseY > renderHeight) {
            return null;
        }

        // Convert to canvas coordinates
        const x = (mouseX / renderWidth) * this.canvas.width;
        const y = (mouseY / renderHeight) * this.canvas.height;

        return { x, y };
    }

    // ── Layer plumbing ───────────────────────────────────────────────────────

    _syncEngineTarget() {
        const layer = this.stack.activeLayer;
        this.engine.canvas = layer.canvas;
        this.engine.ctx = layer.ctx;
    }

    /** Point the shared engine back at the active layer with the currently-selected live tool settings (undoes _applyLogEntry's temporary repointing/reconfiguring during replay). */
    _restoreEngineToLiveState() {
        this._syncEngineTarget();
        const brush = this.brushes[this.currentBrush];
        if (brush) this.engine.setBrush(brush);
        this.engine.setColor(this.currentColor);
        this.engine.setSizeMul(this.sizeMul);
        this.engine.setOpacityMul(this.opacityMul);
        this.engine.setHardnessOverride(this.hardnessOverride);
        this.engine.setEraseMode(this.currentTool === 'eraser');
    }

    /**
     * Render one PaintLayerStack log entry onto `layer` — the replay function undo/redo drive.
     * For strokes this re-drives the same MyPaintEngine calls live drawing uses, temporarily
     * repointed at `layer` and configured with the entry's own brush/color/size/etc (which may
     * differ from the current live tool settings), then restores the engine afterward.
     */
    _applyLogEntry(layer, entry) {
        if (entry.type === 'clear') {
            layer.ctx.clearRect(0, 0, this.stack.width, this.stack.height);
            return;
        }
        if (entry.type === 'shape') {
            this._renderShape(layer.ctx, entry, false);
            return;
        }
        if (entry.type === 'stroke') {
            const brush = this.brushes[entry.brushKey];
            if (!brush || entry.samples.length === 0) return;
            this.engine.canvas = layer.canvas;
            this.engine.ctx = layer.ctx;
            this.engine.setBrush(brush);
            this.engine.setColor(entry.color);
            this.engine.setSizeMul(entry.sizeMul);
            this.engine.setOpacityMul(entry.opacityMul);
            this.engine.setHardnessOverride(entry.hardnessOverride);
            this.engine.setEraseMode(entry.eraseMode);

            const [first, ...rest] = entry.samples;
            this.engine.beginStroke(first.x, first.y, first.pressure, first.tilt, first.useMetaBrush);
            for (const s of rest) this.engine.continueStroke(s.x, s.y, s.pressure, s.tilt, s.useMetaBrush);
            this.engine.endStroke();

            this._restoreEngineToLiveState();
        }
    }

    _recomposite() {
        this.stack.compositeTo(this.ctx, this.canvas.width, this.canvas.height);
    }

    setActiveLayerIndex(i) {
        this.stack.setActiveLayerIndex(i);
        this._syncEngineTarget();
    }

    addLayer(name) {
        this.stack.addLayer(name);
        this._syncEngineTarget();
        this._recomposite();
        this.onDrawingChanged?.();
    }

    removeLayer(index) {
        this.stack.removeLayer(index);
        this._syncEngineTarget();
        this._recomposite();
        this.onDrawingChanged?.();
    }

    setLayerVisible(index, visible) {
        this.stack.setLayerVisible(index, visible);
        this._recomposite();
        this.onDrawingChanged?.();
    }

    setLayerOpacity(index, opacity) {
        this.stack.setLayerOpacity(index, opacity);
        this._recomposite();
        this.onDrawingChanged?.();
    }

    moveLayer(fromIndex, toIndex) {
        this.stack.moveLayer(fromIndex, toIndex);
        this._syncEngineTarget();
        this._recomposite();
        this.onDrawingChanged?.();
    }

    // ── Pointer handling ─────────────────────────────────────────────────────

    handlePointerDown(e) {
        const coords = this.getCanvasCoordinates(e);
        if (!coords) return;
        const { x, y } = coords;
        const pressure = e.pressure > 0 ? e.pressure : 1;

        this.isDrawing = true;
        this.lastPos = { x, y };
        this.shapeStart = { x, y };

        if (this.currentTool === 'pen' || this.currentTool === 'eraser') {
            this.stack.beginStroke({
                brushKey: this.currentBrush, color: this.currentColor,
                sizeMul: this.sizeMul, opacityMul: this.opacityMul,
                hardnessOverride: this.hardnessOverride, eraseMode: this.currentTool === 'eraser',
            });
            this.engine.setColor(this.currentColor);
            this.engine.setSizeMul(this.sizeMul);
            this.engine.setOpacityMul(this.opacityMul);
            this.engine.setHardnessOverride(this.hardnessOverride);
            this.engine.setEraseMode(this.currentTool === 'eraser');
            this.engine.beginStroke(x, y, pressure, 0, e.shiftKey);
            this.stack.appendSample(x, y, pressure, 0, e.shiftKey);
            this._recomposite();
        } else if (this.currentTool === 'rectangle' || this.currentTool === 'circle' || this.currentTool === 'line') {
            this.stack.beginShape({ tool: this.currentTool, x1: x, y1: y, color: this.currentColor, opacityMul: this.opacityMul, sizeMul: this.sizeMul });
            this._shapePreviewBaseline = this.stack.activeLayer.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
        }
    }

    handlePointerMove(e) {
        const coords = this.getCanvasCoordinates(e);

        if (!this.isDrawing) {
            this._updateHoverCursor(coords);
            return;
        }
        if (!coords) return;
        const { x, y } = coords;
        const pressure = e.pressure > 0 ? e.pressure : 1;

        switch (this.currentTool) {
            case 'pen':
            case 'eraser':
                this.engine.continueStroke(x, y, pressure, 0, e.shiftKey);
                this.stack.appendSample(x, y, pressure, 0, e.shiftKey);
                this._recomposite();
                break;
            case 'rectangle':
            case 'circle':
            case 'line':
                this.drawShapePreview(x, y);
                this._recomposite();
                break;
        }

        this.lastPos = { x, y };
    }

    handlePointerUp(e) {
        if (!this.isDrawing) return;
        const coords = this.getCanvasCoordinates(e) || this.lastPos;

        if (this.currentTool === 'pen' || this.currentTool === 'eraser') {
            this.engine.endStroke();
            this.stack.endStroke();
        } else if ((this.currentTool === 'rectangle' || this.currentTool === 'circle' || this.currentTool === 'line') && coords) {
            this.drawShape(coords.x, coords.y);
            this.stack.commitShape(coords.x, coords.y);
            this._shapePreviewBaseline = null;
        }

        this.isDrawing = false;
        this.lastPos = null;
        this._recomposite();

        if (this.onDrawingChanged) {
            this.onDrawingChanged();
        }
    }

    handlePointerLeave(e) {
        this._clearHoverCursor();
        this.handlePointerUp(e);
    }

    // ── Hover cursor (never touches the persistent drawing) ─────────────────

    _clearHoverCursor() {
        if (this.cursorCtx) this.cursorCtx.clearRect(0, 0, this.cursorCanvas.width, this.cursorCanvas.height);
    }

    _updateHoverCursor(coords) {
        if (!this.cursorCtx) return;
        this._clearHoverCursor();
        if (!coords || (this.currentTool !== 'pen' && this.currentTool !== 'eraser')) return;
        const brush = this.brushes[this.currentBrush];
        const radius = brush ? brush.getRadius({ pressure: 1 }) * this.sizeMul : 5 * this.sizeMul;
        this.cursorCtx.save();
        this.cursorCtx.strokeStyle = this.currentTool === 'eraser' ? 'rgba(255,255,255,0.85)' : this.currentColor;
        this.cursorCtx.lineWidth = 2;
        this.cursorCtx.globalAlpha = 0.8;
        this.cursorCtx.beginPath();
        this.cursorCtx.arc(coords.x, coords.y, Math.max(1, radius), 0, Math.PI * 2);
        this.cursorCtx.stroke();
        this.cursorCtx.restore();
    }

    // ── Shapes (line / rectangle / circle) ───────────────────────────────────

    drawShapePreview(x, y) {
        if (this._shapePreviewBaseline) {
            this.stack.activeLayer.ctx.putImageData(this._shapePreviewBaseline, 0, 0);
        }
        this._renderShape(this.stack.activeLayer.ctx, {
            tool: this.currentTool, x1: this.shapeStart.x, y1: this.shapeStart.y, x2: x, y2: y,
            color: this.currentColor, opacityMul: this.opacityMul, sizeMul: this.sizeMul,
        }, true);
    }

    drawShape(x, y) {
        if (this._shapePreviewBaseline) {
            this.stack.activeLayer.ctx.putImageData(this._shapePreviewBaseline, 0, 0);
        }
        this._renderShape(this.stack.activeLayer.ctx, {
            tool: this.currentTool, x1: this.shapeStart.x, y1: this.shapeStart.y, x2: x, y2: y,
            color: this.currentColor, opacityMul: this.opacityMul, sizeMul: this.sizeMul,
        }, false);
    }

    /** Pure shape rendering — used for both the live (dashed) preview and the committed/replayed final shape, onto any ctx. */
    _renderShape(ctx, { tool, x1, y1, x2, y2, color, opacityMul, sizeMul }, isPreview) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = opacityMul;
        ctx.lineWidth = Math.max(1, 6 * sizeMul);
        ctx.lineCap = 'round';
        ctx.setLineDash(isPreview ? [5, 5] : []);

        switch (tool) {
            case 'line':
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                break;

            case 'rectangle':
                ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
                break;

            case 'circle': {
                const radius = Math.hypot(x2 - x1, y2 - y1);
                ctx.beginPath();
                ctx.arc(x1, y1, radius, 0, Math.PI * 2);
                ctx.stroke();
                break;
            }
        }
        ctx.restore();
    }

    // ── Undo / redo / clear ───────────────────────────────────────────────────

    undo() {
        if (this.stack.undo()) {
            this._recomposite();
            this.onDrawingChanged?.();
        }
    }

    redo() {
        if (this.stack.redo()) {
            this._recomposite();
            this.onDrawingChanged?.();
        }
    }

    /** Clears the active layer only (transparently) — other layers and the slide's background/images are untouched. */
    clear() {
        this.stack.clearActiveLayer();
        this._recomposite();
        this.onDrawingChanged?.();
    }

    // ── Setters ──────────────────────────────────────────────────────────────

    setTool(tool) {
        this.currentTool = tool;
    }

    setColor(color) {
        this.currentColor = color;
        this.engine.setColor(color);
    }

    setSizeMul(k) {
        this.sizeMul = k;
    }

    setOpacityMul(k) {
        this.opacityMul = k;
    }

    /** @param {number|null} h - 0-1, or null to fall back to the active brush's own hardness. */
    setHardnessOverride(h) {
        this.hardnessOverride = h;
    }

    /** The hardness actually in effect right now — the override if set, else the current brush's own value. Lets the toolbar show a sensible slider position after switching presets. */
    getEffectiveHardness() {
        if (this.hardnessOverride != null) return this.hardnessOverride;
        return this.brushes[this.currentBrush]?.getHardness() ?? 0.8;
    }

    setBrushPreset(key) {
        if (!this.brushes[key]) return;
        this.currentBrush = key;
        this.engine.setBrush(this.brushes[key]);
        this.hardnessOverride = null; // switching brushes resets to that brush's own hardness
    }

    // ── Persistence ──────────────────────────────────────────────────────────

    getCanvasData() {
        return this.canvas.toDataURL();
    }

    toLayersJSON() {
        return this.stack.toJSON();
    }

    /** Replace the current layer stack with one loaded from Slide.drawingLayers (or null for a fresh blank stack). */
    async loadLayers(data) {
        const applyEntry = (layer, entry) => this._applyLogEntry(layer, entry);
        this.stack = data
            ? await PaintLayerStack.fromJSON(data, this.canvas.width, this.canvas.height, applyEntry)
            : new PaintLayerStack(this.canvas.width, this.canvas.height, applyEntry);
        this._syncEngineTarget();
        this._recomposite();
    }
}

// ============================================================================
// DRAWING TOOLBAR UI
// ============================================================================

export function createDrawingToolbar(drawingTools, container) {
    const toolbar = document.createElement('div');
    toolbar.id = 'drawing-toolbar';
    toolbar.style.cssText = `
        position: absolute;
        top: 80px;
        left: 20px;
        max-height: calc(100% - 100px);
        overflow-y: auto;
        background: rgba(0, 0, 0, 0.9);
        padding: 15px;
        border-radius: 8px;
        display: none;
        z-index: 2500;
        width: 220px;
        font-family: monospace;
        color: white;
    `;

    const sectionLabel = (text) => {
        const el = document.createElement('div');
        el.textContent = text;
        el.style.cssText = 'color: #aaa; margin: 10px 0 5px; font-size: 12px;';
        return el;
    };

    const smallBtn = (text, onclick) => {
        const btn = document.createElement('button');
        btn.textContent = text;
        btn.style.cssText = `
            margin: 2px; padding: 6px 10px; background: #333; color: white;
            border: 2px solid #555; border-radius: 4px; cursor: pointer;
            font-family: monospace; font-size: 12px;
        `;
        btn.onclick = onclick;
        return btn;
    };

    // ── Tools ────────────────────────────────────────────────────────────────
    const tools = [
        { id: 'pen', label: '✏️ Pen' },
        { id: 'eraser', label: '🧹 Eraser' },
        { id: 'line', label: '📏 Line' },
        { id: 'rectangle', label: '⬜ Rect' },
        { id: 'circle', label: '⭕ Circle' },
    ];
    const toolsDiv = document.createElement('div');
    tools.forEach(tool => {
        const btn = smallBtn(tool.label, () => { drawingTools.setTool(tool.id); updateActiveButtons(); });
        btn.dataset.tool = tool.id;
        toolsDiv.appendChild(btn);
    });
    toolbar.appendChild(toolsDiv);

    // ── Brush preset (pen/eraser only, but harmless to leave visible for shapes too) ──
    toolbar.appendChild(sectionLabel('Brush'));
    const brushDiv = document.createElement('div');
    [['pen', 'Pen'], ['charcoal', 'Charcoal'], ['blur', 'Blur']].forEach(([key, label]) => {
        const btn = smallBtn(label, () => { drawingTools.setBrushPreset(key); updateActiveButtons(); });
        btn.dataset.brush = key;
        brushDiv.appendChild(btn);
    });
    toolbar.appendChild(brushDiv);

    // ── Color ────────────────────────────────────────────────────────────────
    toolbar.appendChild(sectionLabel('Color'));
    const colorRow = document.createElement('div');
    colorRow.style.cssText = 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;';
    const colorPicker = document.createElement('input');
    colorPicker.type = 'color';
    colorPicker.value = drawingTools.currentColor;
    colorPicker.style.cssText = 'width: 36px; height: 28px; padding: 0; border: 2px solid #555; border-radius: 4px; cursor: pointer; background: none;';
    colorPicker.oninput = () => drawingTools.setColor(colorPicker.value);
    colorRow.appendChild(colorPicker);
    const swatches = ['#000000', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#ffffff'];
    swatches.forEach(color => {
        const btn = document.createElement('button');
        btn.style.cssText = `width: 22px; height: 22px; margin: 0; background: ${color}; border: 2px solid #888; border-radius: 4px; cursor: pointer;`;
        btn.onclick = () => { drawingTools.setColor(color); colorPicker.value = color; };
        colorRow.appendChild(btn);
    });
    toolbar.appendChild(colorRow);

    // ── Size ─────────────────────────────────────────────────────────────────
    // Log-scale: the slider's own domain is 0-1, mapped exponentially onto [SIZE_MIN, SIZE_MAX]
    // so that a given drag distance always changes size by the same *proportion* everywhere on
    // the slider, not the same absolute amount — the tiny end (0.2-0.5) and the huge end (4-8)
    // both stay reachable with normal drag precision, instead of being squeezed into a sliver.
    const SIZE_MIN = 0.2, SIZE_MAX = 8;
    const sizeToSliderPos = (size) => Math.log(size / SIZE_MIN) / Math.log(SIZE_MAX / SIZE_MIN);
    const sliderPosToSize = (t) => SIZE_MIN * Math.pow(SIZE_MAX / SIZE_MIN, t);

    toolbar.appendChild(sectionLabel('Size'));
    const sizeRow = document.createElement('div');
    sizeRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';
    const sizeSlider = document.createElement('input');
    sizeSlider.type = 'range';
    sizeSlider.min = '0'; sizeSlider.max = '1'; sizeSlider.step = '0.001';
    sizeSlider.value = String(sizeToSliderPos(drawingTools.sizeMul));
    sizeSlider.style.flex = '1';
    const sizeLabel = document.createElement('span');
    sizeLabel.style.cssText = 'width: 30px; text-align: right; font-size: 12px; color: #ccc;';
    sizeLabel.textContent = drawingTools.sizeMul.toFixed(1);
    sizeSlider.oninput = () => {
        const size = sliderPosToSize(Number(sizeSlider.value));
        drawingTools.setSizeMul(size);
        sizeLabel.textContent = size.toFixed(1);
    };
    sizeRow.appendChild(sizeSlider);
    sizeRow.appendChild(sizeLabel);
    toolbar.appendChild(sizeRow);

    // ── Opacity ──────────────────────────────────────────────────────────────
    toolbar.appendChild(sectionLabel('Opacity'));
    const opacityRow = document.createElement('div');
    opacityRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';
    const opacitySlider = document.createElement('input');
    opacitySlider.type = 'range';
    opacitySlider.min = '0.05'; opacitySlider.max = '1'; opacitySlider.step = '0.05';
    opacitySlider.value = String(drawingTools.opacityMul);
    opacitySlider.style.flex = '1';
    const opacityLabel = document.createElement('span');
    opacityLabel.style.cssText = 'width: 30px; text-align: right; font-size: 12px; color: #ccc;';
    opacityLabel.textContent = Number(opacitySlider.value).toFixed(2);
    opacitySlider.oninput = () => {
        drawingTools.setOpacityMul(Number(opacitySlider.value));
        opacityLabel.textContent = Number(opacitySlider.value).toFixed(2);
    };
    opacityRow.appendChild(opacitySlider);
    opacityRow.appendChild(opacityLabel);
    toolbar.appendChild(opacityRow);

    // ── Hardness (edge softness — most noticeable on the Blur/smudge preset) ──
    toolbar.appendChild(sectionLabel('Hardness'));
    const hardnessRow = document.createElement('div');
    hardnessRow.style.cssText = 'display: flex; align-items: center; gap: 8px;';
    const hardnessSlider = document.createElement('input');
    hardnessSlider.type = 'range';
    hardnessSlider.min = '0'; hardnessSlider.max = '1'; hardnessSlider.step = '0.05';
    hardnessSlider.value = String(drawingTools.getEffectiveHardness());
    hardnessSlider.style.flex = '1';
    const hardnessLabel = document.createElement('span');
    hardnessLabel.style.cssText = 'width: 30px; text-align: right; font-size: 12px; color: #ccc;';
    hardnessLabel.textContent = Number(hardnessSlider.value).toFixed(2);
    hardnessSlider.oninput = () => {
        drawingTools.setHardnessOverride(Number(hardnessSlider.value));
        hardnessLabel.textContent = Number(hardnessSlider.value).toFixed(2);
    };
    hardnessRow.appendChild(hardnessSlider);
    hardnessRow.appendChild(hardnessLabel);
    toolbar.appendChild(hardnessRow);

    // ── Layers ───────────────────────────────────────────────────────────────
    toolbar.appendChild(sectionLabel('Layers'));
    const layersDiv = document.createElement('div');
    toolbar.appendChild(layersDiv);
    const addLayerBtn = smallBtn('+ Add Layer', () => { drawingTools.addLayer(); rebuildLayersPanel(); });
    addLayerBtn.style.width = '100%';
    addLayerBtn.style.boxSizing = 'border-box';
    toolbar.appendChild(addLayerBtn);

    function rebuildLayersPanel() {
        layersDiv.innerHTML = '';
        const stack = drawingTools.stack;
        // Show topmost-drawn layer first (reverse of draw order), matching typical paint-app layer lists.
        for (let i = stack.layers.length - 1; i >= 0; i--) {
            const layer = stack.layers[i];
            const row = document.createElement('div');
            row.style.cssText = `
                display: flex; align-items: center; gap: 4px; padding: 3px 4px; margin-bottom: 2px;
                border-radius: 3px; cursor: pointer;
                background: ${i === stack.activeLayerIndex ? 'rgba(14,99,156,0.5)' : 'rgba(255,255,255,0.05)'};
            `;
            row.onclick = (e) => {
                if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
                drawingTools.setActiveLayerIndex(i);
                rebuildLayersPanel();
            };

            const visCb = document.createElement('input');
            visCb.type = 'checkbox';
            visCb.checked = layer.visible;
            visCb.onclick = (e) => { e.stopPropagation(); drawingTools.setLayerVisible(i, visCb.checked); };
            row.appendChild(visCb);

            const nameSpan = document.createElement('span');
            nameSpan.textContent = layer.name;
            nameSpan.style.cssText = 'flex: 1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
            row.appendChild(nameSpan);

            const opSlider = document.createElement('input');
            opSlider.type = 'range';
            opSlider.min = '0'; opSlider.max = '1'; opSlider.step = '0.05';
            opSlider.value = String(layer.opacity);
            opSlider.style.width = '40px';
            opSlider.title = 'Layer opacity';
            opSlider.oninput = (e) => { e.stopPropagation(); drawingTools.setLayerOpacity(i, Number(opSlider.value)); };
            opSlider.onclick = (e) => e.stopPropagation();
            row.appendChild(opSlider);

            const upBtn = document.createElement('button');
            upBtn.textContent = '▲';
            upBtn.disabled = i === stack.layers.length - 1;
            upBtn.style.cssText = 'padding: 1px 4px; font-size: 10px; cursor: pointer;';
            upBtn.onclick = (e) => { e.stopPropagation(); drawingTools.moveLayer(i, i + 1); rebuildLayersPanel(); };
            row.appendChild(upBtn);

            const downBtn = document.createElement('button');
            downBtn.textContent = '▼';
            downBtn.disabled = i === 0;
            downBtn.style.cssText = 'padding: 1px 4px; font-size: 10px; cursor: pointer;';
            downBtn.onclick = (e) => { e.stopPropagation(); drawingTools.moveLayer(i, i - 1); rebuildLayersPanel(); };
            row.appendChild(downBtn);

            const delBtn = document.createElement('button');
            delBtn.textContent = '✕';
            delBtn.disabled = stack.layers.length <= 1;
            delBtn.style.cssText = 'padding: 1px 4px; font-size: 10px; cursor: pointer;';
            delBtn.onclick = (e) => { e.stopPropagation(); drawingTools.removeLayer(i); rebuildLayersPanel(); };
            row.appendChild(delBtn);

            layersDiv.appendChild(row);
        }
    }

    // ── Actions ──────────────────────────────────────────────────────────────
    const actionsDiv = document.createElement('div');
    actionsDiv.style.marginTop = '10px';
    const actions = [
        { label: '↶ Undo', action: () => drawingTools.undo() },
        { label: '↷ Redo', action: () => drawingTools.redo() },
        { label: '🗑️ Clear layer', action: () => drawingTools.clear(), title: 'Clears the active layer only — other layers and the slide\'s background/images are untouched' },
    ];
    actions.forEach(({ label, action, title }) => {
        const btn = document.createElement('button');
        btn.textContent = label;
        if (title) btn.title = title;
        btn.style.cssText = `
            margin: 2px; padding: 8px 12px; background: #0e639c; color: white;
            border: none; border-radius: 4px; cursor: pointer; font-family: monospace;
        `;
        btn.onclick = action;
        actionsDiv.appendChild(btn);
    });
    toolbar.appendChild(actionsDiv);

    function updateActiveButtons() {
        if (!drawingTools) return;
        toolsDiv.querySelectorAll('button').forEach(btn => {
            const active = btn.dataset.tool === drawingTools.currentTool;
            btn.style.background = active ? '#0e639c' : '#333';
            btn.style.borderColor = active ? '#1177bb' : '#555';
        });
        brushDiv.querySelectorAll('button').forEach(btn => {
            const active = btn.dataset.brush === drawingTools.currentBrush;
            btn.style.background = active ? '#0e639c' : '#333';
            btn.style.borderColor = active ? '#1177bb' : '#555';
        });
        // Switching brush presets resets to that brush's own hardness — reflect it in the slider.
        const effectiveHardness = drawingTools.getEffectiveHardness();
        hardnessSlider.value = String(effectiveHardness);
        hardnessLabel.textContent = effectiveHardness.toFixed(2);
    }

    if (drawingTools) updateActiveButtons();
    rebuildLayersPanel();

    container.appendChild(toolbar);

    toolbar.updateActiveButton = updateActiveButtons;
    toolbar.rebuildLayersPanel = rebuildLayersPanel;

    return toolbar;
}
