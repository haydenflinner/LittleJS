/**
 * Pressure-Sensitive Drawing Integration
 *
 * Wraps the canvas with Pointer Events API support for:
 * - Stylus pressure
 * - Tilt (angle)
 * - Touch vs pen detection
 */

import { MyPaintEngine, MyPaintBrush, MyPaintBrushLibrary } from './myPaintBrush.js';

export class PressureSensitiveDrawing {
    constructor(canvas, onDrawingChanged) {
        this.canvas = canvas;
        this.onDrawingChanged = onDrawingChanged;

        // MyPaint engine
        this.engine = new MyPaintEngine(canvas);
        this.brushLibrary = new MyPaintBrushLibrary('../../assets/mypaint-brushes/brushes/');

        // Drawing state
        this.isDrawing = false;
        this.currentPointerId = null;

        // Default brush (will be replaced when brushes load)
        this.currentBrush = null;
        this.currentColor = '#000000';

        // Setup event listeners (using Pointer Events for pressure)
        this.setupPointerEvents();

        // Load default brushes
        this.loadDefaultBrushes();
    }

    setupPointerEvents() {
        // Use pointer events instead of mouse events for pressure support
        this.canvas.addEventListener('pointerdown', this.handlePointerDown.bind(this));
        this.canvas.addEventListener('pointermove', this.handlePointerMove.bind(this));
        this.canvas.addEventListener('pointerup', this.handlePointerUp.bind(this));
        this.canvas.addEventListener('pointercancel', this.handlePointerUp.bind(this));
        this.canvas.addEventListener('pointerleave', this.handlePointerUp.bind(this));
    }

    async loadDefaultBrushes() {
        try {
            // Load classic brushes
            const brushes = await this.brushLibrary.loadCategory('classic');
            if (brushes.length > 0) {
                this.setBrush(brushes[0]);
            }
        } catch (e) {
            console.warn('Failed to load MyPaint brushes:', e);
            // Create a simple default brush
            this.createDefaultBrush();
        }
    }

    createDefaultBrush() {
        // Create a simple default brush when MyPaint brushes can't load
        const defaultBrushData = {
            parent_brush_name: "default",
            settings: {
                radius_logarithmic: { base_value: 1.5, inputs: {} },
                opaque: { base_value: 1.0, inputs: {} },
                hardness: { base_value: 0.8, inputs: {} }
            }
        };
        this.currentBrush = new MyPaintBrush(defaultBrushData);
        this.engine.setBrush(this.currentBrush);
    }

    setBrush(brush) {
        this.currentBrush = brush;
        this.engine.setBrush(brush);
    }

    setColor(color) {
        this.currentColor = color;
        this.engine.setColor(color);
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
        const pointerX = e.clientX - rect.left - offsetX;
        const pointerY = e.clientY - rect.top - offsetY;

        // Check if pointer is outside the rendered canvas
        if (pointerX < 0 || pointerX > renderWidth || pointerY < 0 || pointerY > renderHeight) {
            return null;
        }

        // Convert to canvas coordinates
        const x = (pointerX / renderWidth) * this.canvas.width;
        const y = (pointerY / renderHeight) * this.canvas.height;

        return { x, y };
    }

    handlePointerDown(e) {
        if (this.isDrawing) return; // Already drawing with another pointer

        e.preventDefault();
        e.stopPropagation();

        const coords = this.getCanvasCoordinates(e);
        if (!coords) return;

        this.isDrawing = true;
        this.currentPointerId = e.pointerId;

        // Capture this pointer
        this.canvas.setPointerCapture(e.pointerId);

        // Extract pressure and tilt
        const pressure = e.pressure || 0.5; // Default to 0.5 if no pressure
        const tiltX = e.tiltX || 0;
        const tiltY = e.tiltY || 0;
        const tilt = Math.sqrt(tiltX * tiltX + tiltY * tiltY);

        console.log('Pointer down:', {
            type: e.pointerType,
            pressure,
            tilt,
            isPen: e.pointerType === 'pen'
        });

        this.engine.beginStroke(coords.x, coords.y, pressure, tilt);
    }

    handlePointerMove(e) {
        if (!this.isDrawing || e.pointerId !== this.currentPointerId) return;

        e.preventDefault();
        e.stopPropagation();

        const coords = this.getCanvasCoordinates(e);
        if (!coords) return;

        const pressure = e.pressure || 0.5;
        const tiltX = e.tiltX || 0;
        const tiltY = e.tiltY || 0;
        const tilt = Math.sqrt(tiltX * tiltX + tiltY * tiltY);

        this.engine.continueStroke(coords.x, coords.y, pressure, tilt);
    }

    handlePointerUp(e) {
        if (!this.isDrawing || e.pointerId !== this.currentPointerId) return;

        e.preventDefault();
        e.stopPropagation();

        this.isDrawing = false;
        this.currentPointerId = null;

        // Release pointer capture
        this.canvas.releasePointerCapture(e.pointerId);

        this.engine.endStroke();

        if (this.onDrawingChanged) {
            this.onDrawingChanged();
        }
    }

