# Minigame System - Quick Start

## 5-Minute Integration

### Step 1: Import (1 line)
```javascript
import { PCObject, TetrisGame, PongGame } from './minigameSystem.js';
```

### Step 2: Create PCs (2 lines)
```javascript
new PCObject(vec2(-5, 0), new TetrisGame());
new PCObject(vec2(5, 0), new PongGame());
```

### Step 3: Play!
- **In-world**: Minigames render on PC screens automatically
- **Fullscreen**: Double-click a screen to play fullscreen
- **Exit**: Double-tap ESC

That's it! The system handles everything else.

---

## Create Custom Minigame

### Minimal Template (10 lines)
```javascript
import { Minigame } from './minigameSystem.js';

export class MyGame extends Minigame {
    constructor() {
        super(320, 240); // Canvas size
    }

    init() {
        this.score = 0; // Initialize state
    }

    update() {
        // Game logic
        if (this.wasKeyPressed('Space')) {
            this.score++;
        }
    }

    render(ctx) {
        // Drawing
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.width, this.height);
        ctx.fillStyle = '#fff';
        ctx.font = '20px monospace';
        ctx.fillText(`Score: ${this.score}`, 10, 30);
    }
}
```

### Use It (2 lines)
```javascript
import { MyGame } from './myGame.js';
new PCObject(vec2(0, 0), new MyGame());
```

---

## Input Helpers

Inside your minigame's `update()`:

```javascript
// Check if key is down
if (this.isKeyDown('ArrowLeft')) { 
    this.x--; 
}

// Check if key was pressed this frame
if (this.wasKeyPressed('Space')) { 
    this.jump(); 
}

// Get mouse position
const mouse = this.getMousePos();
if (mouse) {
    this.targetX = mouse.x;
    this.targetY = mouse.y;
}
```

---

## Controls

### Tetris
- ← → : Move piece
- ↑ or X: Rotate
- ↓ : Soft drop
- Space: Hard drop
- R: Restart

### Pong  
- W/S: Left paddle
- ↑/↓: Right paddle
- Space: Continue after scoring

---

## Customization

### Change PC Size
```javascript
const pc = new PCObject(vec2(0, 0), new TetrisGame());
pc.screenSize = vec2(3, 2); // Bigger screen
```

### Change PC Physics
```javascript
const pc = new PCObject(vec2(0, 0), new PongGame());
pc.mass = 0;     // Immovable
pc.mass = 10;    // Heavy
pc.friction = 0; // Slippery
```

### Custom Appearance
```javascript
import { StyledPCObject } from './minigameDemo.js';
const pc = new StyledPCObject(vec2(0, 0), new MyGame());
// Has keyboard, monitor bezel, power light
```

---

## Examples

### Arcade Setup
```javascript
// Two immovable arcade cabinets
const tetris = new PCObject(vec2(-8, 0), new TetrisGame());
tetris.mass = 0;

const pong = new PCObject(vec2(8, 0), new PongGame());  
pong.mass = 0;
```

### Portable Device
```javascript
// Light handheld you can carry
const handheld = new PCObject(vec2(0, 2), new MyGame());
handheld.mass = 0.5;
handheld.size = vec2(1, 0.8); // Small
```

### Secret PC
```javascript
// Hidden behind a wall
const secret = new PCObject(vec2(50, 0), new BonusGame());
secret.renderOrder = -1; // Behind walls
```

---

## Common Patterns

### Win Condition Integration
```javascript
class QuestGame extends Minigame {
    update() {
        if (this.won) {
            window.gameState.questComplete = true;
            this.active = false; // Auto-exit
        }
    }
}
```

### High Score Persistence
```javascript
class ScoredGame extends Minigame {
    init() {
        this.highScore = localStorage.getItem('highScore') || 0;
    }
    
    update() {
        if (this.score > this.highScore) {
            this.highScore = this.score;
            localStorage.setItem('highScore', this.score);
        }
    }
}
```

### Custom Activation
```javascript
class InteractivePC extends PCObject {
    update() {
        super.update();
        
        const nearby = this.pos.distance(player.pos) < 3;
        if (nearby && keyWasPressed('KeyE')) {
            this.activateFullscreen();
        }
    }
}
```

---

## Troubleshooting

### PC doesn't appear?
- Check position is in camera view
- Verify `new PCObject()` was called
- Try changing `renderOrder` property

### Input not working?
- Use `this.isKeyDown()` not `keyIsDown()`
- Check `this.active` is true
- Ensure minigame is fullscreen

### Performance issues?
- Lower minigame canvas resolution
- Limit number of PCs (2-4 max)
- Cull distant PCs in update()

---

## Files

- **minigameSystem.js** - Core system + Tetris + Pong
- **minigameDemo.js** - Styled PC example
- **minigame-test.html** - Working demo
- **MINIGAME_README.md** - Full documentation
- **MINIGAME_ARCHITECTURE.md** - Design details

---

## Demo

```bash
cd examples/game
python3 -m http.server 8000
# Open: http://localhost:8000/minigame-test.html
```

---

## Tips

✅ Start with low-res canvas (320x240) for retro look
✅ Test both in-world and fullscreen modes  
✅ Add visual indicator when player is near PC
✅ Use `this.active` to show different UI states
✅ Consider pause/resume when entering/exiting

❌ Don't make canvas too large (slow)
❌ Don't update when PC is off-screen (waste)
❌ Don't forget to handle game-over state
❌ Don't mix `keyIsDown()` and `this.isKeyDown()`

---

**Questions?** See MINIGAME_README.md for full documentation.

**Want to dive deep?** See MINIGAME_ARCHITECTURE.md for design details.

**Need examples?** See INTEGRATION_EXAMPLE.js for code patterns.
