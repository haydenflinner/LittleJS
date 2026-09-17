/**
 * Minigame System for LittleJS
 * - Allows embedding smaller games within the main game world
 * - Minigames render to their own canvas and can be displayed in-world or fullscreen
 * - Input routing switches between main game and active minigame
 * - Double-tap ESC to exit fullscreen mode
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
const {vec2, hsl, rgb} = LJS;

// Track active minigame for input routing
let activeMinigame = null;
let activePC = null; // Track the PC object too
let escapeKeyPressTime = 0;
const DOUBLE_ESCAPE_WINDOW_MS = 400;

// Export for external access (e.g., exit buttons)
if (typeof window !== 'undefined') {
    window.activeMinigame = null;
    window.activePC = null;
}

/**
 * Base class for minigames
 * Each minigame implements: init(), update(), render(context)
 */
export class Minigame {
    constructor(width, height) {
        this.width = width;
        this.height = height;
        this.canvas = new OffscreenCanvas(width, height);
        this.context = this.canvas.getContext('2d');
        this.active = false; // true when fullscreen
        this.initialized = false;
    }

    // Override these in subclasses
    init() {}
    update() {}
    render(context) {}
    handleInput() {}

    // Input helpers that work whether active or not
    isKeyDown(key) {
        return this.active && LJS.keyIsDown(key);
    }

    wasKeyPressed(key) {
        return this.active && LJS.keyWasPressed(key);
    }

    getMousePos(displayPos, displaySize) {
        if (!this.active) return null;
        const mouse = LJS.mousePosScreen;
        // Map from screen space to minigame canvas space
        const canvasSize = LJS.mainCanvasSize;
        const x = (mouse.x / canvasSize.x) * this.width;
        const y = (mouse.y / canvasSize.y) * this.height;
        return vec2(x, y);
    }
}

/**
 * PC Object - A physical object in the game world that hosts a minigame
 */
export class PCObject extends LJS.EngineObject {
    constructor(pos, minigame, tileInfo) {
        const size = vec2(3, 2.5); // PC screen size in world units
        super(pos, size, tileInfo, 0, rgb(0.2, 0.2, 0.25));

        this.minigame = minigame;
        this.screenOffset = vec2(0, 0.3); // Offset for screen on PC model
        this.screenSize = vec2(2.6, 1.8); // Visible screen area

        // Make it a solid object
        this.mass = 1;
        this.collideTiles = true;
        this.collideSolidObjects = true;
        this.isSolid = true;

        // Initialize minigame
        if (!this.minigame.initialized) {
            this.minigame.init();
            this.minigame.initialized = true;
        }
    }

    update() {
        super.update();

        // Check for double-click to activate fullscreen
        if (!this.minigame.active) {
            const mousePos = LJS.mousePos;
            const dist = mousePos.distance(this.pos.add(this.screenOffset));

            if (dist < this.screenSize.length() / 2 && LJS.mouseWasPressed(0)) {
                // Check for double-click (two clicks within 300ms)
                const now = Date.now();
                if (!this.lastClickTime || now - this.lastClickTime > 300) {
                    this.lastClickTime = now;
                } else {
                    this.activateFullscreen();
                    this.lastClickTime = 0;
                }
            }
        }

        // Update minigame only when not paused (when in-world mode)
        // When active/fullscreen, update happens via updateActiveMinigame()
        if (!this.minigame.active) {
            // Optionally update in-world minigame at reduced rate
            // this.minigame.update();
        }
    }

    render() {
        // IMPORTANT: When ANY minigame is fullscreen, only render that PC
        // This prevents other PCs from drawing over the fullscreen game
        // Check: activeMinigame exists AND this is not the active one
        if (activeMinigame && activeMinigame !== this.minigame) {
            return; // Skip rendering this PC when another is fullscreen
        }

        // Render minigame to its canvas
        const ctx = this.minigame.context;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.minigame.width, this.minigame.height);
        this.minigame.render(ctx);

