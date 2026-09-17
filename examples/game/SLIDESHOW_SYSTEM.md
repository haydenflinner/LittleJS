# Slideshow System

**HyperCard-style interactive presentations for teaching programming**

---

## 🎯 What It Does

Turn static slides into **interactive explorable experiences**:

- Paste images as slides
- Cut out rectangular regions (hotspots)
- Link hotspots to:
  - Pyret code
  - Tables
  - Running programs
  - Other slides
  - Live data from the game

**Like PowerPoint + HyperCard + Live Data**

---

## 🚀 Quick Start

### 1. Open the demo:
```bash
# Server should already be running on port 8004
open http://localhost:8004/examples/game/slideshow-demo.html
```

### 2. Create slideshow:
- Click **"Create New Slideshow"**
- Fullscreen slideshow opens

### 3. Add a slide:
- **Paste an image** (Ctrl+V / Cmd+V)
- OR click **"+ Add Slide"**

### 4. Add hotspots:
- Click **"✂ Add Hotspot"** button
- **Click and drag** to select region
- Choose action type (1-5)
- Enter content

### 5. Present:
- Click **"▶ Present"** to toggle to present mode
- Click hotspots to trigger actions
- Click background to advance slides

---

## 📚 Core Concepts

### **Slideshow**
- Container for multiple slides
- Has title, slides array
- Tracks current slide index
- Two modes: Edit / Present

### **Slide**
- Has background image
- Contains hotspots
- Optional audio narration

### **Hotspot**
- Rectangular region (x, y, width, height)
- Linked to an action
- Visible in edit mode, invisible in present mode

### **Action Types**
1. **CODE** - Show Pyret code editor
2. **TABLE** - Display table view
3. **PROGRAM** - Run Pyret program
4. **SLIDE** - Navigate to different slide
5. **AUDIO** - Play narration
6. **LIVE_DATA** - Show live data from game (coming soon)

---

## 🎮 Usage Patterns

### **Example 1: Nand to Tetris**

```javascript
import { Slideshow, Slide, Hotspot, HotspotAction } from './slideshowSystem.js';

// Create slideshow
const slideshow = new Slideshow("Nand to Tetris");

// Create slide
const slide = new Slide("Introduction");
slide.setBackground("nand-to-tetris.png");

// Add hotspot for NAND gate symbol
const nandHotspot = new Hotspot(
    10, 200, 170, 80,  // x, y, width, height
    HotspotAction.code('symbol(nand)')
);
slide.addHotspot(nandHotspot);

// Add hotspot for truth table
const tableHotspot = new Hotspot(
    10, 360, 170, 180,
    HotspotAction.table(`table: a, b, nand
  row: 0, 0, 1
  row: 0, 1, 1
  row: 1, 0, 1
  row: 1, 1, 0
end`)
);
slide.addHotspot(tableHotspot);

// Add hotspot for Tetris program
const tetrisHotspot = new Hotspot(
    790, 200, 200, 340,
    HotspotAction.program('tetris.arr')
);
slide.addHotspot(tetrisHotspot);

// Add slide to slideshow
slideshow.addSlide(slide);

// Open it
import { openSlideshow } from './slideshowSystem.js';
openSlideshow(slideshow);
```

---

### **Example 2: Data Science Lesson**

```javascript
// Slide showing a chart
const dataSlide = new Slide("Sales Data");
dataSlide.setBackground("sales-chart.png");

// Hotspot that shows the raw table
dataSlide.addHotspot(new Hotspot(
    100, 100, 400, 300,
    HotspotAction.table(`table: month, sales
  row: "Jan", 100
  row: "Feb", 150
  row: "Mar", 200
end`)
));

// Hotspot that shows analysis code
dataSlide.addHotspot(new Hotspot(
    600, 100, 400, 300,
    HotspotAction.code(`sales-data.order-by("sales", false).first
# Highest sales month`)
));
```

---

### **Example 3: Recursive Functions**

```javascript
// Visual explanation of recursion
const recursionSlide = new Slide("Recursion Visualized");

// Hotspot showing factorial function
recursionSlide.addHotspot(new Hotspot(
    50, 50, 400, 200,
    HotspotAction.code(`fun factorial(n):
  if n == 0:
    1
  else:
    n * factorial(n - 1)
  end
end`)
));

// Hotspot showing execution trace
recursionSlide.addHotspot(new Hotspot(
    500, 50, 400, 400,
    HotspotAction.code(`factorial(5)
# → 5 * factorial(4)
# → 5 * (4 * factorial(3))
# → 5 * (4 * (3 * factorial(2)))
# → 5 * (4 * (3 * (2 * factorial(1))))
# → 5 * (4 * (3 * (2 * (1 * factorial(0)))))
# → 5 * (4 * (3 * (2 * (1 * 1))))
# → 120`)
));
```

---

## 🔧 API Reference

### **Creating Slideshows**

```javascript
// New slideshow
const slideshow = new Slideshow("My Title");

// Add slides
const slide = new Slide("Slide 1");
slideshow.addSlide(slide);

// Navigate
slideshow.nextSlide();
slideshow.prevSlide();
slideshow.currentSlideIndex = 2;

// Toggle mode
slideshow.toggleEditMode();

// Save/Load
slideshow.save();  // → localStorage
Slideshow.load("My Title");  // ← localStorage
```

---

### **Creating Slides**

```javascript
const slide = new Slide("Title");

// Set background
slide.setBackground("image.png");
// or
slide.setBackground(imageObject);

// Add hotspots
const hotspot = new Hotspot(x, y, width, height, action);
slide.addHotspot(hotspot);

// Remove hotspot
slide.removeHotspot(index);

