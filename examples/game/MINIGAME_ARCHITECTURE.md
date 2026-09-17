# Minigame System Architecture

## Design Philosophy

The minigame system was designed to answer the question: **"Can we embed smaller games within a LittleJS game world?"**

The answer is yes, and LittleJS's own architecture provides an excellent specification for minigames.

## Core Concept

Each minigame is a self-contained game that:
1. Renders to its own OffscreenCanvas
2. Has its own update loop
3. Receives input when active
4. Can be displayed in-world or fullscreen

## Why Use LittleJS's Interface?

LittleJS already has a clean, minimal game interface:
```javascript
engineInit(gameInit, gameUpdate, gameUpdatePost, gameRender, gameRenderPost)
```

Our minigame interface mirrors this but simplified:
```javascript
class Minigame {
    init()           // Like gameInit
    update()         // Like gameUpdate
    render(context)  // Like gameRender
}
```

This makes it familiar for LittleJS developers and allows existing LittleJS games to potentially be adapted as minigames.

## Architecture Layers

### Layer 1: Minigame Base Class

```
Minigame
├── canvas (OffscreenCanvas)
├── context (2D rendering context)
├── active (fullscreen flag)
└── Input helpers (isKeyDown, wasKeyPressed, getMousePos)
```

**Responsibilities:**
- Provides canvas for rendering
- Abstracts input routing
- Manages active state

**Design Decision:** Use OffscreenCanvas for better performance and to avoid DOM manipulation.

### Layer 2: PCObject (Physics Integration)

```
PCObject extends EngineObject
├── minigame (Minigame instance)
├── screenSize (display dimensions)
├── screenOffset (screen position on PC)
└── Physics (mass, collision, solid)
```

**Responsibilities:**
- Physical object in game world
- Hosts minigame instance
- Handles activation/deactivation
- Renders minigame in-world or fullscreen

**Design Decision:** Extend EngineObject so PCs are full physics objects that interact with the game world naturally.

### Layer 3: Input Routing

```
Global State
├── activeMinigame (null or Minigame instance)
└── escapeKeyPressTime (for double-tap detection)
```

**Input Flow:**
1. LittleJS captures raw input (keyboard, mouse, gamepad)
2. Minigame checks `this.active` flag before reading input
3. When active, main game is paused
4. Double-escape deactivates

**Design Decision:** Use a simple global state rather than complex event system. This keeps the implementation straightforward and debuggable.

## Rendering Pipeline

### In-World Mode

```
Minigame.render(ctx)
    ↓
OffscreenCanvas
    ↓
PCObject.renderInWorld()
    ↓
Canvas2D drawImage with camera transform
    ↓
Main Canvas (as texture in world)
```

**Why Canvas2D?** Dynamic textures are complex in WebGL. Canvas2D's `drawImage()` handles this trivially and integrates well with LittleJS's hybrid rendering.

### Fullscreen Mode

```
Minigame.render(ctx)
    ↓
OffscreenCanvas
    ↓
PCObject.render()
    ↓
Scale to fill screen
    ↓
Main Canvas (fullscreen)
```

**Benefit:** Same rendering code works in both modes. Only the final blit changes.

## Key Design Decisions

### 1. OffscreenCanvas vs Regular Canvas

**Decision:** OffscreenCanvas

**Rationale:**
- No DOM manipulation needed
- Better performance (can run off main thread)
- Cleaner API (just a drawing surface)
- Already used by LittleJS internally

### 2. Camera Transform Handling

**Decision:** Manual transform in renderInWorld()

**Rationale:**
- LittleJS uses hybrid rendering (WebGL + Canvas2D)
- Dynamic textures don't work cleanly with WebGL batching
- Canvas2D gives us full control over transform
- Camera properties are exposed (cameraPos, cameraScale)

### 3. Input Routing Strategy

**Decision:** Simple boolean flag + helpers

**Rationale:**
- No need for complex event system
- Minigame code is straightforward (`this.isKeyDown()`)
- Easy to debug (just check `activeMinigame`)
- Follows principle of least surprise

### 4. Activation Mechanism

**Decision:** Double-click for fullscreen, double-escape to exit

**Rationale:**
- Single-click would interfere with dragging
- Double-click is unambiguous intent
- Double-escape prevents accidental exits
- Matches common UX patterns (fullscreen videos, etc.)

### 5. Physics Integration

**Decision:** PCs are full EngineObjects with physics

**Rationale:**
- Feels natural in game world
- No special-casing in collision system
- Can push PCs around
- Enables creative interactions (stacking PCs, throwing them, etc.)

## Interaction Patterns

### Pattern 1: Static Arcade Cabinet

```javascript
const pc = new PCObject(vec2(10, 0), new TetrisGame());
pc.mass = 0; // Make static (immovable)
```

Use case: Arcade-style setup, PC can't be moved.

### Pattern 2: Moveable Computer

```javascript
const pc = new PCObject(vec2(10, 0), new PongGame());
pc.mass = 5; // Heavy but pushable
```

Use case: Diegetic computing device that's part of the world.

### Pattern 3: Collectible/Carriable

