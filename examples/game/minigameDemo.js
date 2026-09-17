/**
 * Minigame Demo
 * - Demonstrates how to add PC objects with minigames to your game world
 * - Shows Tetris and Pong running on in-game PC screens
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { PCObject, TetrisGame, PongGame, getActiveMinigame } from './minigameSystem.js';
const {vec2, rgb, TileInfo} = LJS;

export function createMinigameDemo() {
    // Create two PC objects in the world
    const tetrisPC = new PCObject(
        vec2(-5, 0),
        new TetrisGame(),
        undefined // No tile texture, will use solid color
    );

    const pongPC = new PCObject(
        vec2(5, 0),
        new PongGame(),
        undefined
    );

    // Add some visual indicators
    tetrisPC.renderOrder = 1000;
    pongPC.renderOrder = 1000;

    console.log('Minigame Demo: Created Tetris and Pong PCs');
    console.log('Double-click on a screen to play fullscreen!');

    return { tetrisPC, pongPC };
}

// Custom render for PC objects to look like computers
export class StyledPCObject extends PCObject {
    render() {
        // IMPORTANT: When ANY minigame is fullscreen, only render that PC
        // This prevents other PCs from drawing over the fullscreen game
        const activeMinigame = getActiveMinigame();
        if (activeMinigame && activeMinigame !== this.minigame) {
            return; // Skip rendering this PC when another is fullscreen
        }

        // Render minigame to its canvas first
        const ctx = this.minigame.context;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.minigame.width, this.minigame.height);
        this.minigame.render(ctx);

        if (this.minigame.active) {
            // Fullscreen mode
            const mainCtx = LJS.mainContext;
            mainCtx.save();
            mainCtx.imageSmoothingEnabled = false;

            const canvasSize = LJS.mainCanvasSize;
            mainCtx.drawImage(this.minigame.canvas, 0, 0, canvasSize.x, canvasSize.y);

            mainCtx.fillStyle = 'rgba(255,255,255,0.7)';
            mainCtx.font = '20px monospace';
            mainCtx.fillText('Double-tap ESC to exit', 20, canvasSize.y - 20);

            mainCtx.restore();
            return; // Don't render PC body when fullscreen
        }

        // Draw PC case
        LJS.drawRect(this.pos, this.size, rgb(0.15, 0.15, 0.2));

        // Draw keyboard
        const keyboardPos = this.pos.add(vec2(0, -0.9));
        LJS.drawRect(keyboardPos, vec2(2.4, 0.4), rgb(0.1, 0.1, 0.15));

        // Draw screen bezel
        const screenPos = this.pos.add(this.screenOffset);
        const bezelSize = this.screenSize.add(vec2(0.3, 0.3));
        LJS.drawRect(screenPos, bezelSize, rgb(0.05, 0.05, 0.1));

        // Draw minigame screen in world (minigame already rendered above)
        this.renderInWorld();

        // Draw indicator light
        const lightPos = this.pos.add(vec2(-1, -0.9));
        const lightColor = this.minigame.initialized ? rgb(0, 1, 0) : rgb(1, 0, 0);
        LJS.drawRect(lightPos, vec2(0.1, 0.1), lightColor);
    }
}
