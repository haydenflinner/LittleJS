/**
 * PaintLayerStack — a small, renderer-agnostic layer stack for drawing on a plain 2D canvas.
 *
 * Deliberately NOT coupled to any specific brush engine, host UI, or app: it just manages an
 * ordered list of per-layer canvases (visibility, opacity, add/remove/reorder), undo/redo of
 * whatever pixel edits a caller makes to the active layer, compositing to a display canvas,
 * and JSON persistence.
 *
 * Undo/redo is event-sourced rather than raw-pixel-snapshot based: each stroke/shape/clear is
 * appended to a small chronological log (one entry per gesture, holding the pointer samples
 * that drove it — not one entry per rendered dab, which is far more data than needed since a
 * caller's own stroke-interpolation is a pure function of consecutive samples). Undo restores
 * the affected layer's one checkpoint (taken when the layer was created or decoded from a
 * saved `dataUrl`) and replays every still-applied log entry for that layer, in order; redo
 * just re-applies the one entry that was undone. This replaces holding up to 50 full-canvas
 * `ImageData` snapshots (~8MB each) with one snapshot per layer plus a log of small records —
 * cheap regardless of session length for anything a human can actually draw in one sitting, so
 * there's no periodic re-checkpointing (the log is never proactively trimmed against a newer
 * checkpoint) — that's a reasonable place to add one later if it's ever actually needed.
 *
 * Actually *rendering* one log entry is supplied by the caller as `applyEntry(layer, entry)` —
 * this module doesn't know about brush engines or presets (kept renderer-agnostic, see above),
 * so replay is delegated to whoever does (DrawingTools, via MyPaintEngine).
 */

export class PaintLayer {
    constructor(name, width, height) {
        this.name = name;
        this.visible = true;
        this.opacity = 1;
        this.canvas = document.createElement('canvas');
        this.canvas.width = width;
        this.canvas.height = height;
        this.ctx = this.canvas.getContext('2d');
        this.checkpoint = null; // ImageData the undo log replays forward from; see PaintLayerStack.
    }
}

export class PaintLayerStack {
    /** @param {(layer: PaintLayer, entry: object) => void} [applyEntry] - renders one log entry onto a layer; see file header. */
    constructor(width, height, applyEntry = null) {
        this.width = width;
        this.height = height;
        this.layers = [new PaintLayer('Layer 1', width, height)];
        this.activeLayerIndex = 0;
        this._applyEntry = applyEntry;

        // Chronological log of every stroke/shape/clear across all layers (undo always targets
        // the most recent action regardless of which layer it touched, matching a plain "undo
        // my last action" UX). logCursor marks how many entries from the start are currently
        // applied; entries at/after it were undone and stay redoable until a new entry is
        // committed, which discards them (standard branching undo/redo semantics).
        this.log = [];
        this.logCursor = 0;
        this._pendingEntry = null; // being built up by beginStroke/appendSample or beginShape/commitShape

        this._checkpointLayer(this.activeLayer);
    }

    get activeLayer() { return this.layers[this.activeLayerIndex]; }

    _checkpointLayer(layer) {
        layer.checkpoint = layer.ctx.getImageData(0, 0, this.width, this.height);
    }

    setActiveLayerIndex(i) {
        if (i >= 0 && i < this.layers.length) this.activeLayerIndex = i;
    }

    addLayer(name) {
        const layer = new PaintLayer(name || `Layer ${this.layers.length + 1}`, this.width, this.height);
        this._checkpointLayer(layer); // blank
        this.layers.push(layer);
        this.activeLayerIndex = this.layers.length - 1;
        return layer;
    }

    /** Refuses to remove the last remaining layer — a stack always has at least one. */
    removeLayer(index) {
        if (this.layers.length <= 1 || index < 0 || index >= this.layers.length) return;
        this.layers.splice(index, 1);
        this.activeLayerIndex = Math.max(0, Math.min(this.activeLayerIndex, this.layers.length - 1));
        // Log entries reference layers by index; once the list is restructured those indices
        // no longer mean what they did, so drop history rather than risk replaying onto the
        // wrong (now-shifted) layer.
        this._resetLog();
    }

    setLayerVisible(index, visible) {
        if (this.layers[index]) this.layers[index].visible = !!visible;
    }

    setLayerOpacity(index, opacity) {
        if (this.layers[index]) this.layers[index].opacity = Math.max(0, Math.min(1, opacity));
    }

    moveLayer(fromIndex, toIndex) {
        if (fromIndex < 0 || fromIndex >= this.layers.length) return;
        toIndex = Math.max(0, Math.min(toIndex, this.layers.length - 1));
        if (fromIndex === toIndex) return;
        const wasActive = this.activeLayerIndex === fromIndex;
        const [layer] = this.layers.splice(fromIndex, 1);
        this.layers.splice(toIndex, 0, layer);
        if (wasActive) this.activeLayerIndex = toIndex;
        this._resetLog();
    }

