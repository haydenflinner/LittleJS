/**
 * MyPaint Brush Engine
 *
 * Simplified implementation of MyPaint brush system
 * Supports:
 * - Pressure-sensitive size and opacity
 * - Tilt-based angle
 * - Brush textures
 * - Dynamic curves
 */

export class MyPaintBrush {
    constructor(brushData) {
        this.data = brushData;
        this.settings = brushData.settings || {};
        this.name = brushData.parent_brush_name || "Unnamed";
        this.texture = null;
    }

    static async loadFromFile(mybPath) {
        const response = await fetch(mybPath);
        const data = await response.json();
        const brush = new MyPaintBrush(data);

        // Try to load texture if it exists
        const texturePath = mybPath.replace('.myb', '_prev.png');
        try {
            const img = new Image();
            img.src = texturePath;
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => resolve(); // Ignore texture errors
            });
            if (img.complete && img.width > 0) {
                brush.texture = img;
            }
        } catch (e) {
            // No texture, use circular dab
        }

        return brush;
    }

    // Get setting value
    getSetting(name, defaultValue = 0) {
        const setting = this.settings[name];
        if (!setting) return defaultValue;
        return setting.base_value !== undefined ? setting.base_value : defaultValue;
    }

    // Evaluate setting with inputs (e.g., pressure)
    evaluateSetting(name, inputs = {}) {
        const setting = this.settings[name];
        if (!setting) return 0;

        let value = setting.base_value || 0;

        // Apply input curves
        if (setting.inputs) {
            for (const [inputName, curve] of Object.entries(setting.inputs)) {
                if (curve && Array.isArray(curve) && inputs[inputName] !== undefined) {
                    const inputValue = inputs[inputName];
                    const curveValue = this.interpolateCurve(curve, inputValue);
                    value += curveValue;
                }
            }
        }

        return value;
    }

    // Interpolate value from curve (linear interpolation between points)
    interpolateCurve(curve, x) {
        if (!curve || curve.length === 0) return 0;
        if (curve.length === 1) return curve[0][1];

        // Find the two points to interpolate between
        for (let i = 0; i < curve.length - 1; i++) {
            const [x1, y1] = curve[i];
            const [x2, y2] = curve[i + 1];

            if (x >= x1 && x <= x2) {
                // Linear interpolation
                const t = (x - x1) / (x2 - x1);
                return y1 + t * (y2 - y1);
            }
        }

        // If x is outside curve range, use closest endpoint
        if (x < curve[0][0]) return curve[0][1];
        return curve[curve.length - 1][1];
    }

    // Calculate brush radius for given inputs
    getRadius(inputs = {}) {
        const baseRadius = this.getSetting('radius_logarithmic', 1.0);
        const radiusModifier = this.evaluateSetting('radius_logarithmic', inputs);

        // Convert from logarithmic to pixel radius
        // MyPaint uses log scale: radius = exp(radius_log)
        const radius = Math.exp(baseRadius + radiusModifier);

        // Clamp to reasonable range
        return Math.max(0.5, Math.min(500, radius));
    }

    // Calculate opacity for given inputs
    getOpacity(inputs = {}) {
        const baseOpacity = this.getSetting('opaque', 1.0);
        const opacityModifier = this.evaluateSetting('opaque', inputs);
        const opacityMultiply = this.evaluateSetting('opaque_multiply', inputs);

        let opacity = baseOpacity + opacityModifier;
        opacity *= (1.0 + opacityMultiply);

        // Linearize if needed
        const linearize = this.getSetting('opaque_linearize', 0);
        if (linearize > 0) {
            opacity = opacity * (1.0 - linearize) + Math.sqrt(opacity) * linearize;
        }

        return Math.max(0, Math.min(1, opacity));
    }

    // Get hardness (edge softness)
    getHardness() {
        return this.getSetting('hardness', 0.8);
    }

    // How much this brush smudges existing canvas content instead of laying down fresh color
    // (0 = pure paint, 1 = pure smudge — the "blur" preset ships with smudge: 1.0).
    getSmudge(inputs = {}) {
        const base = this.getSetting('smudge', 0);
        const mod = this.evaluateSetting('smudge', inputs);
        return Math.max(0, Math.min(1, base + mod));
    }

    // Get dabs per second
    getDabsPerSecond() {
        return this.getSetting('dabs_per_second', 50);
    }

    // Check if this is an eraser brush
    isEraser() {
        return this.getSetting('eraser', 0) > 0.5;
    }
}

