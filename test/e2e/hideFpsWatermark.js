/** Hide LittleJS's "Game v… / FPS GL" watermark before any screenshot-based assertion. */

export async function hideFpsWatermark(page) {
    await page.evaluate(() => {
        const LJS = window.__LJS;
        if (typeof LJS?.setDebugWatermark === 'function') LJS.setDebugWatermark(false);
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
