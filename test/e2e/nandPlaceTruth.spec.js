// Live Place recordings vs evalChip. Always on — this is the proof that
// animated loopers match the code chips for the whole truth table (1-bit)
// and demo / a few rows (wide chips).
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
});

test('1-bit chip Places match evalChip over the full truth table', async ({ page }) => {
    test.setTimeout(120_000);

    const result = await page.evaluate(async () => {
        const EW = await import('/examples/game/evalWorld.js');
        const { simulateAllChipPlaces } = await import('/examples/game/nandPlaceScan.js');
        const { CHIP_TRUTH } = await import('/examples/game/nand2tetris.js');
        await EW.whenWorldReady();
        const rows = simulateAllChipPlaces(EW, Object.keys(CHIP_TRUTH));
        return {
            n: rows.length,
            fails: rows.filter((r) => !r.ok).map((r) => ({
                name: r.name, inputs: r.inputs, got: r.got, expected: r.expected,
                mismatches: r.mismatches, seating: r.seating, floor: r.floor,
            })),
            names: [...new Set(rows.map((r) => r.name))],
        };
    });

    expect(result.n).toBeGreaterThan(20);
    expect(result.names).toEqual(expect.arrayContaining(['Nand', 'Not', 'And', 'Or', 'Xor', 'Mux', 'DMux']));
    expect(result.fails, JSON.stringify(result.fails, null, 2)).toEqual([]);
});

test('wide chip Places match evalChip on demo / contrast rows', async ({ page }) => {
    test.setTimeout(180_000);

    const result = await page.evaluate(async () => {
        const EW = await import('/examples/game/evalWorld.js');
        const { simulateChipPlace } = await import('/examples/game/nandPlaceScan.js');
        const { chipPlaceInputRows } = await import('/examples/game/nand2tetris.js');
        await EW.whenWorldReady();
        EW.setReplayGrabNearby(false);
        EW.setArrangementPanelOpen(false);
        EW.setEvalWorldChromeHidden(true);
        EW.setPaused(true);
        const names = ['Not16', 'And16', 'Or16', 'Mux16'];
        const rows = [];
        const times = [];
        for (const name of names) {
            const t0 = performance.now();
            for (const inputs of chipPlaceInputRows(name)) {
                const r = simulateChipPlace(EW, name, inputs);
                rows.push({ name, inputs, ...r });
            }
            times.push({ name, ms: Math.round(performance.now() - t0), n: chipPlaceInputRows(name).length });
        }
        return {
            n: rows.length,
            times,
            fails: rows.filter((r) => !r.ok).map((r) => ({
                name: r.name,
                inputs: r.inputs,
                got: r.got,
                expected: r.expected,
                mismatches: r.mismatches,
                error: r.error,
                seating: r.seating,
                floor: r.floor,
                air: r.air,
                loop: r.loop,
            })),
            names: [...new Set(rows.map((r) => r.name))],
        };
    });

    expect(result.n, JSON.stringify({ times: result.times, n: result.n, fails: result.fails })).toBeGreaterThan(4);
    expect(result.names).toEqual(expect.arrayContaining(['Not16', 'Mux16']));
    expect(result.fails, JSON.stringify({ times: result.times, fails: result.fails }, null, 2)).toEqual([]);
});

test('entering a Place mid-scan does not hijack the camera onto later clips', async ({ page }) => {
    test.setTimeout(60_000);

    const result = await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { Slideshow, Slide, openSlideshow } = await import('/examples/game/slideshowSystem.js');
        const { appendPlaceScanSlides } = await import('/examples/game/nandPlaceScan.js');
        const { CHIP_SPECS } = await import('/examples/game/nand2tetris.js');
        await EW.whenWorldReady();

        const slideshow = new Slideshow('hijack-scan');
        slideshow.ephemeral = true;
        slideshow.editMode = false;
        const cover = new Slide('cover');
        cover.group = 'cover';
        slideshow.addSlide(cover);
        const viewer = await openSlideshow(slideshow);
        const specs = CHIP_SPECS.filter((s) => ['Nand', 'Not', 'And', 'Or'].includes(s.name));
        const scanP = appendPlaceScanSlides(slideshow, viewer, specs);
        await new Promise((r) => setTimeout(r, 350));
        const nandId = EW.findPlaceIdByName('Nand');
        await viewer.actionExecutor.gotoPlace(nandId);
        await scanP;
        const here = EW.saveActivePlaceNow();
        return {
            leftForPlace: !!viewer.leftForPlace,
            hidden: viewer.container.style.display === 'none',
            place: here?.name,
            cam: { x: LJS.cameraPos?.x, y: LJS.cameraPos?.y },
            liveSlides: (viewer.slideshow.slides || []).filter((s) => String(s.title).includes('live')).map((s) => s.title),
        };
    });

    expect(result.leftForPlace, JSON.stringify(result)).toBe(true);
    expect(result.hidden).toBe(true);
    expect(result.place).toBe('Nand');
    expect(result.liveSlides.length).toBeLessThan(4);
});
