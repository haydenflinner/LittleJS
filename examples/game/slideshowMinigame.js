/**
 * SlideshowMinigame - Wraps SlideshowViewer as a Minigame
 *
 * This allows slideshows to be hosted in PCs in the game world.
 * Double-click a PC → slideshow opens fullscreen
 */

import { Minigame } from './minigameSystem.js';
import { SlideshowViewer } from './slideshowSystem.js';

export class SlideshowMinigame extends Minigame {
    constructor(slideshow) {
        super(1920, 1080); // Standard presentation size

        this.slideshow = slideshow;
        this.viewer = null;
        this.viewerInitialized = false;
    }

    init() {
        if (this.viewerInitialized) return;

        // Create viewer (but don't open yet)
        this.viewer = new SlideshowViewer(this.slideshow);
        this.viewerInitialized = true;

        console.log('SlideshowMinigame initialized');
    }

    activate() {
        if (!this.viewerInitialized) {
            this.init();
        }

        this.active = true;

        // Open slideshow fullscreen
        if (this.viewer) {
            this.viewer.open();
            console.log('Slideshow opened');
        }
    }

    deactivate() {
        this.active = false;

        // Close slideshow
        if (this.viewer) {
            this.viewer.close();
            console.log('Slideshow closed');
        }
    }

    // SlideshowViewer handles its own rendering and input
    // We don't need to implement update() or render() for the canvas
    update() {
        // Slideshow manages itself
    }

    render(ctx) {
        // When in-world (thumbnail view), show preview
        if (!this.active && this.slideshow.getCurrentSlide()) {
            const slide = this.slideshow.getCurrentSlide();

            // Draw slide title
            ctx.fillStyle = '#1a1a2e';
            ctx.fillRect(0, 0, this.width, this.height);

            ctx.fillStyle = '#00ff88';
            ctx.font = 'bold 72px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('SLIDESHOW', this.width / 2, this.height / 2 - 100);

            ctx.fillStyle = '#fff';
            ctx.font = '48px monospace';
            ctx.fillText(this.slideshow.title, this.width / 2, this.height / 2);

            ctx.fillStyle = '#888';
            ctx.font = '32px monospace';
            ctx.fillText(`${this.slideshow.slides.length} slides`,
                this.width / 2, this.height / 2 + 80);

            ctx.fillText('Double-click to present',
                this.width / 2, this.height / 2 + 140);
        }
    }

    // Allow input to pass through to viewer when active
    handleInput(event) {
        // SlideshowViewer handles its own input via DOM events
    }
}
