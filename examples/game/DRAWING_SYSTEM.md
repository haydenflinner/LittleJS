# 🎨 Slideshow Drawing System

**Hand-drawn slides made easy!**

## Overview

The drawing system lets you sketch directly on slideshow slides — perfect for:
- Teaching diagrams (draw a NAND gate, annotate code)
- Visual explanations (arrows, circles, highlights)
- Handwritten notes and sketches
- Whiteboard-style presentations
- Game design mockups

## Features

### Drawing Tools
- **✏️ Pen** - Freehand drawing
- **🧹 Eraser** - Remove parts of your drawing
- **📏 Line** - Draw straight lines
- **⬜ Rectangle** - Draw rectangles
- **⭕ Circle** - Draw circles

### Colors
8 color palette:
- Black, Red, Green, Blue
- Yellow, Magenta, Cyan, White

### Line Widths
5 sizes: 1, 3, 5, 10, 20 pixels

### History
- **↶ Undo** - Step back through drawing history (50 steps)
- **↷ Redo** - Step forward
- **🗑️ Clear** - Erase entire drawing layer

## How to Use

### Basic Workflow

1. **Open a slideshow** (or create a new one)
2. **Add or navigate to a slide**
3. **Click "🎨 Draw"** to enter drawing mode
4. **Use the toolbar** on the left to select tools, colors, widths
5. **Draw on the canvas**
6. **Click "🎨 Drawing..."** again to exit (auto-saves)

### Keyboard Shortcuts (while drawing)
- **P** - Pen tool
- **E** - Eraser
- **L** - Line tool
- **R** - Rectangle tool
- **C** - Circle tool

### Auto-Save
Drawings are automatically saved:
- When you exit drawing mode
- When you switch slides (Prev/Next)
- When you close the slideshow
- When you click "💾 Save"

### Persistence
Drawing data is stored as part of the slide:
- Saved to localStorage with the slideshow
- Survives page reloads
- Works with the full save/load system

## Architecture

### Files

**slideshowDrawing.js**
- `DrawingTools` class - Core drawing engine
- `createDrawingToolbar()` - UI for tool selection
- Canvas-based drawing with event handlers
- Undo/redo history management

**slideshowSystem.js** (updated)
- `Slide.drawingData` - Data URL of drawing layer
- `SlideshowViewer.drawingMode` - Drawing mode flag
- `SlideshowViewer.drawingCanvas` - Overlay canvas for drawing
- `toggleDrawingMode()` - Enter/exit drawing
- `saveDrawingData()` - Export canvas to data URL
- `loadDrawingData()` - Import data URL to canvas

### How It Works

1. **Two-layer system**:
   - Main canvas: Background image + hotspots
   - Drawing canvas: Transparent overlay for drawings

2. **Drawing mode**:
   - Enable pointer events on drawing canvas
   - Show toolbar
   - Initialize DrawingTools

3. **Presentation mode**:
   - Drawing layer merged into main canvas for display
   - No toolbar, clean presentation

4. **Save/Load**:
   - `canvas.toDataURL()` → data URL string
   - Stored in `Slide.drawingData`
   - Restored with `ctx.drawImage(img)` where `img.src = dataURL`

## Demo

**slideshow-drawing-demo.html**
- Example with 3 slides (title, blank canvas, grid)
- Try all the tools!
- Drawings persist when navigating

## Integration with Game World

Drawings work seamlessly with the full system:

```javascript
// Create a presentation PC with drawing capabilities
const slideshow = new Slideshow("My Sketches");
const slide = new Slide("Sketch 1");
// ... add background, draw on it, save ...
const pc = new PresentationPC(pos, slideshow);
```

Walk up to the PC in the game world, double-click, enter drawing mode, sketch your ideas!

## Tips

1. **Start with a white or grid background** for easiest drawing
2. **Use larger line widths** for presentations (easier to see)
3. **Draw on top of images** to annotate screenshots or diagrams
4. **Combine with hotspots** - draw arrows to clickable regions
5. **Clear and redraw** if you make a mistake (Undo works great!)

## Future Enhancements

- [ ] Text tool (add labels directly)
- [ ] Fill tool (fill shapes with color)
- [ ] Custom color picker (beyond 8 colors)
- [ ] Import images as stamps
- [ ] Layers (separate drawing layers)
- [ ] Export individual drawings as PNGs
- [ ] Touch/stylus support for tablets
- [ ] Pressure sensitivity (with Wacom/Apple Pencil)

## Example Use Cases

### Teaching Programming
1. Paste a screenshot of code
2. Draw arrows pointing to important lines
3. Circle key concepts
4. Add hotspots linking to live Pyret examples

### Game Design
1. Sketch level layouts on blank canvas
2. Draw enemy movement patterns
3. Annotate with notes
4. Link to actual game prototypes

### NAND to Tetris Course
1. Import gate diagrams
2. Draw signal flows with arrows
3. Highlight components
4. Link to truth tables and simulations

---

**The slideshow system now gives you:**
- 📸 Images (paste/upload)
- ✂️ Hotspots (clickable regions)
- 🎨 **Drawing (freehand sketches)**
- 🔗 Links (to code, tables, other slides)
- 💾 Persistence (everything saves)
- 🎮 **Integration (in the game world)**

**Build your educational content exactly how you imagine it!**
