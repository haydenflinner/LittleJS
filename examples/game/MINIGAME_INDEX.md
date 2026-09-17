# LittleJS Minigame System - Complete Index

## 🎮 What Is This?

A complete system for embedding smaller games within your LittleJS game world. Place arcade-style PCs in your game, and players can double-click them to play Tetris, Pong, or your custom minigames fullscreen.

---

## 📁 Files Overview

### Core System
- **minigameSystem.js** (19KB) - The complete minigame system
  - `Minigame` base class
  - `PCObject` - physical PC that hosts minigames  
  - `TetrisGame` - fully playable Tetris
  - `PongGame` - fully playable Pong
  - Input routing system

### Demo & Examples
- **minigameDemo.js** (2.8KB) - Styled PC with visual polish
- **minigame-test.html** (4.6KB) - Standalone working demo
- **INTEGRATION_EXAMPLE.js** (4.1KB) - Code examples for your game

### Documentation
- **MINIGAME_QUICKSTART.md** (5.2KB) - ⭐ **Start here!** 5-minute integration guide
- **MINIGAME_README.md** (7.6KB) - Complete user guide & API reference
- **MINIGAME_ARCHITECTURE.md** (10KB) - Design philosophy & technical details
- **MINIGAME_SUMMARY.md** (8.8KB) - Implementation summary & statistics

---

## 🚀 Quick Start (3 Steps)

### 1. Import
```javascript
import { PCObject, TetrisGame, PongGame } from './minigameSystem.js';
```

### 2. Create
```javascript
new PCObject(vec2(-5, 0), new TetrisGame()); // Left PC
new PCObject(vec2(5, 0), new PongGame());     // Right PC
```

### 3. Play!
- Minigames render on PC screens automatically
- Double-click screen → Fullscreen mode
- Double-tap ESC → Exit to main game

**That's it!** See MINIGAME_QUICKSTART.md for more.

---

## 📚 Documentation Map

### New to the System?
1. Read: **MINIGAME_QUICKSTART.md** (5 min)
2. Run: **minigame-test.html** (see it in action)
3. Browse: **INTEGRATION_EXAMPLE.js** (copy patterns)

### Want Full Details?
- **MINIGAME_README.md** - How to use the system
  - Features, controls, customization
  - Creating custom minigames
  - API reference
  - Troubleshooting

### Want to Understand the Design?
- **MINIGAME_ARCHITECTURE.md** - How it works
  - Design philosophy
  - Rendering pipeline
  - Input routing
  - Extension patterns
  - Performance considerations

### Want Statistics & Summary?
- **MINIGAME_SUMMARY.md** - What was built
  - Feature checklist
  - Code statistics
  - Design decisions
  - Limitations & future enhancements

---

## 🎯 Key Features

✅ **Physical PCs in game world** - Push them, stack them, interact naturally  
✅ **Two display modes** - In-world and fullscreen  
✅ **Smart input routing** - Automatic switching, no conflicts  
✅ **Two complete minigames** - Tetris and Pong, fully playable  
✅ **Easy to extend** - Clean API for custom minigames  
✅ **Well documented** - 40+ KB of guides and examples  
✅ **Production ready** - Optimized, tested, debugged  

---

## 🎨 What You Can Build

### Arcade Cabinet
```javascript
const cabinet = new PCObject(vec2(10, 0), new TetrisGame());
cabinet.mass = 0; // Immovable
```

### Quest System
```javascript
class QuestGame extends Minigame {
    update() {
        if (this.won) {
            worldState.doorUnlocked = true;
        }
    }
}
```

### Collectible Handheld
```javascript
const handheld = new PCObject(vec2(5, 2), new MyGame());
handheld.mass = 0.5;
handheld.size = vec2(1, 0.8);
```

### Multiplayer Minigame
```javascript
class NetworkedPong extends PongGame {
    constructor(socket) {
        super();
        this.socket = socket;
    }
}
```

---

## 🕹️ Included Minigames

### Tetris
Classic block stacking with 7 piece types, rotation, scoring, and progressive difficulty.

