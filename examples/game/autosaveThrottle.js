/**
 * Leading-edge throttle with trailing coalesce, for autosave-on-edit.
 *
 * The first edit after being idle for `throttleMs` saves immediately (leading edge); further
 * edits within that window don't each trigger a save, but schedule exactly one trailing save for
 * when the window ends — so a burst of rapid edits still lands, at most once per throttle
 * window, rather than either saving on every single edit or always waiting a fixed delay after
 * every edit before the first save even starts.
 *
 * Shared by every autosave-on-edit concern (World Places, slideshow decks, ...) so the throttle
 * bookkeeping exists in exactly one place — each caller supplies only what "save" means for it.
 */
export class AutosaveThrottle {
    /**
     * @param {() => void|Promise<void>} performSave - does the actual save.
     * @param {number} [throttleMs]
     * @param {(error: any) => void} [onError] - defaults to console.warn.
     */
    constructor(performSave, throttleMs = 1000, onError = null) {
        this.performSave = performSave;
        this.throttleMs = throttleMs;
        this.onError = onError;
        this._trailingTimer = null;
        this._lastSaveAt = -Infinity;
    }

    /** Call on every edit. */
    schedule() {
        const now = Date.now();
        const elapsed = now - this._lastSaveAt;
        if (elapsed >= this.throttleMs) {
            // Idle long enough since the last save — save right away.
            if (this._trailingTimer) { clearTimeout(this._trailingTimer); this._trailingTimer = null; }
            this._lastSaveAt = now;
            this._run();
        } else if (!this._trailingTimer) {
            // Still within the throttle window of the last save — one trailing save is
            // scheduled for when it ends, capturing everything from this burst; further edits
            // before then just fall into this same branch (timer already pending) and need
            // nothing more.
            this._trailingTimer = setTimeout(() => {
                this._trailingTimer = null;
                this._lastSaveAt = Date.now();
                this._run();
            }, this.throttleMs - elapsed);
        }
    }

    /**
     * If a trailing save is pending, run it right now instead of waiting out the rest of the
     * window — e.g. on visibilitychange/beforeunload, so backgrounding or closing the tab
     * mid-window doesn't lose edits. A no-op when nothing is pending (already fully saved), so
     * frequent callers like visibilitychange don't force a redundant save every time.
     */
    flush() {
        if (!this._trailingTimer) return;
        clearTimeout(this._trailingTimer);
        this._trailingTimer = null;
        this._lastSaveAt = Date.now();
        this._run();
    }

    /** Cancel any pending trailing save without performing one — e.g. right after an explicit save already happened, so a stale duplicate doesn't fire later. */
    cancelPending() {
        if (this._trailingTimer) { clearTimeout(this._trailingTimer); this._trailingTimer = null; }
    }

    async _run() {
        try {
            await this.performSave();
        } catch (e) {
            if (this.onError) this.onError(e);
            else console.warn('[AutosaveThrottle] save failed:', e?.message ?? e);
        }
    }
}
