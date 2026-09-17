/**
 * Example: How to integrate minigame system into your existing game.js
 *
 * This shows the minimal changes needed to add PC objects with minigames
 * to your existing LittleJS game.
 */

// 1. Add imports at the top of your game.js file:
import { PCObject, TetrisGame, PongGame, StyledPCObject } from './minigameSystem.js';
import { StyledPCObject as CustomPC } from './minigameDemo.js';

// 2. In your gameInit() function, create PC objects:

function gameInit() {
    // ... your existing initialization code ...

    // Create PCs at specific world positions
    const tetrisPC = new CustomPC(
        vec2(-8, 2),        // Position in world
        new TetrisGame()    // Minigame instance
    );

    const pongPC = new CustomPC(
        vec2(8, 2),
        new PongGame()
    );

    // Optional: Store references if you need to interact with them later
    // window.minigamePCs = { tetrisPC, pongPC };

    console.log('Minigame PCs created! Double-click screens to play.');
}

// 3. That's it! The system handles everything else automatically:
// - PC objects are added to engineObjects automatically
// - They update and render with the rest of your game
// - Input routing switches when you double-click a screen
// - Double-tap ESC to exit fullscreen mode

// Optional: Add UI hints in your gameRenderPost():

function gameRenderPost() {
    // ... your existing post-render code ...

    // Draw labels above PCs (only when not fullscreen)
    if (window.minigamePCs) {
        const { tetrisPC, pongPC } = window.minigamePCs;

        if (tetrisPC && !tetrisPC.minigame.active) {
            const pos = tetrisPC.pos.add(vec2(0, 2));
            drawText('TETRIS', pos, 0.4, WHITE, 2, BLACK, undefined, 'center');
        }

        if (pongPC && !pongPC.minigame.active) {
            const pos = pongPC.pos.add(vec2(0, 2));
            drawText('PONG', pos, 0.4, WHITE, 2, BLACK, undefined, 'center');
        }
    }
}

// Advanced: Create multiple PCs dynamically

function spawnMinigamePC(position, gameType) {
    const minigameMap = {
        'tetris': TetrisGame,
        'pong': PongGame,
        // Add your custom minigames here
    };

    const GameClass = minigameMap[gameType];
    if (!GameClass) {
        console.error(`Unknown minigame type: ${gameType}`);
        return null;
    }

    return new CustomPC(position, new GameClass());
}

// Usage:
// spawnMinigamePC(vec2(10, 5), 'tetris');
// spawnMinigamePC(vec2(-10, 5), 'pong');

// Advanced: Custom interaction

class InteractivePC extends PCObject {
    constructor(pos, minigame) {
        super(pos, minigame);
        this.interactionPrompt = 'Press E to play';
        this.playerNearby = false;
    }

    update() {
        super.update();

        // Check if player is nearby
        if (window.player) {
            const dist = this.pos.distance(window.player.pos);
            this.playerNearby = dist < 3;

            // Activate on E key when nearby
            if (this.playerNearby && keyWasPressed('KeyE') && !this.minigame.active) {
                this.activateFullscreen();
            }
        }
    }

    render() {
        super.render();

        // Draw interaction prompt
        if (this.playerNearby && !this.minigame.active) {
            const promptPos = this.pos.add(vec2(0, 2.5));
            drawText(this.interactionPrompt, promptPos, 0.3, WHITE, 2, BLACK, undefined, 'center');
        }
    }
}

// Advanced: Minigame with game world integration

class IntegratedMinigame extends Minigame {
    constructor(gameState) {
        super(320, 240);
        this.gameState = gameState; // Reference to main game state
    }

    init() {
        // Access main game state
        console.log('Player score:', this.gameState.playerScore);
    }

    update() {
        // Minigame logic that can affect main game
        if (this.minigameCompleted) {
            this.gameState.playerScore += 100;
            this.gameState.unlockedLevel = true;
        }
    }

    render(ctx) {
        // Render minigame
    }
}

// Usage:
// const gameState = { playerScore: 0, unlockedLevel: false };
// const pc = new PCObject(vec2(0, 0), new IntegratedMinigame(gameState));