export class MyPaintEngine {
    constructor(canvas, color = '#000000') {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.color = color;
        this.brush = null;

        // User-controlled multipliers on top of the brush's own curves, so size/opacity stay
        // predictable across different brush presets (same idea as evalWorld's getMypaintDabParams).
        this.sizeMul = 1;
        this.opacityMul = 1;
        // null = use the active brush's own hardness curve; otherwise overrides it (0-1).
        this.hardnessOverride = null;
        // Forces destination-out compositing regardless of the active brush's own eraser flag,
        // so "eraser" can just be a mode toggle rather than needing a dedicated eraser brush.
        this.eraseMode = false;

        // Stroke state
        this.isDrawing = false;
        this.lastPos = null;
        this.lastTime = null;
        this.strokePoints = [];
        // Position of the previous dab, used to drag ("smudge") existing canvas content forward
        // into the next dab — see drawDab(). Reset at the start of every stroke.
        this._lastDabPos = null;
    }

    setBrush(brush) {
        this.brush = brush;
    }

    setColor(color) {
        this.color = color;
    }

    setSizeMul(k) {
        this.sizeMul = Math.max(0.05, k);
    }

    setOpacityMul(k) {
        this.opacityMul = Math.max(0, Math.min(1, k));
    }

    /** @param {number|null} h - 0-1 to override the active brush's hardness, or null to use its own curve. */
    setHardnessOverride(h) {
        this.hardnessOverride = h == null ? null : Math.max(0, Math.min(1, h));
    }

    setEraseMode(enabled) {
        this.eraseMode = !!enabled;
    }

    beginStroke(x, y, pressure = 1.0, tilt = 0, useMetaBrush = false) {
        if (!this.brush) return;

        this.isDrawing = true;
        this.lastPos = { x, y, pressure, tilt };
        this.lastTime = Date.now();
        this.strokePoints = [{ x, y, pressure, tilt, time: this.lastTime }];
        this._lastDabPos = null; // nothing to drag from yet at the start of a stroke

        // Draw first dab
        this.drawDab(x, y, pressure, tilt, useMetaBrush);
    }

    continueStroke(x, y, pressure = 1.0, tilt = 0, useMetaBrush = false) {
        if (!this.isDrawing || !this.brush || !this.lastPos) return;

        const now = Date.now();
        const dt = (now - this.lastTime) / 1000; // seconds
        this.lastTime = now;

        // Calculate distance
        const dx = x - this.lastPos.x;
        const dy = y - this.lastPos.y;
        const dist = Math.sqrt(dx * dx + dy * dy);

        // Calculate how many dabs to draw based on distance and brush settings
        const radius = this.brush.getRadius({ pressure }) * this.sizeMul;
        const dabSpacing = radius * 0.25; // Dabs overlap for smooth strokes
        const numDabs = Math.max(1, Math.ceil(dist / dabSpacing));

        // Draw interpolated dabs
        for (let i = 1; i <= numDabs; i++) {
            const t = i / numDabs;
            const dabX = this.lastPos.x + dx * t;
            const dabY = this.lastPos.y + dy * t;
            const dabPressure = this.lastPos.pressure + (pressure - this.lastPos.pressure) * t;
            const dabTilt = this.lastPos.tilt + (tilt - this.lastPos.tilt) * t;

            this.drawDab(dabX, dabY, dabPressure, dabTilt, useMetaBrush);
        }

        this.lastPos = { x, y, pressure, tilt };
        this.strokePoints.push({ x, y, pressure, tilt, time: now });
    }

    endStroke() {
        this.isDrawing = false;
        this.lastPos = null;
        this.strokePoints = [];
        this._lastDabPos = null;
    }

