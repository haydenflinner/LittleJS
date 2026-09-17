º# LittleJS Minigame System

A system for embedding smaller games within your LittleJS game world. Minigames render to their own canvas and can be displayed in-world on PC screens or fullscreen when activated.

## Features

- ✅ In-game PC objects that host minigames
- ✅ Double-click to enter fullscreen mode
- ✅ Double-tap ESC to exit fullscreen
- ✅ Automatic input routing (main game vs active minigame)
- ✅ Physical PC objects in the game world
- ✅ Two example minigames: Tetris and Pong

## Quick Start

```javascript
import { PCObject, TetrisGame, PongGame } from './minigameSystem.js';

// Create a PC with Tetris
const tetrisPC = new PCObject(
    vec2(5, 0),      // Position in world
    new TetrisGame(), // The minigame
    undefined         // Optional tile texture
);

// Create a PC with Pong
const pongPC = new PCObject(
    vec2(-5, 0),
    new PongGame(),
    undefined
);
```

## Usage

### Basic PC Object

The `PCObject` is a physical object that can be placed in your game world:

```javascript
const pc = new PCObject(position, minigame, tileTexture);
```

Properties:
- `pos` - World position
- `minigame` - The minigame instance
- `screenSize` - Size of the visible screen area (default: vec2(2.6, 1.8))
- `screenOffset` - Offset of screen on PC (default: vec2(0, 0.3))

The PC is a solid object with physics - you can push it around!

### Activating Minigames

**In-World Mode:**
- Minigame renders on the PC screen in the game world
- Main game input works normally

**Fullscreen Mode:**
- Double-click on a PC screen to activate
- Minigame fills the entire screen
- All input is routed to the minigame
- Main game is paused
- Double-tap ESC to exit

### Creating Custom Minigames

Extend the `Minigame` base class:

```javascript
import { Minigame } from './minigameSystem.js';

export class MyGame extends Minigame {
    constructor() {
        super(320, 240); // Canvas width, height
        // Initialize game state
    }

    init() {
        // Called once when PC is created
        // Initialize/reset game state here
    }

    update() {
        // Called every frame when active
        // Handle input and game logic
        
        if (this.wasKeyPressed('Space')) {
            // Do something
        }
        
        if (this.isKeyDown('ArrowLeft')) {
            // Move left
        }
    }

    render(ctx) {
        // Draw to the minigame canvas
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.width, this.height);
        
        // Draw your game...
    }
}
```

### Input Helpers

Inside your minigame's `update()` method:

```javascript
// Check if key is currently down
if (this.isKeyDown('KeyW')) { }

// Check if key was pressed this frame
if (this.wasKeyPressed('Space')) { }

// Get mouse position (returns null if not active)
const mousePos = this.getMousePos();
```

### Minigame Interface Spec

Any minigame must implement:

1. **Constructor** - `super(width, height)` to set canvas size
2. **init()** - Initialize game state
3. **update()** - Called every frame, handle input and logic
4. **render(ctx)** - Draw to the provided 2D canvas context

The minigame has access to:
- `this.width`, `this.height` - Canvas dimensions
- `this.canvas` - OffscreenCanvas for rendering
- `this.context` - 2D rendering context
- `this.active` - Boolean, true when fullscreen
- Input helpers: `isKeyDown()`, `wasKeyPressed()`, `getMousePos()`

## Included Minigames

### Tetris

Classic block-stacking puzzle game.

**Controls:**
- ← → : Move piece
- ↑ or X: Rotate piece
- ↓ : Soft drop
- Space: Hard drop
- R: Restart (when game over)

**Features:**
- 7 tetromino types
- Line clearing with scoring
- Progressive difficulty (speed increases with level)
- Game over detection

### Pong

Classic arcade tennis game.

**Controls:**
- W/S: Left paddle (up/down)
- ↑/↓: Right paddle (up/down)
- Space: Start next round (after scoring)

**Features:**
- Two-player local multiplayer
- Ball physics with paddle angle influence
- First to 7 wins
- Speed increases on paddle hits

## Demo

Open `minigame-test.html` in a browser to see the system in action:

```bash
# From LittleJS root directory
cd examples/game
python3 -m http.server 8000
# Open http://localhost:8000/minigame-test.html
```

## Architecture

### Rendering Pipeline

1. **In-World Mode:**
   - Minigame renders to OffscreenCanvas
   - PCObject.renderInWorld() draws canvas to world position using Canvas2D
   - Camera transform is applied manually

2. **Fullscreen Mode:**
   - Minigame renders to OffscreenCanvas
   - Canvas is scaled to fill main canvas
   - Exit hint is drawn on top

### Input Routing

- When no minigame is active: normal LittleJS input works
- When minigame is active:
  - `activeMinigame` is set
  - Minigame's input helpers check `this.active` flag
  - Main game is paused
  - Double-escape detection uses timestamp comparison

### Physics Integration

PC objects are full physics objects:
- They have mass and collision
- They can be pushed by the player
- They interact with the game world
- Multiple PCs can exist simultaneously

## Customization

### Styling PC Objects

Extend `PCObject` to customize appearance:

```javascript
export class StyledPCObject extends PCObject {
    render() {
        if (this.minigame.active) {
            super.render(); // Fullscreen mode
            return;
        }

        // Custom in-world rendering
        LJS.drawRect(this.pos, this.size, rgb(0.2, 0.2, 0.3));
        
        // Draw screen bezel
        const screenPos = this.pos.add(this.screenOffset);
        LJS.drawRect(screenPos, this.screenSize.add(vec2(0.2, 0.2)), rgb(0.1, 0.1, 0.15));
        
        // Render minigame
        const ctx = this.minigame.context;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.minigame.width, this.minigame.height);
        this.minigame.render(ctx);
        
        // Draw to world
        this.renderInWorld();
    }
}
```

### PC Configuration

Adjust PC properties:

```javascript
const pc = new PCObject(pos, game);
pc.screenSize = vec2(3, 2); // Larger screen
pc.screenOffset = vec2(0, 0.5); // Higher on PC
pc.mass = 10; // Heavier (harder to push)
pc.color = rgb(0.5, 0, 0.5); // Purple case
```

## Integration with Existing Games

To add to your existing LittleJS game:

1. Import the minigame system:
```javascript
import { PCObject, TetrisGame, PongGame } from './minigameSystem.js';
```

2. Create PCs in your `gameInit()`:
```javascript
function gameInit() {
    // Your existing init code...
    
    const pc = new PCObject(vec2(10, 0), new TetrisGame());
}
```

3. That's it! The system handles everything automatically.

## Performance Notes

- Each minigame renders to its own OffscreenCanvas
- In-world rendering uses Canvas2D (not WebGL) for dynamic textures
- Minigames only update when their PC's update() is called
- Only one minigame can be fullscreen at a time
- Consider limiting the number of simultaneous PCs (recommend 2-4)

## Troubleshooting

**Minigame doesn't appear on PC screen:**
- Check that `minigame.init()` was called
- Ensure `minigame.render(ctx)` is drawing to the provided context
- Verify canvas dimensions are reasonable (not too large)

**Input not working in fullscreen:**
- Ensure you're using `this.isKeyDown()` and `this.wasKeyPressed()` helpers
- Check that `this.active` is true when you expect input

**PC is invisible:**
- Make sure PC has a color or tile texture
- Check that PC's `renderOrder` isn't behind other objects
- Verify position is within camera view

**Performance issues:**
- Reduce minigame canvas resolution
- Limit number of PC objects
- Optimize minigame render() to only draw what's necessary

## License

MIT - Same as LittleJS