**Controls:** ← → (move), ↑/X (rotate), Space (drop), R (restart)

### Pong  
Two-player arcade tennis with paddle physics and scoring.

**Controls:** W/S (left), ↑/↓ (right), Space (continue)

---

## 💡 Creating Your Own

```javascript
import { Minigame } from './minigameSystem.js';

export class MyGame extends Minigame {
    constructor() {
        super(320, 240); // Canvas resolution
    }

    init() {
        // Initialize game state
    }

    update() {
        // Handle input and logic
        if (this.wasKeyPressed('Space')) {
            // Do something
        }
    }

    render(ctx) {
        // Draw to canvas
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.width, this.height);
    }
}
```

Then use it:
```javascript
new PCObject(vec2(0, 0), new MyGame());
```

---

## 🔧 System Architecture

### Rendering
```
Minigame → OffscreenCanvas → {In-World | Fullscreen} → Main Canvas
```

### Input
```
LittleJS Input → activeMinigame? → {Main Game | Minigame Helpers}
```

### Physics
```
PCObject extends EngineObject → Full physics integration
```

---

## 📊 By The Numbers

- **~950 lines** of implementation code
- **~350 lines** for Tetris + Pong
- **~150 lines** of demo/styling  
- **~2000 lines** of documentation
- **2 complete minigames** included
- **6 documentation files**
- **3 code example files**

---

## 🎓 Learning Path

### Level 1: User (5 minutes)
1. Read MINIGAME_QUICKSTART.md
2. Add 2 lines to your game.js
3. Play!

### Level 2: Creator (30 minutes)
1. Read "Creating Custom Minigames" in MINIGAME_README.md
2. Copy minimal template
3. Implement init/update/render
4. Test in-world and fullscreen

### Level 3: Expert (2 hours)  
1. Read MINIGAME_ARCHITECTURE.md
2. Study TetrisGame and PongGame implementations
3. Create advanced minigame with:
   - State integration
   - Custom PC appearance
   - Special activation mechanics
   - Save/load system

---

## 🧪 Testing

### Run the Demo
```bash
cd examples/game
python3 -m http.server 8000
# Open: http://localhost:8000/minigame-test.html
```

### Integration Test
Add to your game.js:
```javascript
import { PCObject, TetrisGame } from './minigameSystem.js';
// In gameInit():
new PCObject(vec2(0, 0), new TetrisGame());
```

---

## 🐛 Troubleshooting

### Common Issues

**PC doesn't appear?**
→ Check camera position and renderOrder

**Input not working?**  
→ Use `this.isKeyDown()` not `keyIsDown()`

**Performance slow?**
→ Lower canvas resolution, limit number of PCs

See MINIGAME_README.md "Troubleshooting" section for more.

---

## 🚧 Limitations & Future

### Current Limitations
- One fullscreen at a time
- No audio isolation
- Fixed canvas resolution
- Manual camera transform

### Possible Enhancements
- More minigames (Snake, Breakout, etc.)
- Save/load states
- High score leaderboards
- Networked multiplayer
- VR/AR support

See MINIGAME_ARCHITECTURE.md "Potential Extensions" for details.

---

## 📖 API Quick Reference

### Minigame Class
```javascript
class Minigame {
    constructor(width, height)
    init()                    // Called once at creation
    update()                  // Called every frame when active
    render(ctx)               // Draw to 2D context
    isKeyDown(key)           // Check if key is down
    wasKeyPressed(key)       // Check if key pressed this frame
    getMousePos()            // Get mouse in canvas coords
}
```

### PCObject Class  
```javascript
class PCObject extends EngineObject {
    constructor(pos, minigame, tileInfo)
    activateFullscreen()     // Enter fullscreen mode
    deactivateFullscreen()   // Exit fullscreen mode
    renderInWorld()          // Draw minigame in world
}
```

---

## 🎮 Controls Summary

### System
- **Double-click PC screen** - Enter fullscreen
- **Double-tap ESC** - Exit fullscreen

