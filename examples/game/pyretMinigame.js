import { Minigame } from './minigameSystem.js';

/**
 * PyretMinigame - Runs Pyret programs in a minigame
 *
 * Uses the pyret-embed package to compile and execute Pyret code.
 * Programs can be reactors (game loops) or simple expressions.
 */
export class PyretMinigame extends Minigame {
    /**
     * @param {string} pyretCode - Pyret source code to run
     * @param {number} width - Canvas width (default 640)
     * @param {number} height - Canvas height (default 480)
     */
    constructor(pyretCode, width = 640, height = 480) {
        super(width, height);

        this.pyretCode = pyretCode;
        this.embedReady = false;
        this.embed = null;

        // Create iframe container for Pyret
        this.createPyretEmbed();
    }

    async createPyretEmbed() {
        // Import pyret-embed dynamically
        const { makeEmbed } = await import('../../node_modules/pyret-embed/dist/pyret.js');

        // Create a container div for the Pyret iframe
        this.pyretContainer = document.createElement('div');
        this.pyretContainer.style.width = this.width + 'px';
        this.pyretContainer.style.height = this.height + 'px';
        this.pyretContainer.style.position = 'absolute';
        this.pyretContainer.style.top = '0';
        this.pyretContainer.style.left = '0';
        this.pyretContainer.style.display = 'none'; // Hidden until activated

        document.body.appendChild(this.pyretContainer);

        // Create EXIT button (since iframe eats ESC keys)
        this.exitButton = document.createElement('button');
        this.exitButton.textContent = '✕ EXIT (ESC)';
        this.exitButton.style.position = 'fixed';
        this.exitButton.style.top = '10px';
        this.exitButton.style.right = '10px';
        this.exitButton.style.zIndex = '10000';
        this.exitButton.style.padding = '10px 20px';
        this.exitButton.style.background = 'rgba(255, 0, 0, 0.8)';
        this.exitButton.style.color = 'white';
        this.exitButton.style.border = 'none';
        this.exitButton.style.borderRadius = '5px';
        this.exitButton.style.cursor = 'pointer';
        this.exitButton.style.fontFamily = 'monospace';
        this.exitButton.style.fontSize = '16px';
        this.exitButton.style.display = 'none';

        this.exitButton.onclick = () => {
            console.log('EXIT button clicked');
            // Try different exit methods in order
            if (window.activePC) {
                console.log('Using activePC.deactivateFullscreen()');
                window.activePC.deactivateFullscreen();
            } else if (this.onExit) {
                console.log('Using custom onExit handler');
                this.onExit();
            } else {
                console.log('Using direct deactivate()');
                this.deactivate();
            }
        };

        document.body.appendChild(this.exitButton);

        // Listen for ESC key at window level (catches it before iframe)
        this.escapeHandler = (e) => {
            if (e.key === 'Escape' && this.active) {
                console.log('ESC key pressed in PyretMinigame');
                e.preventDefault();
                e.stopPropagation();
                // Try different exit methods in order
                if (window.activePC) {
                    console.log('Using activePC.deactivateFullscreen()');
                    window.activePC.deactivateFullscreen();
                } else if (this.onExit) {
                    console.log('Using custom onExit handler');
                    this.onExit();
                } else {
                    console.log('Using direct deactivate()');
                    this.deactivate();
                }
            }
        };

        // Capture ESC in capture phase (before iframe gets it)
        window.addEventListener('keydown', this.escapeHandler, true);

        // Create the Pyret embed
        this.embed = await makeEmbed(
            'pyret-minigame-' + Math.random().toString(36).substr(2, 9),
            this.pyretContainer,
            '../../node_modules/pyret-embed/dist/build/web/editor.embed.html#footerStyle=hide&warnOnExit=false'
        );

        this.embedReady = true;
        console.log('PyretMinigame embed ready!');

        // Load the program
        this.loadProgram();
    }

    loadProgram() {
        if (!this.embedReady || !this.embed) {
            console.warn('Pyret embed not ready yet');
            return;
        }

        // Send the Pyret code to the embed
        this.embed.sendReset({
            definitionsAtLastRun: this.pyretCode,
            interactionsSinceLastRun: [],
            editorContents: this.pyretCode,
            replContents: ''
        });

        console.log('Loaded Pyret program');
    }

    activate() {
        this.active = true;

        if (this.pyretContainer) {
            // Position iframe to cover entire screen
            this.pyretContainer.style.display = 'block';
            this.pyretContainer.style.position = 'fixed';
            this.pyretContainer.style.top = '0';
            this.pyretContainer.style.left = '0';
            this.pyretContainer.style.width = '100%';
            this.pyretContainer.style.height = '100%';
            this.pyretContainer.style.zIndex = '1000';

            // Focus the iframe so it receives keyboard events
            setTimeout(() => {
                const iframe = this.pyretContainer.querySelector('iframe');
                if (iframe) {
                    iframe.focus();
                    console.log('Focused Pyret iframe for keyboard input');
                }
            }, 500);
        }

        if (this.exitButton) {
            this.exitButton.style.display = 'block';
        }

        // Reload program when activated
        this.loadProgram();
    }

    deactivate() {
        this.active = false;

        if (this.pyretContainer) {
            this.pyretContainer.style.display = 'none';
        }

        if (this.exitButton) {
            this.exitButton.style.display = 'none';
        }

        // Reload program to reset state
        // This ensures clean state next time it's activated
        setTimeout(() => {
            if (this.embedReady) {
                this.loadProgram();
            }
        }, 100);
    }