    // Get canvas data URL for saving
    getCanvasData() {
        return this.canvas.toDataURL();
    }

    // Undo/redo (simplified - would need full implementation)
    undo() {
        console.warn('Undo not yet implemented for MyPaint brushes');
    }

    redo() {
        console.warn('Redo not yet implemented for MyPaint brushes');
    }

    // Clear canvas
    clear() {
        const ctx = this.canvas.getContext('2d');
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        if (this.onDrawingChanged) {
            this.onDrawingChanged();
        }
    }
}

// Create brush selector UI
export function createMyPaintBrushSelector(pressureDrawing, container) {
    const selector = document.createElement('div');
    selector.id = 'mypaint-brush-selector';
    selector.style.cssText = `
        position: absolute;
        top: 80px;
        left: 20px;
        background: rgba(0, 0, 0, 0.9);
        padding: 15px;
        border-radius: 8px;
        display: none;
        z-index: 2500;
        max-height: 600px;
        overflow-y: auto;
    `;

    const title = document.createElement('div');
    title.textContent = 'MyPaint Brushes';
    title.style.cssText = 'color: white; margin-bottom: 10px; font-family: monospace; font-weight: bold;';
    selector.appendChild(title);

    // Pressure indicator
    const pressureInfo = document.createElement('div');
    pressureInfo.style.cssText = `
        color: #888;
        font-size: 12px;
        font-family: monospace;
        margin-bottom: 15px;
        padding: 8px;
        background: rgba(255, 255, 255, 0.1);
        border-radius: 4px;
    `;
    pressureInfo.innerHTML = `
        <div>✏️ <strong>Stylus detected!</strong></div>
        <div style="margin-top: 5px;">Pressure-sensitive drawing enabled</div>
        <div style="margin-top: 5px; font-size: 11px;">Use a stylus/pen for best results</div>
    `;
    selector.appendChild(pressureInfo);

    // Brush list (will be populated when brushes load)
    const brushList = document.createElement('div');
    brushList.id = 'brush-list';
    selector.appendChild(brushList);

    // Color picker
    const colorSection = document.createElement('div');
    colorSection.style.cssText = 'margin-top: 15px; padding-top: 15px; border-top: 1px solid #555;';

    const colorLabel = document.createElement('div');
    colorLabel.textContent = 'Color:';
    colorLabel.style.cssText = 'color: white; margin-bottom: 5px; font-family: monospace;';
    colorSection.appendChild(colorLabel);

    const colors = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'];
    colors.forEach(color => {
        const btn = document.createElement('button');
        btn.style.cssText = `
            width: 30px;
            height: 30px;
            margin: 2px;
            background: ${color};
            border: 2px solid #888;
            border-radius: 4px;
            cursor: pointer;
        `;
        btn.onclick = () => {
            pressureDrawing.setColor(color);
        };
        colorSection.appendChild(btn);
    });

    selector.appendChild(colorSection);

    // Actions
    const actions = document.createElement('div');
    actions.style.cssText = 'margin-top: 15px; padding-top: 15px; border-top: 1px solid #555;';

    const clearBtn = document.createElement('button');
    clearBtn.textContent = '🗑️ Clear';
    clearBtn.style.cssText = `
        margin: 2px;
        padding: 8px 12px;
        background: #c00;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-family: monospace;
    `;
    clearBtn.onclick = () => pressureDrawing.clear();
    actions.appendChild(clearBtn);

    selector.appendChild(actions);

    container.appendChild(selector);

    // Populate brush list when brushes load
    setTimeout(() => populateBrushList(pressureDrawing, brushList), 1000);

    return selector;
}

function populateBrushList(pressureDrawing, container) {
    const brushes = pressureDrawing.brushLibrary.getAllBrushes();

    if (brushes.length === 0) {
        container.innerHTML = '<div style="color: #888; font-family: monospace; font-size: 12px;">No brushes loaded</div>';
        return;
    }

    container.innerHTML = '';

    brushes.forEach((brush, index) => {
        const brushBtn = document.createElement('button');
        const brushName = brush.name.split('/').pop();
        brushBtn.textContent = brushName;
        brushBtn.style.cssText = `
            display: block;
            width: 100%;
            margin: 4px 0;
            padding: 8px 12px;
            background: #333;
            color: white;
            border: 2px solid #555;
            border-radius: 4px;
            cursor: pointer;
            font-family: monospace;
            text-align: left;
        `;
        brushBtn.onclick = () => {
            pressureDrawing.setBrush(brush);
            // Highlight selected brush
            container.querySelectorAll('button').forEach(b => {
                b.style.background = '#333';
                b.style.borderColor = '#555';
            });
            brushBtn.style.background = '#0e639c';
            brushBtn.style.borderColor = '#1177bb';
        };
        container.appendChild(brushBtn);

        // Select first brush by default
        if (index === 0) {
            brushBtn.click();
        }
    });
}
