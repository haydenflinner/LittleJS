# Minigame System Cheatsheet

## Import
```javascript
import { PCObject, TetrisGame, PongGame, Minigame } from './minigameSystem.js';
```

## Create PC
```javascript
new PCObject(position, minigame, tileInfo);
```

## Example
```javascript
const pc = new PCObject(vec2(5, 0), new TetrisGame());
```

---

## Custom Minigame Template
```javascript
export class MyGame extends Minigame {
    constructor() { 
        super(320, 240); 
        // your state
    }
    
    init() { 
        // initialize/reset
    }
    
    update() { 
        // input & logic
        if (this.wasKeyPressed('Space')) { }
        if (this.isKeyDown('ArrowLeft')) { }
    }
    
    render(ctx) { 
        // drawing
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.width, this.height);
    }
}
```

---

## Input Helpers
```javascript
this.isKeyDown('ArrowLeft')        // true if key down
this.wasKeyPressed('Space')        // true if pressed this frame
this.getMousePos()                 // vec2 or null
```

---

## PC Properties
```javascript
pc.minigame                        // The minigame instance
pc.screenSize = vec2(2.6, 1.8)    // Screen dimensions
pc.screenOffset = vec2(0, 0.3)    // Screen position on PC
pc.mass = 1                        // Physics mass (0 = static)
pc.color = rgb(0.2, 0.2, 0.25)    // PC body color
```

---

## PC Methods
```javascript
pc.activateFullscreen()            // Enter fullscreen
pc.deactivateFullscreen()          // Exit fullscreen
pc.renderInWorld()                 // Draw in world
```

---

## Minigame Properties
```javascript
this.width                         // Canvas width
this.height                        // Canvas height
this.canvas                        // OffscreenCanvas
this.context                       // 2D context
this.active                        // true if fullscreen
```

---

## Controls

### System
- Double-click screen → fullscreen
- Double-tap ESC → exit

### Tetris
- ← → : move
- ↑ X : rotate
- Space : drop

### Pong
- W/S : left paddle
- ↑/↓ : right paddle

---

## Quick Patterns

### Static Arcade
```javascript
const pc = new PCObject(vec2(0, 0), new TetrisGame());
pc.mass = 0;
```

### Quest Integration
```javascript
update() {
    if (this.won) {
        worldState.questComplete = true;
    }
}
```

### Custom Activation
```javascript
class MyPC extends PCObject {
    update() {
        super.update();
        if (nearby && keyWasPressed('KeyE')) {
            this.activateFullscreen();
        }
    }
}
```

### High Score
```javascript
init() {
    this.highScore = localStorage.getItem('hs') || 0;
}
update() {
    if (this.score > this.highScore) {
        localStorage.setItem('hs', this.score);
    }
}
```

---

## Common Mistakes

❌ `keyIsDown('Space')` → ✅ `this.isKeyDown('Space')`  
❌ `mousePos` → ✅ `this.getMousePos()`  
❌ Canvas too large → ✅ Keep under 640x480  
❌ Forgetting init() → ✅ Always implement init()  

---

## Debug Tips

```javascript
// Check if minigame is active
console.log(pc.minigame.active);

// Check input routing
console.log(getActiveMinigame());

// Draw debug info
render(ctx) {
    ctx.fillText(`Active: ${this.active}`, 10, 10);
}
```

---

## Performance

```javascript
// Cull distant PCs
update() {
    if (this.pos.distance(cameraPos) > 20) return;
    super.update();
}

// Lower update rate
update() {
    if (++this.frame % 2) return; // 30fps
    this.minigame.update();
}

// Smaller canvas
constructor() {
    super(160, 120); // Half resolution
}
```

---

## Files

- **minigameSystem.js** - Core system (import this)
- **MINIGAME_QUICKSTART.md** - Full quick start
- **MINIGAME_README.md** - Complete docs
- **minigame-test.html** - Demo

---

## API Summary

```javascript
// Create
new PCObject(pos, minigame)

// Extend  
class MyGame extends Minigame

// Input
this.isKeyDown(key)
this.wasKeyPressed(key)
this.getMousePos()

// Control
pc.activateFullscreen()
pc.deactivateFullscreen()
```

---

**Need more? See MINIGAME_QUICKSTART.md**