    // For in-world rendering, draw a preview/placeholder
    render(ctx) {
        // Draw a dark background
        ctx.fillStyle = '#1a1a2e';
        ctx.fillRect(0, 0, this.width, this.height);

        // Draw "PYRET" text
        ctx.fillStyle = '#00ff88';
        ctx.font = 'bold 48px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('PYRET', this.width / 2, this.height / 2 - 20);

        // Draw instruction
        ctx.fillStyle = '#888';
        ctx.font = '20px monospace';
        ctx.fillText('Double-click to run', this.width / 2, this.height / 2 + 30);
    }

    update() {
        // Pyret's reactor handles updates via on-tick
        // We just need to keep the minigame active
    }

    handleInput(event) {
        // Pyret's iframe will receive keyboard/mouse events directly
        // when it has focus
    }

    cleanup() {
        // Remove event listener
        if (this.escapeHandler) {
            window.removeEventListener('keydown', this.escapeHandler, true);
        }

        // Remove the Pyret container when minigame is destroyed
        if (this.pyretContainer && this.pyretContainer.parentNode) {
            this.pyretContainer.parentNode.removeChild(this.pyretContainer);
        }

        // Remove exit button
        if (this.exitButton && this.exitButton.parentNode) {
            this.exitButton.parentNode.removeChild(this.exitButton);
        }
    }
}

/**
 * Helper: Create common Pyret programs
 */
export const PyretPrograms = {
    counter: `
use context starter2024

fun draw-counter(n):
  overlay(
    text(tostring(n), 72, "blue"),
    rectangle(300, 200, "solid", "lightyellow")
  )
end

fun update-counter(n, key):
  if key == "up":
    n + 1
  else if key == "down":
    n - 1
  else:
    n
  end
end

reactor:
  init: 0,
  to-draw: draw-counter,
  on-key: update-counter,
  on-mouse: {(n, x, y, event):
    if event == "button-down":
      n + 1
    else:
      n
    end
  }
end.interact()
`,

    spinner: `
use context starter2024

fun draw-spinner(angle):
  overlay(
    rotate(angle, circle(50, "solid", "red")),
    rectangle(300, 200, "solid", "lightblue")
  )
end

reactor:
  init: 0,
  on-tick: {(angle): angle + 5},
  to-draw: draw-spinner
end.interact()
`,

    clicker: `
use context starter2024

fun draw-clicker(n):
  overlay(
    text("Clicks: " + tostring(n), 48, "green"),
    rectangle(300, 200, "solid", "white")
  )
end

reactor:
  init: 0,
  to-draw: draw-clicker,
  on-mouse: {(n, x, y, event):
    if event == "button-down":
      n + 1
    else:
      n
    end
  }
end.interact()
`,

    pong: `
use context starter2024

data World:
  | world(ball-x, ball-y, ball-dx, ball-dy, paddle-y)
end

WIDTH = 400
HEIGHT = 300
BALL-RADIUS = 10
PADDLE-WIDTH = 10
PADDLE-HEIGHT = 60

fun draw-world(w):
  overlay-xy(
    circle(BALL-RADIUS, "solid", "white"),
    w.ball-x - (WIDTH / 2),
    w.ball-y - (HEIGHT / 2),
    overlay-xy(
      rectangle(PADDLE-WIDTH, PADDLE-HEIGHT, "solid", "white"),
      (WIDTH / 2) - PADDLE-WIDTH - 5 - (WIDTH / 2),
      w.paddle-y - (HEIGHT / 2),
      rectangle(WIDTH, HEIGHT, "solid", "black")
    )
  )
end

fun update-world(w):
  new-ball-x = w.ball-x + w.ball-dx
  new-ball-y = w.ball-y + w.ball-dy

  # Bounce off top/bottom
  new-dy = if (new-ball-y < BALL-RADIUS) or (new-ball-y > (HEIGHT - BALL-RADIUS)):
    w.ball-dy * -1
  else:
    w.ball-dy
  end

  # Bounce off paddle
  new-dx = if (new-ball-x < (PADDLE-WIDTH + BALL-RADIUS)) and
              (new-ball-y > (w.paddle-y - (PADDLE-HEIGHT / 2))) and
              (new-ball-y < (w.paddle-y + (PADDLE-HEIGHT / 2))):
    num-abs(w.ball-dx)
  else if new-ball-x < 0:
    # Reset if ball goes off left edge
    world(WIDTH / 2, HEIGHT / 2, 3, 2, HEIGHT / 2).ball-dx
  else if new-ball-x > WIDTH:
    w.ball-dx * -1
  else:
    w.ball-dx
  end

  world(new-ball-x, new-ball-y, new-dx, new-dy, w.paddle-y)
end

fun on-key(w, key):
  if key == "up":
    world(w.ball-x, w.ball-y, w.ball-dx, w.ball-dy, num-max(PADDLE-HEIGHT / 2, w.paddle-y - 10))
  else if key == "down":
    world(w.ball-x, w.ball-y, w.ball-dx, w.ball-dy, num-min(HEIGHT - (PADDLE-HEIGHT / 2), w.paddle-y + 10))
  else:
    w
  end
end

reactor:
  init: world(WIDTH / 2, HEIGHT / 2, 3, 2, HEIGHT / 2),
  on-tick: update-world,
  to-draw: draw-world,
  on-key: on-key
end.interact()
`
};