```javascript
const pc = new PCObject(vec2(10, 0), new MyGame());
pc.mass = 0.5; // Light
// Implement carrying mechanic in player code
```

Use case: Portable gaming device, player can carry it around.

### Pattern 4: Shared State Integration

```javascript
class IntegratedGame extends Minigame {
    constructor(worldState) {
        super(320, 240);
        this.worldState = worldState;
    }
    
    update() {
        // Minigame affects world
        if (this.won) {
            this.worldState.doorUnlocked = true;
        }
    }
}
```

Use case: Minigame completion affects main game (unlocks, story progression).

## Performance Considerations

### Canvas Resolution

Minigames render at fixed resolution (e.g., 320x240 for Tetris).

**Tradeoff:**
- Lower res = faster, more "retro" look
- Higher res = slower, crisper graphics

**Recommendation:** 320-480px width for most minigames.

### Update Frequency

Minigames update every frame (60fps) when their PC's `update()` is called.

**Optimization:** If you have many PCs, cull updates for off-screen PCs:

```javascript
update() {
    if (this.pos.distance(cameraPos) > 20) return; // Skip if far away
    super.update();
}
```

### Rendering Cost

In-world rendering uses Canvas2D `drawImage()` which is fast but not free.

**Optimization:** For many PCs, reduce update frequency:

```javascript
update() {
    this.frameCount = (this.frameCount || 0) + 1;
    if (this.frameCount % 2 === 0) {
        this.minigame.update(); // Update at 30fps instead of 60fps
    }
    super.update();
}
```

## Extending the System

### Adding New Minigames

1. Extend `Minigame` base class
2. Implement `init()`, `update()`, `render(ctx)`
3. Use input helpers for controls
4. Create PCObject with your minigame

### Custom PC Appearance

Extend `PCObject` or use `StyledPCObject` from the demo:

```javascript
class MyPC extends PCObject {
    render() {
        if (this.minigame.active) {
            super.render(); // Fullscreen
            return;
        }
        
        // Custom appearance
        drawCustomPCGraphics(this.pos);
        this.renderInWorld(); // Show minigame screen
    }
}
```

### Advanced Input

Minigames can access:
- Keyboard via `isKeyDown()`, `wasKeyPressed()`
- Mouse via `getMousePos()` (in minigame canvas space)
- Gamepad through LittleJS's gamepad functions

### Inter-Minigame Communication

Share state through constructor:

```javascript
const sharedState = { score: 0, items: [] };
const pc1 = new PCObject(pos1, new Game1(sharedState));
const pc2 = new PCObject(pos2, new Game2(sharedState));
```

## Potential Extensions

### Networked Minigames

Add WebSocket or WebRTC to sync state:

```javascript
class NetworkedPong extends PongGame {
    constructor(socket) {
        super();
        this.socket = socket;
    }
    
    update() {
        super.update();
        this.socket.send(JSON.stringify(this.getState()));
    }
}
```

### Save States

Serialize minigame state:

```javascript
class SaveableGame extends Minigame {
    save() {
        return {
            score: this.score,
            level: this.level,
            // ...
        };
    }
    
    load(state) {
        this.score = state.score;
        this.level = state.level;
        // ...
    }
}
```

### Minigame Hot-Swapping

Change the minigame on a PC dynamically:

```javascript
function swapMinigame(pc, newGameClass) {
    pc.minigame = new newGameClass();
    pc.minigame.init();
}
```

### VR/AR PCs

In a 3D LittleJS game, render minigames on 3D planes:

```javascript
// Pseudo-code for 3D integration
class VRMinigameScreen {
    render() {
        drawQuadWithTexture(
            this.position,
            this.rotation,
            this.minigame.canvas
        );
    }
}
```

## Limitations

### Current Limitations

1. **One fullscreen at a time** - Only one minigame can be fullscreen
2. **No audio isolation** - Minigames share LittleJS's audio context
3. **Fixed resolution** - Canvas size set at construction
4. **No multi-window** - Can't pop minigame into separate browser window

### Potential Solutions

1. **Multiple fullscreen:** Add z-index system, stack minigames
2. **Audio isolation:** Create separate AudioContext per minigame
3. **Dynamic resolution:** Rebuild canvas on resize (expensive)
4. **Multi-window:** Use window.open(), sync via postMessage

## Testing Strategy

### Unit Tests

Test minigame logic independently:

```javascript
const game = new TetrisGame();
game.init();
game.currentPiece.x = 5;
game.update(); // Simulate frame
assert(game.currentPiece.x === 5);
```

### Integration Tests

Test PC-minigame interaction:

```javascript
const pc = new PCObject(vec2(0, 0), new TestGame());
pc.update(); // Should call minigame.update()
assert(pc.minigame.updateCalled);
```

### Visual Tests

Record canvas output and compare:

```javascript
game.render(ctx);
const imageData = ctx.getImageData(0, 0, width, height);
// Compare against reference image
```

## Conclusion

The minigame system leverages LittleJS's architecture to create a clean, extensible way to embed games within games. By using LittleJS's own patterns (EngineObject, update loops, rendering pipeline), the system feels native and requires minimal boilerplate.

The key insight is that **OffscreenCanvas + input routing + physics integration = seamless minigames in a game world.**