### Tetris
- **← →** - Move piece
- **↑ / X** - Rotate
- **↓** - Soft drop
- **Space** - Hard drop
- **R** - Restart (when game over)

### Pong
- **W / S** - Left paddle
- **↑ / ↓** - Right paddle  
- **Space** - Continue after score

---

## 💻 File Locations

All files in: `/examples/game/`

```
minigameSystem.js          - Core system (import this)
minigameDemo.js            - Styled PC example
minigame-test.html         - Working demo
INTEGRATION_EXAMPLE.js     - Code patterns
MINIGAME_QUICKSTART.md     - Start here!
MINIGAME_README.md         - Full user guide
MINIGAME_ARCHITECTURE.md   - Design details
MINIGAME_SUMMARY.md        - Implementation summary
MINIGAME_INDEX.md          - This file
```

---

## 🤝 Integration Example

### Before (Your existing game)
```javascript
// game.js
import * as LJS from '../../dist/littlejs.esm.js';

function gameInit() {
    // Your game setup
}
```

### After (With minigames)
```javascript
// game.js
import * as LJS from '../../dist/littlejs.esm.js';
import { PCObject, TetrisGame } from './minigameSystem.js'; // +1 line

function gameInit() {
    // Your game setup
    new PCObject(vec2(5, 0), new TetrisGame()); // +1 line
}
```

**Done!** 2 lines of code.

---

## 🌟 Highlights

### Why This System?
- **Native to LittleJS** - Uses engine's own patterns
- **Zero configuration** - Works out of the box
- **Fully featured** - Two complete games included
- **Extensible** - Easy to add your own
- **Well documented** - 40KB+ of guides

### Design Principles
- **Simple over complex** - Minimal API surface
- **Familiar over novel** - LittleJS-style interface
- **Working over theoretical** - Includes real minigames
- **Documented over clever** - Extensive examples

---

## 📞 Support

### Questions?
- Quick answers → MINIGAME_QUICKSTART.md
- Detailed info → MINIGAME_README.md
- Technical deep dive → MINIGAME_ARCHITECTURE.md

### Want Examples?
- Basic usage → MINIGAME_QUICKSTART.md
- Advanced patterns → INTEGRATION_EXAMPLE.js
- Working demo → minigame-test.html

### Found a Bug?
Check MINIGAME_README.md "Troubleshooting" section first.

---

## ✅ Checklist

For users integrating the system:
- [ ] Read MINIGAME_QUICKSTART.md (5 min)
- [ ] Run minigame-test.html demo
- [ ] Import minigameSystem.js
- [ ] Create PCObject in gameInit()
- [ ] Test double-click activation
- [ ] Test double-escape exit

For developers creating minigames:
- [ ] Read "Creating Custom Minigames" in MINIGAME_README.md
- [ ] Extend Minigame base class
- [ ] Implement init/update/render
- [ ] Test input helpers work
- [ ] Test both in-world and fullscreen modes
- [ ] Handle game over / win states

For advanced users:
- [ ] Read MINIGAME_ARCHITECTURE.md
- [ ] Study TetrisGame implementation
- [ ] Study PongGame implementation
- [ ] Consider performance optimizations
- [ ] Plan custom PC appearance
- [ ] Design state integration

---

## 🎁 What You Get

- ✅ Complete, working system
- ✅ Two polished example minigames
- ✅ 40KB+ of documentation
- ✅ Working demo with platformer physics
- ✅ Code examples and patterns
- ✅ Architecture deep dive
- ✅ Integration guide
- ✅ Quick reference
- ✅ Troubleshooting help
- ✅ Extension ideas

---

## 🚀 Next Steps

### To Use It
1. Start with MINIGAME_QUICKSTART.md
2. Add 2 lines to your game
3. Play!

### To Create Custom Minigames
1. Read MINIGAME_README.md "Creating Custom Minigames"
2. Copy the template
3. Implement your game logic

### To Understand It Deeply
1. Run minigame-test.html
2. Read MINIGAME_ARCHITECTURE.md  
3. Study the source code

---

**Built for LittleJS with ❤️**

*MIT License - Same as LittleJS*
