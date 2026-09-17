// Smoke the live Place-scan deck. Skipped unless NAND_SCAN=1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { hideFpsWatermark } from './hideFpsWatermark.js';

test('live nand Place scan renders tracking clips with Place nav', async ({ page }) => {
    test.skip(!process.env.NAND_SCAN, 'set NAND_SCAN=1 to render the live scan deck');
    test.setTimeout(180_000);
    mkdirSync('test-results/nand-scan', { recursive: true });

    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);

    const meta = await page.evaluate(async () => {
        const { openNandPlaceScanSlideshow } = await import('/examples/game/nandPlaceScan.js');
        const viewer = await openNandPlaceScanSlideshow({ only: ['Nand', 'Not', 'DMux', 'DMux8Way'], preload: true });
        window.__scanViewer = viewer;
        const slides = viewer?.slideshow?.slides || [];
        const groups = viewer?.slideshow?.groups?.() || [];
        return {
            n: slides.length,
            titles: slides.map((s) => s.title),
            groups: groups.map((g) => ({ title: g.title, n: g.indices.length, key: g.key })),
            clips: slides.map((s) => s.clips?.[0]?.frames?.length || 0),
            floor: slides.map((s) => s.scanDiag?.floor?.length || 0),
            issues: slides.map((s) => s.scanDiag?.issues || []),
        };
    });
    console.log(JSON.stringify(meta, null, 2));
    expect(meta.n).toBeGreaterThan(2);
    expect(meta.groups.some((g) => g.key === 'Nand')).toBeTruthy();
    expect(meta.groups.some((g) => g.key === 'Not')).toBeTruthy();
    expect(meta.groups.some((g) => g.key === 'DMux')).toBeTruthy();
    expect(meta.groups.some((g) => g.key === 'DMux8Way')).toBeTruthy();
    expect(Math.max(...meta.clips)).toBeGreaterThan(5);

    const slideCanvas = page.locator('#slideshow-viewer > canvas').first();
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/cover.png' });

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/nand-live.png' });

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/not-live.png' });

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/dmux-live.png' });

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/dmux8way-live.png' });

    const notI = meta.titles.findIndex((t) => t.startsWith('Not'));
    expect(notI).toBeGreaterThan(0);
    expect(meta.floor[notI] || 0).toBe(0);
    expect((meta.issues[notI] || []).join(' ')).not.toMatch(/out .*empty/);

    const dmux8 = meta.titles.findIndex((t) => t.startsWith('DMux8Way'));
    expect(dmux8).toBeGreaterThan(0);
    expect(meta.floor[dmux8] || 0).toBe(0);

    await page.keyboard.press('g');
    await page.waitForTimeout(200);
    await page.locator('#slideshow-outline').screenshot({ path: 'test-results/nand-scan/outline.png' });
});

test('nand-slides puts a live Place clip under each chip (↓ from truth-table slide)', async ({ page }) => {
    test.skip(!process.env.NAND_SCAN, 'set NAND_SCAN=1 to render the live scan deck');
    test.setTimeout(180_000);
    mkdirSync('test-results/nand-scan', { recursive: true });

    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);

    const meta = await page.evaluate(async () => {
        const { openNand2TetrisSlideshow } = await import('/examples/game/presentationPC.js');
        const viewer = await openNand2TetrisSlideshow({ only: ['Nand', 'DMux'] });
        const slides = viewer?.slideshow?.slides || [];
        const groups = viewer?.slideshow?.groups?.() || [];
        const nand = groups.find((g) => g.key === 'Nand');
        if (nand?.indices?.length > 1) {
            viewer.slideshow.currentSlideIndex = nand.indices[1];
            await viewer._onCurrentSlideChanged();
        }
        return {
            titles: nand ? nand.indices.map((i) => slides[i].title) : [],
            nandN: nand?.indices?.length ?? 0,
            nandHasCover: nand ? slides[nand.indices[0]]?.title === 'Nand' : false,
            nandHasClip: nand ? nand.indices.some((i) => (slides[i].clips?.[0]?.frames?.length || 0) > 5) : false,
        };
    });
    console.log(JSON.stringify(meta, null, 2));
    expect(meta.nandHasCover).toBeTruthy();
    expect(meta.nandN).toBeGreaterThan(1);
    expect(meta.nandHasClip).toBeTruthy();

    const slideCanvas = page.locator('#slideshow-viewer > canvas').first();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/slides-nand-cover.png' });
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(400);
    await slideCanvas.screenshot({ path: 'test-results/nand-scan/slides-nand-live.png' });
});