        if (this.minigame.active) {
            // Fullscreen mode - render to main canvas
            const mainCtx = LJS.mainContext;
            mainCtx.save();
            mainCtx.imageSmoothingEnabled = false;

            // Fill screen with game
            const canvasSize = LJS.mainCanvasSize;
            mainCtx.drawImage(this.minigame.canvas, 0, 0, canvasSize.x, canvasSize.y);

            // Draw exit hint
            mainCtx.fillStyle = 'rgba(255,255,255,0.7)';
            mainCtx.font = '20px monospace';
            mainCtx.fillText('Double-tap ESC to exit', 20, canvasSize.y - 20);

            mainCtx.restore();
        } else {
            // In-world mode - render PC body and screen
            super.render();
            this.renderInWorld();
        }
    }

    renderInWorld() {
        // Draw the minigame canvas as a texture on the screen area
        const screenPos = this.pos.add(this.screenOffset);

        // Use canvas2d to draw the minigame canvas texture
        // This is more compatible than trying to use WebGL with a dynamic texture
        const ctx = LJS.mainContext;
        ctx.save();

        // Transform to world space
        const cameraPos = LJS.cameraPos;
        const cameraScale = LJS.cameraScale;
        const screenCenter = LJS.mainCanvasSize.scale(0.5);

        // Apply camera transform
        ctx.translate(screenCenter.x, screenCenter.y);
        ctx.scale(cameraScale, -cameraScale); // flip y for world coords
        ctx.translate(-cameraPos.x, -cameraPos.y);

        // Draw at world position
        const worldSize = this.screenSize;
        ctx.drawImage(
            this.minigame.canvas,
            screenPos.x - worldSize.x / 2,
            screenPos.y - worldSize.y / 2,
            worldSize.x,
            worldSize.y
        );

        ctx.restore();
    }

    activateFullscreen() {
        if (activeMinigame && activeMinigame !== this.minigame) {
            activeMinigame.active = false;
            // Call deactivate if method exists
            if (typeof activeMinigame.deactivate === 'function') {
                activeMinigame.deactivate();
            }
        }
        this.minigame.active = true;
        activeMinigame = this.minigame;
        activePC = this;

        // Export to window for external access
        window.activeMinigame = activeMinigame;
        window.activePC = activePC;

        LJS.setPaused(true); // Pause main game

        // Call activate if method exists
        if (typeof this.minigame.activate === 'function') {
            this.minigame.activate();
        }
    }

    deactivateFullscreen() {
        // Call deactivate if method exists
        if (this.minigame && typeof this.minigame.deactivate === 'function') {
            this.minigame.deactivate();
        }

        // Clear global state FIRST before changing instance state
        // This prevents a race condition where both PCs skip rendering
        activeMinigame = null;
        activePC = null;

        // Clear window references
        window.activeMinigame = null;
        window.activePC = null;

        this.minigame.active = false;
        LJS.setPaused(false); // Resume main game
    }
}

/**
 * Tetris Minigame
 */
export class TetrisGame extends Minigame {
    constructor() {
        super(320, 480); // 2:3 aspect ratio
        this.grid = [];
        this.currentPiece = null;
        this.gameOver = false;
        this.score = 0;
        this.level = 1;
        this.dropTimer = 0;
        this.dropSpeed = 30; // frames per drop

        // Tetromino shapes (I, O, T, S, Z, J, L)
        this.pieces = [
            [[1,1,1,1]], // I
            [[1,1],[1,1]], // O
            [[0,1,0],[1,1,1]], // T
            [[0,1,1],[1,1,0]], // S
            [[1,1,0],[0,1,1]], // Z
            [[1,0,0],[1,1,1]], // J
            [[0,0,1],[1,1,1]]  // L
        ];

        this.colors = [
            rgb(0, 1, 1), // cyan
            rgb(1, 1, 0), // yellow
            rgb(0.5, 0, 0.5), // purple
            rgb(0, 1, 0), // green
            rgb(1, 0, 0), // red
            rgb(0, 0, 1), // blue
            rgb(1, 0.5, 0)  // orange
        ];

        this.cols = 10;
        this.rows = 20;
        this.blockSize = 20;
    }

    init() {
        this.grid = Array(this.rows).fill().map(() => Array(this.cols).fill(0));
        this.spawnPiece();
        this.gameOver = false;
        this.score = 0;
    }