// Find clicked hotspot
const clicked = slide.findHotspot(mouseX, mouseY);
```

---

### **Creating Hotspots**

```javascript
// Manual construction
const hotspot = new Hotspot(100, 100, 200, 150, action);

// Helper for actions
import { HotspotAction } from './slideshowSystem.js';

HotspotAction.code('print("Hello")');
HotspotAction.table('table: a, b\n  row: 1, 2\nend');
HotspotAction.program('my-program.arr');
HotspotAction.slide(2);  // Go to slide index 2
HotspotAction.audio('narration.mp3', 'Transcript here');
HotspotAction.liveData('game.player.score');  // Coming soon
```

---

### **Opening Slideshows**

```javascript
import { openSlideshow, createNewSlideshow, loadSlideshow } from './slideshowSystem.js';

// Open existing slideshow
const viewer = openSlideshow(slideshow);

// Create new and open
const viewer = createNewSlideshow("Title");

// Load from localStorage and open
const viewer = loadSlideshow("Saved Title");
```

---

## 🎨 Live Data Integration (Coming Soon)

**The killer feature**: Hotspots can link to **live data** from the game:

```javascript
// Hotspot shows current player score
HotspotAction.liveData('game.player.score');

// Hotspot shows live table data
HotspotAction.liveData('fishTank.inventory');

// Hotspot shows looper pedal state
HotspotAction.liveData('looperPedal.sequence');

// Hotspot shows symbol system captures
HotspotAction.liveData('symbolSystem.recentCaptures');
```

**Use Case**: Create a "dashboard slide" that shows live game state while you're teaching!

---

## 📖 Example Curriculum Structure

```
Slideshow: "Introduction to Programming"
├─ Slide 1: Welcome
│  └─ Audio: Introduction narration
├─ Slide 2: Numbers
│  ├─ Hotspot: Examples → Code
│  └─ Hotspot: Try it → Running REPL
├─ Slide 3: Strings
│  ├─ Hotspot: Concatenation → Code
│  └─ Hotspot: Exercise → Slide 4
├─ Slide 4: Exercise Solution
│  └─ Hotspot: Explanation → Code
└─ Slide 5: Summary
   └─ Hotspot: Next lesson → Link to new slideshow
```

---

## 🔮 Roadmap

### ✅ Done (Today)
- [x] Basic slideshow structure
- [x] Paste images
- [x] Rectangular hotspots
- [x] Action types (code, table, program, slide)
- [x] Edit vs Present modes
- [x] Save/load to localStorage
- [x] Navigation (arrows, space, click)

### 🔄 Next (This Week)
- [ ] PyretMinigame integration (code actions actually open editor)
- [ ] Table viewer integration
- [ ] Program runner integration
- [ ] Audio playback
- [ ] Better hotspot editing UI

### 🔮 Future
- [ ] Polygon selection (lasso tool)
- [ ] Live data hotspots
- [ ] Multi-user presentations
- [ ] Recording presentations (with timing)
- [ ] Export to video
- [ ] Import PowerPoint slides
- [ ] Template system
- [ ] Slide transitions
- [ ] Speaker notes

---

## 💡 Design Principles

### **1. Immediate Creation**
- Paste image → Add hotspots → Present
- No separate authoring tool
- Create while presenting

### **2. Live Data First**
- Slides aren't static screenshots
- They're **views into the game state**
- Update in real-time

### **3. Hyperlinked Learning**
- Every concept links deeper
- Non-linear exploration
- Student-driven pacing

### **4. Executable Content**
- Don't just show code, run it
- Interactive examples
- Immediate feedback

---

## 🎓 Pedagogical Use Cases

### **1. Concept Introduction**
Slide with visual → Click to see code → Click to run program

### **2. Step-by-Step Tutorials**
Series of slides, each building on previous, with executable examples

### **3. Live Coding Sessions**
Present slides while students follow along, click to run examples

### **4. Student Presentations**
Students create their own slideshows to explain concepts

### **5. Assessment**
Slide with problem → Hotspot to solution (only revealed when ready)

### **6. Reference Material**
Always-available slideshow with quick examples and API docs

---

## 🐛 Known Issues

- [ ] Hotspots don't show hover feedback yet
- [ ] Can't delete slides (only hotspots)
- [ ] No undo/redo
- [ ] Prompt dialogs are ugly (need custom UI)
- [ ] No way to reorder slides
- [ ] Can't resize/move hotspots after creation

---

## 📝 Development Notes

### **File Structure**
```
slideshowSystem.js    - Core classes and logic
slideshow-demo.html   - Test/demo page
SLIDESHOW_SYSTEM.md   - This file
```

### **Dependencies**
- None! Pure vanilla JS
- Will integrate with:
  - PyretMinigame (for code execution)
  - Table viewer (for table display)
  - Symbol system (for drawing integration)
  - Looper pedal (for recording)

### **Data Format**
Slideshows save to `localStorage` as JSON:
```json
{
  "title": "My Slideshow",
  "slides": [
    {
      "title": "Slide 1",
      "backgroundImage": "data:image/png;base64,...",
      "hotspots": [
        {
          "x": 100,
          "y": 100,
          "width": 200,
          "height": 150,
          "action": {
            "type": "code",
            "code": "print('Hello')"
          }
        }
      ],
      "audioUrl": null,
      "transcript": ""
    }
  ]
}
```

---

## 🎉 Try It Now!

1. Open: `http://localhost:8004/examples/game/slideshow-demo.html`
2. Click "Create New Slideshow"
3. Paste the Nand to Tetris image
4. Add hotspots
5. Present!

**You just created an interactive programming lesson in <5 minutes!**
