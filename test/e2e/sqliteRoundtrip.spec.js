// Prove the live Place round-trips through local SQLite (not IndexedDB):
// build a distinctive scene, screenshot, push sqlite, restore in a *new*
// browser context with empty IDB, screenshot, pixel-compare.
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { hideFpsWatermark } from './hideFpsWatermark.js';

const OUT_DIR = 'test-results/sqlite-roundtrip';
const PLACE_NAME = 'sqlite-roundtrip';

async function bootGame(page) {
    await page.goto('/examples/game/index.html?noSqliteAutosync=1');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);
    await page.addStyleTag({ content: '.tp-dfwv { display: none !important; }' });
}

async function sceneDump(page) {
    return page.evaluate(async () => {
        const EW = await import('/examples/game/evalWorld.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');
        const gw = EW.getEvalWorldContext().gameWorld;
        const objs = (objectRegistry.getAllRenderableObjects(gw) || [])
            .filter((o) => o && !o.destroyed)
            .map((o) => ({
                type: o.type,
                x: o.pos ? +o.pos.x.toFixed(2) : null,
                y: o.pos ? +o.pos.y.toFixed(2) : null,
                value: o.value ?? null,
                label: o.label ?? null,
            }))
            .sort((a, b) => (a.type || '').localeCompare(b.type || '') || a.x - b.x || a.y - b.y);
        return { place: EW.findPlaceIdByName('sqlite-roundtrip'), objects: objs };
    });
}

async function screenshotCanvas(page, path) {
    const loc = page.locator('canvas').first();
    await loc.screenshot({ path });
    return loc.screenshot();
}

async function pngDiffRatio(page, pngA, pngB) {
    return page.evaluate(async ({ a64, b64 }) => {
        function load(src) {
            return new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error('png load failed'));
                img.src = src;
            });
        }
        const imgA = await load(`data:image/png;base64,${a64}`);
        const imgB = await load(`data:image/png;base64,${b64}`);
        if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
            return { error: 'size', wA: imgA.width, hA: imgA.height, wB: imgB.width, hB: imgB.height };
        }
        const c = document.createElement('canvas');
        c.width = imgA.width;
        c.height = imgA.height;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(imgA, 0, 0);
        const da = ctx.getImageData(0, 0, c.width, c.height).data;
        ctx.drawImage(imgB, 0, 0);
        const db = ctx.getImageData(0, 0, c.width, c.height).data;
        let diff = 0;
        for (let i = 0; i < da.length; i += 4) {
            const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
            if (d > 30) diff++;
        }
        const pixels = da.length / 4;
        return { diff, pixels, ratio: diff / pixels };
    }, { a64: pngA.toString('base64'), b64: pngB.toString('base64') });
}

