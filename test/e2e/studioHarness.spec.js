// Headless (or headed) one-bar screenshot loop. Skipped unless STUDIO=1.
// See .cursor/skills/fast-feedback-loop/SKILL.md
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { hideFpsWatermark } from './hideFpsWatermark.js';

const OUT_DIR = 'test-results/studio';

test.beforeEach(async ({ page }) => {
    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
    await hideFpsWatermark(page);
});

test('studio shot', async ({ page }) => {
    test.skip(!process.env.STUDIO, 'set STUDIO=1 to author; this is not a proof test');
    test.setTimeout(process.env.WATCH ? 0 : 120_000);

    mkdirSync(OUT_DIR, { recursive: true });

    const meta = await page.evaluate(async (bust) => {
        const mod = await import(`/test/e2e/studio-setup.js?t=${bust}`);
        if (typeof mod.studioSetup !== 'function') {
            return { ok: false, error: 'studio-setup.js must export studioSetup()' };
        }
        return await mod.studioSetup();
    }, Date.now());

    writeFileSync(`${OUT_DIR}/setup.json`, JSON.stringify(meta, null, 2));
    if (!meta || meta.ok === false) {
        throw new Error(`studioSetup failed: ${JSON.stringify(meta)}`);
    }

    const lint = await page.evaluate(async () => {
        const { lintLiveWorld } = await import('/examples/game/placeLayoutLint.js');
        const EW = await import('/examples/game/evalWorld.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const gw = EW.getEvalWorldContext().gameWorld;
        const objs = objectRegistry.getAllRenderableObjects(gw) || [];
        const recs = mouseRecorderSystem.getState().allRecordings || [];
        return lintLiveWorld(objs, recs, { strokes: true });
    });
    writeFileSync(`${OUT_DIR}/lint.json`, JSON.stringify(lint, null, 2));

    await page.screenshot({ path: `${OUT_DIR}/layout.png` });

    if (!lint.ok && process.env.STUDIO_LINT !== '0') {
        throw new Error(
            `port clearance failed (layout.png + lint.json). Move pieces; do not pad in-faces.\n${JSON.stringify(lint.hits, null, 2)}`,
        );
    }

    const unmute = process.env.STUDIO_UNMUTE !== '0';
    await page.evaluate(async (shouldUnmute) => {
        const EW = await import('/examples/game/evalWorld.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        EW.setEvalWorldCheckpoint();
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        musicTiming.reset();
        for (const r of mouseRecorderSystem.getState().allRecordings) {
            r.startTotalTime = 0;
            if (shouldUnmute) r.muted = false;
        }
        EW.instantReplay();
    }, unmute);

    const seconds = process.env.STUDIO_SECONDS != null && process.env.STUDIO_SECONDS !== ''
        ? Number(process.env.STUDIO_SECONDS)
        : (Number(meta.barDuration) || 4);
    await page.waitForTimeout(Math.max(0, seconds) * 1000);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    await page.screenshot({ path: `${OUT_DIR}/shot.png` });
    writeFileSync(`${OUT_DIR}/dump.json`, JSON.stringify(await dumpWorld(page), null, 2));

    if (process.env.STUDIO_RESTORE) {
        await page.evaluate(async () => {
            const EW = await import('/examples/game/evalWorld.js');
            EW.restorePhysicsSnapshot();
            EW.instantReplay();
        });
        await page.waitForTimeout(Math.max(0, seconds) * 1000);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.screenshot({ path: `${OUT_DIR}/shot-restored.png` });
        writeFileSync(`${OUT_DIR}/dump-restored.json`, JSON.stringify(await dumpWorld(page), null, 2));
    }

    if (process.env.WATCH) await page.pause();
});

async function dumpWorld(page) {
    return page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        const gw = EW.getEvalWorldContext().gameWorld;
        const objs = (objectRegistry.getAllRenderableObjects(gw) || []).map((o) => {
            const item = {
                kind: o.constructor?.name,
                type: o.type,
                x: o.pos ? +o.pos.x.toFixed(2) : null,
                y: o.pos ? +o.pos.y.toFixed(2) : null,
            };
            if (o.label != null) item.label = o.label;
            if (o.paramName != null) item.paramName = o.paramName;
            if (o.value != null) item.value = o.value;
            if (o.lastOutValue !== undefined) item.lastOutValue = o.lastOutValue;
            if (o.inValue !== undefined) item.inValue = o.inValue;
            if (Array.isArray(o.items)) item.items = o.items.slice();
            if (o.inQueues) item.inQueues = o.inQueues;
            if (o.outQueues) item.outQueues = o.outQueues;
            if (o.type === 'gate') {
                item.modeSign = o.modeSign;
                if (o.modeValue !== undefined) item.modeValue = o.modeValue;
                if (typeof o.getFixtureList === 'function') {
                    item.sensors = o.getFixtureList().map((f) => (typeof f.IsSensor === 'function' ? !!f.IsSensor() : null));
                }
            }
            if (typeof o.getLinearVelocity === 'function') {
                const vel = o.getLinearVelocity();
                if (vel) item.vel = { x: +vel.x.toFixed(2), y: +vel.y.toFixed(2) };
            }
            return item;
        });
        const recs = mouseRecorderSystem.getState().allRecordings.map((r, i) => ({
            i,
            muted: !!r.muted,
            loop: r.loopDuration,
            events: r.mouseEvents?.length ?? 0,
            spawns: r.spawnEvents?.length ?? 0,
            schedule: r.schedule ?? null,
        }));
        const ctx = EW.getEvalWorldContext();
        const box2dCount = LJS.box2d?.objects?.length ?? null;
        const box2dTypes = (LJS.box2d?.objects || []).map((o) => ({
            type: o.type || o.constructor?.name,
            x: o.pos ? +o.pos.x.toFixed(2) : null,
            y: o.pos ? +o.pos.y.toFixed(2) : null,
            w: o.size ? +o.size.x.toFixed(2) : null,
            h: o.size ? +o.size.y.toFixed(2) : null,
        }));
        const arrows = (ctx?.prismImpulseArrows || []).map((a) => ({
            x: a.pos ? +a.pos.x.toFixed(2) : null,
            y: a.pos ? +a.pos.y.toFixed(2) : null,
            dx: a.dir ? +a.dir.x.toFixed(2) : null,
            dy: a.dir ? +a.dir.y.toFixed(2) : null,
            src: a.src,
            modeSign: a.modeSign,
            s: a.s,
            vxSet: a.vxSet,
        }));
        return {
            camera: LJS.cameraPos ? { x: +LJS.cameraPos.x.toFixed(2), y: +LJS.cameraPos.y.toFixed(2) } : null,
            time: {
                total: +musicTiming.getTotalTime().toFixed(2),
                bar: musicTiming.getBarNumber(),
                barTime: +musicTiming.getCurrentBarTime().toFixed(2),
            },
            recs,
            objs,
            arrows,
            box2dCount,
            box2dTypes,
        };
    });
}