    _resetLog() {
        this.log = [];
        this.logCursor = 0;
        this._pendingEntry = null;
    }

    // ── Log entry capture ────────────────────────────────────────────────────
    // A caller wraps a gesture with begin.../commit (or .../end...), e.g.:
    //   stack.beginStroke({brushKey, color, ...}); stack.appendSample(x, y, ...); ...; stack.endStroke();

    beginStroke(params) {
        this._pendingEntry = { type: 'stroke', layerIndex: this.activeLayerIndex, ...params, samples: [] };
    }

    appendSample(x, y, pressure, tilt, useMetaBrush) {
        this._pendingEntry?.samples.push({ x, y, pressure, tilt, useMetaBrush });
    }

    endStroke() {
        this._commitEntry();
    }

    beginShape(params) {
        this._pendingEntry = { type: 'shape', layerIndex: this.activeLayerIndex, ...params };
    }

    /** Live preview redraws (drawShapePreview) happen entirely outside the log — only the final endpoint gets committed. */
    commitShape(x2, y2) {
        if (this._pendingEntry) { this._pendingEntry.x2 = x2; this._pendingEntry.y2 = y2; }
        this._commitEntry();
    }

    _commitEntry() {
        if (!this._pendingEntry) return;
        // A new entry invalidates anything currently redoable.
        if (this.logCursor < this.log.length) this.log.length = this.logCursor;
        this.log.push(this._pendingEntry);
        this.logCursor = this.log.length;
        this._pendingEntry = null;
    }

    /** Clears the active layer transparently (not an opaque fill) — logged as an undoable entry. */
    clearActiveLayer() {
        if (this.logCursor < this.log.length) this.log.length = this.logCursor;
        this.log.push({ type: 'clear', layerIndex: this.activeLayerIndex });
        this.logCursor = this.log.length;
        this.activeLayer.ctx.clearRect(0, 0, this.width, this.height);
    }

    // ── Undo/redo ────────────────────────────────────────────────────────────

    undo() {
        if (this.logCursor === 0) return false;
        this.logCursor--;
        this._replayLayer(this.log[this.logCursor].layerIndex);
        return true;
    }

    redo() {
        if (this.logCursor >= this.log.length) return false;
        const entry = this.log[this.logCursor];
        this.logCursor++;
        const layer = this.layers[entry.layerIndex];
        if (layer) this._applyEntry?.(layer, entry);
        return true;
    }

    /** Restore layerIndex's checkpoint, then replay every currently-applied (< logCursor) entry touching it, in order. */
    _replayLayer(layerIndex) {
        const layer = this.layers[layerIndex];
        if (!layer) return;
        layer.ctx.putImageData(layer.checkpoint, 0, 0);
        for (let i = 0; i < this.logCursor; i++) {
            const entry = this.log[i];
            if (entry.layerIndex === layerIndex) this._applyEntry?.(layer, entry);
        }
    }

    // ── Compositing ──────────────────────────────────────────────────────────

    compositeTo(ctx, width = this.width, height = this.height) {
        ctx.clearRect(0, 0, width, height);
        for (const layer of this.layers) {
            if (!layer.visible || layer.opacity <= 0) continue;
            ctx.save();
            ctx.globalAlpha = layer.opacity;
            ctx.drawImage(layer.canvas, 0, 0, width, height);
            ctx.restore();
        }
    }

    // ── Persistence ──────────────────────────────────────────────────────────

    toJSON() {
        return {
            activeLayerIndex: this.activeLayerIndex,
            layers: this.layers.map(l => ({
                name: l.name,
                visible: l.visible,
                opacity: l.opacity,
                dataUrl: l.canvas.toDataURL('image/png'),
            })),
        };
    }

    static async fromJSON(data, width, height, applyEntry = null) {
        const stack = new PaintLayerStack(width, height, applyEntry);
        if (!data || !Array.isArray(data.layers) || data.layers.length === 0) return stack;
        stack.layers = await Promise.all(data.layers.map(async (l) => {
            const layer = new PaintLayer(l.name || 'Layer', width, height);
            layer.visible = l.visible !== false;
            layer.opacity = typeof l.opacity === 'number' ? l.opacity : 1;
            if (l.dataUrl) {
                await new Promise((resolve) => {
                    const img = new Image();
                    img.onload = () => { layer.ctx.drawImage(img, 0, 0, width, height); resolve(); };
                    img.onerror = () => resolve(); // corrupt/missing image data — leave the layer blank rather than fail the whole load
                    img.src = l.dataUrl;
                });
            }
            stack._checkpointLayer(layer); // checkpoint AFTER decode, so undo can always get back to "as loaded"
            return layer;
        }));
        stack.activeLayerIndex = Math.max(0, Math.min(data.activeLayerIndex ?? 0, stack.layers.length - 1));
        return stack;
    }
}