test('sqlite world round-trip matches the live canvas', async ({ page, browser }) => {
    test.setTimeout(process.env.WATCH ? 0 : 60_000);
    mkdirSync(OUT_DIR, { recursive: true });

    const statusRes = await page.request.get('/api/world/sqlite/status');
    expect(statusRes.ok(), await statusRes.text()).toBeTruthy();
    const status = await statusRes.json();
    expect(status.backend, JSON.stringify(status)).toBe('sqlite');
    expect(status.configured).toBe(true);

    const kind = `e2e-${Date.now()}`;
    await page.request.delete(`/api/world/sqlite?kind=${kind}`);

    await bootGame(page);

    const built = await page.evaluate(async (placeName) => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        await EW.whenWorldReady();
        EW.setBackupAutosync(false);
        EW.setEvalWorldChromeHidden(true);
        EW.setArrangementPanelOpen(false);
        EW.setPaused(true);
        EW.clearAllEvalWorldObjects();
        const place = EW.createPlace(placeName);
        if (!EW.enterPlace(place.id)) return { ok: false, error: 'enterPlace failed' };
        const gw = EW.getEvalWorldContext().gameWorld;
        const pin = (o) => {
            if (o && typeof o.setPinned === 'function') o.setPinned(true);
            if (o && typeof o.setGravityScale === 'function') o.setGravityScale(0);
            return o;
        };
        pin(EW.spawnFromPaletteArgAt(LJS.vec2(18, 12), 'prism', gw));
        pin(EW.spawnFromPaletteArgAt(LJS.vec2(24, 10), 'gate', gw));
        pin(EW.spawnFromPaletteArgAt(LJS.vec2(16, 16), '42', gw));
        EW.createWallSegment(LJS.vec2(14, 8), LJS.vec2(22, 14), gw, true);
        LJS.setCameraPos(LJS.vec2(19, 12));
        EW.saveActivePlaceNow();
        return { ok: true, id: place.id };
    }, PLACE_NAME);

    // Push with the unique kind (not 'auto') so this test never touches the user's log.
    const pushed = await page.evaluate(async (kind) => {
        const EW = await import('/examples/game/evalWorld.js');
        EW.saveActivePlaceNow();
        return EW.syncWorldToBackup({ kind });
    }, kind);

    expect(built.ok, JSON.stringify(built)).toBe(true);
    expect(pushed.backend, JSON.stringify(pushed)).toBe('sqlite');
    expect(pushed.skipped).toBe(false);

    const head = await page.request.get(`/api/world/sqlite?kind=${kind}`);
    expect(head.ok(), await head.text()).toBeTruthy();
    expect(head.headers()['x-eval-world-backend']).toBe('sqlite');
    const blob = Buffer.from(await head.body());
    expect(blob.byteLength).toBeGreaterThan(20);

    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const beforeDump = await sceneDump(page);
    const beforePng = await screenshotCanvas(page, `${OUT_DIR}/before.png`);
    writeFileSync(`${OUT_DIR}/before.json`, JSON.stringify(beforeDump, null, 2));

    expect(beforeDump.objects.some((o) => o.type === 'prism')).toBe(true);
    expect(beforeDump.objects.some((o) => o.type === 'gate')).toBe(true);
    expect(beforeDump.objects.some((o) => o.type === 'value' && o.value === 42)).toBe(true);
    expect(beforeDump.objects.some((o) => o.type === 'drawn-wall')).toBe(true);

    const context2 = await browser.newContext();
    const page2 = await context2.newPage();
    await bootGame(page2);

    const restored = await page2.evaluate(async ({ kind, placeName }) => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        await EW.whenWorldReady();
        EW.setBackupAutosync(false);
        EW.setEvalWorldChromeHidden(true);
        EW.setArrangementPanelOpen(false);
        const info = await EW.restoreWorldFromBackup({ kind });
        const id = EW.findPlaceIdByName(placeName);
        if (!id || !EW.enterPlace(id)) return { ok: false, error: 'enter restored place failed', info, id };
        EW.setPaused(true);
        LJS.setCameraPos(LJS.vec2(19, 12));
        return { ok: true, info, id };
    }, { kind, placeName: PLACE_NAME });

    expect(restored.ok, JSON.stringify(restored)).toBe(true);

    await page2.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const afterDump = await sceneDump(page2);
    const afterPng = await screenshotCanvas(page2, `${OUT_DIR}/after.png`);
    writeFileSync(`${OUT_DIR}/after.json`, JSON.stringify({ restored, afterDump }, null, 2));

    expect(afterDump.objects).toEqual(beforeDump.objects);

    const diff = await pngDiffRatio(page2, beforePng, afterPng);
    writeFileSync(`${OUT_DIR}/diff.json`, JSON.stringify(diff, null, 2));
    expect(diff.error, JSON.stringify(diff)).toBeUndefined();
    expect(diff.ratio, JSON.stringify(diff)).toBeLessThan(0.02);

    await page.request.delete(`/api/world/sqlite?kind=${kind}`);
    await context2.close();

    if (process.env.WATCH) await page.pause();
});