    /**
     * Paint one dab. By default renders the "real" brush — a procedural soft-edged dab driven
     * by the brush's own radius/opacity/hardness curves, same as MyPaint actually paints with.
     * A brush with a nonzero `smudge` setting (e.g. the "blur" preset) drags existing canvas
     * content from the previous dab position into this one instead of laying down fresh
     * pigment — like smudging wet paint with a finger — blended with normal painting in
     * proportion to the smudge amount.
     * @param {boolean} useMetaBrush - when true, stamps the brush's `_prev.png` preview image
     *   instead — a human-readable thumbnail of the brush, not real dab content. Useful as a
     *   deliberate stylistic option (e.g. held via Shift), not the default painting behavior.
     */
    drawDab(x, y, pressure, tilt, useMetaBrush = false) {
        const inputs = { pressure, tilt };

        const radius = this.brush.getRadius(inputs) * this.sizeMul;
        const opacity = this.brush.getOpacity(inputs) * this.opacityMul;
        const hardness = this.hardnessOverride ?? this.brush.getHardness();
        const isErasing = this.eraseMode || this.brush.isEraser();
        // Smudging and erasing are contradictory modes — erasing always wins.
        const smudge = isErasing ? 0 : this.brush.getSmudge(inputs);

        this.ctx.save();
        this.ctx.globalCompositeOperation = isErasing ? 'destination-out' : 'source-over';

        if (useMetaBrush && this.brush.texture && this.brush.texture.complete) {
            // Meta-brush: stamp the brush's preview thumbnail image itself.
            this.ctx.globalAlpha = opacity;
            this.ctx.drawImage(
                this.brush.texture,
                x - radius,
                y - radius,
                radius * 2,
                radius * 2
            );
        } else {
            if (smudge > 0 && this._lastDabPos) {
                this.ctx.save();
                this.ctx.beginPath();
                this.ctx.arc(x, y, radius, 0, Math.PI * 2);
                this.ctx.clip();
                this.ctx.globalAlpha = opacity * smudge;
                const { x: sx, y: sy } = this._lastDabPos;
                this.ctx.drawImage(this.canvas, sx - radius, sy - radius, radius * 2, radius * 2, x - radius, y - radius, radius * 2, radius * 2);
                this.ctx.restore();
            }

            if (smudge < 1) {
                // Real brush: procedural circular dab with hardness-based falloff.
                this.ctx.globalAlpha = opacity * (1 - smudge);
                const gradient = this.ctx.createRadialGradient(x, y, 0, x, y, radius);

                if (hardness >= 1.0) {
                    // Hard edge
                    gradient.addColorStop(0, this.color);
                    gradient.addColorStop(1, this.color);
                } else {
                    // Soft edge
                    const hardRadius = hardness;
                    gradient.addColorStop(0, this.color);
                    gradient.addColorStop(hardRadius, this.color);

                    // Fade to transparent
                    const fadeColor = this.color.replace('rgb', 'rgba').replace(')', ', 0)');
                    gradient.addColorStop(1, fadeColor.includes('rgba') ? fadeColor : this.color + '00');
                }

                this.ctx.fillStyle = gradient;
                this.ctx.beginPath();
                this.ctx.arc(x, y, radius, 0, Math.PI * 2);
                this.ctx.fill();
            }
        }

        this.ctx.restore();
        this._lastDabPos = { x, y };
    }
}

// Brush library manager
export class MyPaintBrushLibrary {
    constructor(basePath = '/assets/mypaint-brushes/brushes/') {
        this.basePath = basePath;
        this.brushes = new Map();
        this.categories = [];
    }

    async loadCategory(categoryName) {
        const categoryPath = this.basePath + categoryName + '/';

        // Try to fetch the directory listing
        // Note: This requires the brushes to be served statically
        // For now, we'll hardcode some popular brushes

        const brushes = [];
        const brushFiles = await this.discoverBrushes(categoryPath);

        for (const file of brushFiles) {
            try {
                const brush = await MyPaintBrush.loadFromFile(categoryPath + file);
                brushes.push(brush);
                this.brushes.set(categoryName + '/' + file, brush);
            } catch (e) {
                console.warn('Failed to load brush:', file, e);
            }
        }

        if (!this.categories.includes(categoryName)) {
            this.categories.push(categoryName);
        }

        return brushes;
    }

    async discoverBrushes(path) {
        // This is a simplified version - in production you'd need a server endpoint
        // that lists directory contents, or a manifest file
        // For now, return common brush names
        return [
            'brush.myb',
            'pen.myb',
            'pencil.myb',
            'marker.myb',
            'charcoal.myb',
            'ink.myb'
        ];
    }

    getBrush(name) {
        return this.brushes.get(name);
    }

    getAllBrushes() {
        return Array.from(this.brushes.values());
    }
}