    spawnPiece() {
        const type = Math.floor(Math.random() * this.pieces.length);
        this.currentPiece = {
            shape: this.pieces[type],
            color: this.colors[type],
            x: Math.floor(this.cols / 2) - 1,
            y: 0,
            type
        };

        if (this.checkCollision(0, 0)) {
            this.gameOver = true;
        }
    }

    checkCollision(dx, dy, newShape) {
        const shape = newShape || this.currentPiece.shape;
        const x = this.currentPiece.x + dx;
        const y = this.currentPiece.y + dy;

        for (let row = 0; row < shape.length; row++) {
            for (let col = 0; col < shape[row].length; col++) {
                if (shape[row][col]) {
                    const newY = y + row;
                    const newX = x + col;
                    if (newX < 0 || newX >= this.cols || newY >= this.rows) {
                        return true;
                    }
                    if (newY >= 0 && this.grid[newY][newX]) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    rotate() {
        const oldShape = this.currentPiece.shape;
        const newShape = oldShape[0].map((_, i) =>
            oldShape.map(row => row[i]).reverse()
        );

        if (!this.checkCollision(0, 0, newShape)) {
            this.currentPiece.shape = newShape;
        }
    }

    lockPiece() {
        const {shape, x, y, type} = this.currentPiece;
        for (let row = 0; row < shape.length; row++) {
            for (let col = 0; col < shape[row].length; col++) {
                if (shape[row][col] && y + row >= 0) {
                    this.grid[y + row][x + col] = type + 1;
                }
            }
        }
        this.clearLines();
        this.spawnPiece();
    }

    clearLines() {
        let linesCleared = 0;
        for (let row = this.rows - 1; row >= 0; row--) {
            if (this.grid[row].every(cell => cell !== 0)) {
                this.grid.splice(row, 1);
                this.grid.unshift(Array(this.cols).fill(0));
                linesCleared++;
                row++; // Check same row again
            }
        }
        if (linesCleared > 0) {
            this.score += linesCleared * linesCleared * 100;
            this.level = Math.floor(this.score / 1000) + 1;
            this.dropSpeed = Math.max(5, 30 - this.level * 2);
        }
    }

    update() {
        if (this.gameOver) {
            if (this.wasKeyPressed('KeyR')) {
                this.init();
            }
            return;
        }

        // Input handling
        if (this.wasKeyPressed('ArrowLeft') && !this.checkCollision(-1, 0)) {
            this.currentPiece.x--;
        }
        if (this.wasKeyPressed('ArrowRight') && !this.checkCollision(1, 0)) {
            this.currentPiece.x++;
        }
        if (this.wasKeyPressed('ArrowDown')) {
            if (!this.checkCollision(0, 1)) {
                this.currentPiece.y++;
                this.score += 1;
            }
        }
        if (this.wasKeyPressed('ArrowUp') || this.wasKeyPressed('KeyX')) {
            this.rotate();
        }
        if (this.wasKeyPressed('Space')) {
            // Hard drop
            while (!this.checkCollision(0, 1)) {
                this.currentPiece.y++;
                this.score += 2;
            }
            this.lockPiece();
            this.dropTimer = 0;
            return;
        }

        // Auto drop
        this.dropTimer++;
        if (this.dropTimer >= this.dropSpeed) {
            this.dropTimer = 0;
            if (!this.checkCollision(0, 1)) {
                this.currentPiece.y++;
            } else {
                this.lockPiece();
            }
        }
    }

    render(ctx) {
        const offsetX = (this.width - this.cols * this.blockSize) / 2;
        const offsetY = 40;

        // Background
        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, this.width, this.height);

        // Grid
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1;
        for (let row = 0; row <= this.rows; row++) {
            ctx.beginPath();
            ctx.moveTo(offsetX, offsetY + row * this.blockSize);
            ctx.lineTo(offsetX + this.cols * this.blockSize, offsetY + row * this.blockSize);
            ctx.stroke();
        }
        for (let col = 0; col <= this.cols; col++) {
            ctx.beginPath();
            ctx.moveTo(offsetX + col * this.blockSize, offsetY);
            ctx.lineTo(offsetX + col * this.blockSize, offsetY + this.rows * this.blockSize);
            ctx.stroke();
        }

        // Draw locked blocks
        for (let row = 0; row < this.rows; row++) {
            for (let col = 0; col < this.cols; col++) {
                if (this.grid[row][col]) {
                    const color = this.colors[this.grid[row][col] - 1];
                    ctx.fillStyle = color.toString();
                    ctx.fillRect(
                        offsetX + col * this.blockSize + 1,
                        offsetY + row * this.blockSize + 1,
                        this.blockSize - 2,
                        this.blockSize - 2
                    );
                }
            }
        }

        // Draw current piece
        if (this.currentPiece) {
            ctx.fillStyle = this.currentPiece.color.toString();
            const {shape, x, y} = this.currentPiece;
            for (let row = 0; row < shape.length; row++) {
                for (let col = 0; col < shape[row].length; col++) {
                    if (shape[row][col]) {
                        ctx.fillRect(
                            offsetX + (x + col) * this.blockSize + 1,
                            offsetY + (y + row) * this.blockSize + 1,
                            this.blockSize - 2,
                            this.blockSize - 2
                        );
                    }
                }
            }
        }

        // UI
        ctx.fillStyle = '#fff';
        ctx.font = '20px monospace';
        ctx.fillText('TETRIS', 10, 25);
        ctx.font = '14px monospace';
        ctx.fillText(`Score: ${this.score}`, 10, 460);
        ctx.fillText(`Level: ${this.level}`, 240, 460);

        if (this.gameOver) {
            ctx.fillStyle = 'rgba(0,0,0,0.8)';
            ctx.fillRect(0, 0, this.width, this.height);
            ctx.fillStyle = '#fff';
            ctx.font = '30px monospace';
            ctx.fillText('GAME OVER', 60, 200);
            ctx.font = '16px monospace';
            ctx.fillText('Press R to restart', 75, 250);
        } else {
            ctx.font = '12px monospace';
            ctx.fillText('←→: Move  ↑: Rotate', 60, 440);
            ctx.fillText('Space: Drop', 95, 455);
        }
    }
}

/**
 * Pong Minigame
 */
export class PongGame extends Minigame {
    constructor() {
        super(400, 300);
        this.paddleHeight = 60;
        this.paddleWidth = 10;
        this.ballSize = 8;
        this.reset();
    }

    init() {
        this.reset();
    }

    reset() {
        this.leftY = this.height / 2;
        this.rightY = this.height / 2;
        this.ballX = this.width / 2;
        this.ballY = this.height / 2;

        const angle = (Math.random() - 0.5) * Math.PI / 3;
        const speed = 3;
        this.ballVX = (Math.random() > 0.5 ? 1 : -1) * speed * Math.cos(angle);
        this.ballVY = speed * Math.sin(angle);

        this.leftScore = 0;
        this.rightScore = 0;
        this.paused = false;
    }

    update() {
        if (this.paused) {
            if (this.wasKeyPressed('Space')) {
                this.paused = false;
            }
            return;
        }

        // Left paddle (W/S keys)
        if (this.isKeyDown('KeyW')) {
            this.leftY = Math.max(this.paddleHeight / 2, this.leftY - 5);
        }
        if (this.isKeyDown('KeyS')) {
            this.leftY = Math.min(this.height - this.paddleHeight / 2, this.leftY + 5);
        }

        // Right paddle (Arrow keys)
        if (this.isKeyDown('ArrowUp')) {
            this.rightY = Math.max(this.paddleHeight / 2, this.rightY - 5);
        }
        if (this.isKeyDown('ArrowDown')) {
            this.rightY = Math.min(this.height - this.paddleHeight / 2, this.rightY + 5);
        }

        // Ball movement
        this.ballX += this.ballVX;
        this.ballY += this.ballVY;

        // Ball collision with top/bottom
        if (this.ballY <= this.ballSize / 2 || this.ballY >= this.height - this.ballSize / 2) {
            this.ballVY *= -1;
        }

        // Ball collision with paddles
        const leftPaddleX = 20;
        const rightPaddleX = this.width - 20;

        // Left paddle
        if (this.ballX <= leftPaddleX + this.paddleWidth / 2 + this.ballSize / 2 &&
            this.ballX >= leftPaddleX &&
            this.ballY >= this.leftY - this.paddleHeight / 2 &&
            this.ballY <= this.leftY + this.paddleHeight / 2) {
            this.ballVX = Math.abs(this.ballVX) * 1.05;
            const offset = (this.ballY - this.leftY) / (this.paddleHeight / 2);
            this.ballVY += offset * 2;
        }

        // Right paddle
        if (this.ballX >= rightPaddleX - this.paddleWidth / 2 - this.ballSize / 2 &&
            this.ballX <= rightPaddleX &&
            this.ballY >= this.rightY - this.paddleHeight / 2 &&
            this.ballY <= this.rightY + this.paddleHeight / 2) {
            this.ballVX = -Math.abs(this.ballVX) * 1.05;
            const offset = (this.ballY - this.rightY) / (this.paddleHeight / 2);
            this.ballVY += offset * 2;
        }

        // Scoring
        if (this.ballX < 0) {
            this.rightScore++;
            this.resetBall();
        } else if (this.ballX > this.width) {
            this.leftScore++;
            this.resetBall();
        }

        // Check win condition
        if (this.leftScore >= 7 || this.rightScore >= 7) {
            this.paused = true;
        }
    }

    resetBall() {
        this.ballX = this.width / 2;
        this.ballY = this.height / 2;
        const angle = (Math.random() - 0.5) * Math.PI / 3;
        const speed = 3;
        this.ballVX = (Math.random() > 0.5 ? 1 : -1) * speed * Math.cos(angle);
        this.ballVY = speed * Math.sin(angle);
    }

    render(ctx) {
        // Background
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, this.width, this.height);

        // Center line
        ctx.strokeStyle = '#444';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 10]);
        ctx.beginPath();
        ctx.moveTo(this.width / 2, 0);
        ctx.lineTo(this.width / 2, this.height);
        ctx.stroke();
        ctx.setLineDash([]);

        // Paddles
        ctx.fillStyle = '#fff';
        const leftPaddleX = 20;
        const rightPaddleX = this.width - 20;

        ctx.fillRect(
            leftPaddleX - this.paddleWidth / 2,
            this.leftY - this.paddleHeight / 2,
            this.paddleWidth,
            this.paddleHeight
        );

        ctx.fillRect(
            rightPaddleX - this.paddleWidth / 2,
            this.rightY - this.paddleHeight / 2,
            this.paddleWidth,
            this.paddleHeight
        );

        // Ball
        ctx.beginPath();
        ctx.arc(this.ballX, this.ballY, this.ballSize / 2, 0, Math.PI * 2);
        ctx.fill();

        // Scores
        ctx.font = '40px monospace';
        ctx.fillText(this.leftScore, this.width / 4, 50);
        ctx.fillText(this.rightScore, 3 * this.width / 4 - 20, 50);

        // Instructions
        ctx.font = '12px monospace';
        ctx.fillText('W/S', 10, this.height - 30);
        ctx.fillText('↑/↓', this.width - 35, this.height - 30);

        // Game over
        if (this.paused && (this.leftScore >= 7 || this.rightScore >= 7)) {
            ctx.fillStyle = 'rgba(0,0,0,0.7)';
            ctx.fillRect(0, 0, this.width, this.height);
            ctx.fillStyle = '#fff';
            ctx.font = '30px monospace';
            const winner = this.leftScore >= 7 ? 'LEFT WINS!' : 'RIGHT WINS!';
            ctx.fillText(winner, 80, this.height / 2);
            ctx.font = '16px monospace';
            ctx.fillText('Press SPACE', 120, this.height / 2 + 40);
        }
    }
}

// Export for input routing checks
export function getActiveMinigame() {
    return activeMinigame;
}

// This should be called from gameUpdatePost to update active minigame even when paused
export function updateActiveMinigame() {
    if (!activeMinigame || !activePC) return;

    // Check for double-escape to exit
    if (LJS.keyWasPressed('Escape')) {
        const now = Date.now();
        if (now - escapeKeyPressTime < DOUBLE_ESCAPE_WINDOW_MS) {
            activePC.deactivateFullscreen();
            // IMPORTANT: Don't continue after deactivating - activeMinigame is now null
            return;
        }
        escapeKeyPressTime = now;
    }

    // Update the minigame (only if still active after escape check)
    if (activeMinigame) {
        activeMinigame.update();
    }
}