test('Not place dump timed frames of the carry', async ({ page }) => {
    test.skip(!process.env.NAND_SCAN, 'set NAND_SCAN=1 to render the live scan deck');
    test.setTimeout(60_000);
    mkdirSync('test-results/nand-scan', { recursive: true });

    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);

    const { shots, dumps } = await page.evaluate(async () => {
        const EW = await import('/examples/game/evalWorld.js');
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');
        await EW.whenWorldReady();
        const id = EW.findPlaceIdByName('Not');
        if (!id || !EW.enterPlace(id)) return { shots: [], dumps: [{ error: 'no Not place' }] };
        const recs = mouseRecorderSystem.getState().allRecordings || [];
        for (const r of recs) { r.startTotalTime = 0; r.muted = false; }
        const loop = Math.max(4, ...recs.map((r) => r.loopDuration || 0));
        musicTiming.setBarDuration(loop);
        musicTiming.reset();
        EW.setReplayGrabNearby(false);
        EW.setArrangementPanelOpen(false);
        EW.setEvalWorldChromeHidden(true);
        EW.setPaused(true);
        EW.setEvalWorldCheckpoint();
        EW.instantReplay();

        const dump = () => {
            const objs = objectRegistry.getAllRenderableObjects(EW.getEvalWorldContext()?.gameWorld) || [];
            return {
                t: +musicTiming.getTotalTime().toFixed(2),
                recs: recs.length,
                loop,
                values: objs.filter((o) => o.type === 'value' && o.pos).map((o) => ({
                    v: o.value, x: +o.pos.x.toFixed(2), y: +o.pos.y.toFixed(2),
                })),
                outs: objs.filter((o) => o.type === 'out').map((o) => ({
                    n: o.paramName, last: o.lastOutValue,
                })),
                nand: objs.filter((o) => o.type === 'module' || o.type === 'function').map((o) => ({
                    type: o.type,
                    name: o.label || o.moduleDef?.name,
                    in: { ...(o.inQueues || {}) },
                })),
            };
        };
        const shots = [];
        const dumps = [];
        const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        for (let t = 0; t <= 8; t++) {
            EW.fastForwardEvalWorld(t);
            await wait();
            shots.push(EW.captureEvalWorldFrame({ width: 720, mime: 'image/jpeg', quality: 0.8 }));
            dumps.push(dump());
        }
        EW.setEvalWorldChromeHidden(false);
        return { shots, dumps };
    });

    writeFileSync('test-results/nand-scan/not-dump.json', JSON.stringify(dumps, null, 2));
    shots.forEach((src, i) => {
        if (!src) return;
        const b64 = src.replace(/^data:image\/\w+;base64,/, '');
        writeFileSync(`test-results/nand-scan/not-t${i}.jpg`, Buffer.from(b64, 'base64'));
    });
    console.log(JSON.stringify(dumps, null, 2));
    expect(dumps.length).toBeGreaterThan(5);
    expect(dumps.some((d) => d.nand?.[0]?.in?.a != null && d.nand?.[0]?.in?.b != null
        || (d.nand?.[0]?.out?.out?.length > 0)
        || d.outs?.[0]?.last != null)).toBeTruthy();
    expect(dumps.some((d) => d.outs?.[0]?.last === 1)).toBeTruthy();
});