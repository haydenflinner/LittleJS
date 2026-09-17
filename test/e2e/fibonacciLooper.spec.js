// Fibonacci machine: a cascade of Pyret-code objects (each appends last+prev to a
// table) clocked by looper pedals. Pedal 0 pokes the seed stage's out-port; gravity
// carries the live table into the next stage. Pedal 1 does the same one stage down.
// State lives in the shared Pyret program; the pedals are the clock.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
});

const FIB_STEP = `block:
  len = my-table.length()
  last = my-table.row-n(len - 1).get-value("n")
  prev = my-table.row-n(len - 2).get-value("n")
  my-table.add-row(my-table.row(last + prev))
end`;

test('looper pedals clock a Pyret-table Fibonacci cascade', async ({ page }) => {
    test.setTimeout(process.env.WATCH ? 0 : 90_000);

    const result = await page.evaluate(async (fibStep) => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const { looperSystem, LOOPER_HUES } = await import('/examples/game/looperSystem.js');
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        const { PyretValueObject } = await import('/examples/game/logicalObjects.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');
        const { definePyretVariable, freshVarName } = await import('/examples/game/pyretEnv.js');

        const gw = EW.getEvalWorldContext().gameWorld;

        function makeStage(pos) {
            const code = EW.spawnPyretCodeAtCursor(pos, gw);
            code.paramName = 'my-table';
            code.codeSource = fibStep;
            code.inQueues = { 'my-table': null };
            code.setBodyType(LJS.box2d.bodyTypeStatic);
            return code;
        }

        // Place `below` so its in-port sits directly under `above`'s out-port.
        // Pyret-code ports are on the left/right edges; gravity (0, -20) carries a
        // poked table straight down into the next machine.
        function makeStageBelow(above, y) {
            const layout = above._portLayout();
            const inRelX = layout.inSlots[0].pos.x - above.pos.x;
            return makeStage(LJS.vec2(layout.outSlots[0].pos.x - inRelX, y));
        }

        async function waitForOut(code, ms = 25000) {
            const start = Date.now();
            while ((code.outQueues.out || []).length === 0) {
                if (Date.now() - start > ms) return null;
                await new Promise(r => requestAnimationFrame(r));
            }
            return code.outQueues.out[0];
        }

        function installPedal({ spawnEvents, hue, loop, t0 }) {
            const idx = mouseRecorderSystem.getState().allRecordings.length;
            mouseRecorderSystem.insertRecordingAtIndex(idx, { mouseEvents: [], spawnEvents });
            const rec = mouseRecorderSystem.getState().allRecordings[idx];
            rec.loopDuration = loop;
            rec.sourceDuration = loop;
            rec.startTotalTime = t0;
            rec.trailHue = hue;
            rec.muted = false;
            return looperSystem.addPlayingPedal(hue, idx);
        }

        const stage0 = makeStage(LJS.vec2(-30, 24));
        const stage1 = makeStageBelow(stage0, 16);
        const stage2 = makeStageBelow(stage1, 8);
        const s0 = stage0._portLayout();
        const s1 = stage1._portLayout();
        LJS.setCameraPos(LJS.vec2(
            (stage0.pos.x + stage2.pos.x) / 2,
            (stage0.pos.y + stage2.pos.y) / 2,
        ));

        // Seed the first stage with table [0, 1]. Evaluation appends 0+1 → [0, 1, 1].
        const tableVar = freshVarName('fib');
        const tableResult = await definePyretVariable(tableVar, `table: n
  row: 0
  row: 1
end`);
        if (!tableResult.ok) return { stage: 'seed-table', ...tableResult };

        const dropPos = LJS.vec2(s0.inSlots[0].pos.x, s0.inSlots[0].pos.y + 1.2);
        const seedVal = new PyretValueObject(dropPos, null, tableVar, tableResult.display);
        objectRegistry.addObjectToAppropriateCollection(seedVal, gw);

        const seedOut = await waitForOut(stage0);
        if (!seedOut) return { stage: 'seed-eval', ok: false, error: 'stage0 never produced an output' };

        // Pedal 0 clocks stage0 → stage1. Pedal 1 is armed after stage1 finishes so
        // its module-out poke finds a live table instead of an empty port.
        const LOOP = 20;
        const t0 = musicTiming.getTotalTime();
        musicTiming.setBarDuration(LOOP);
        musicTiming.setBarOrigin(t0);
        installPedal({
            hue: LOOPER_HUES[0],
            loop: LOOP,
            t0,
            spawnEvents: [
                { x: s0.outSlots[0].pos.x, y: s0.outSlots[0].pos.y, kind: 'module-out', payload: 'out', timestamp: 0.3 },
            ],
        });

        const stage1Out = await waitForOut(stage1);
        if (!stage1Out) {
            return {
                stage: 'stage1',
                ok: false,
                error: 'stage1 never produced an output',
                seedDisplay: seedOut.displayText ?? seedOut.display,
                stage0OutLen: (stage0.outQueues.out || []).length,
                stage1In: { ...stage1.inQueues },
            };
        }

        const t1 = musicTiming.getTotalTime();
        installPedal({
            hue: LOOPER_HUES[1],
            loop: LOOP,
            t0: t1,
            spawnEvents: [
                { x: s1.outSlots[0].pos.x, y: s1.outSlots[0].pos.y, kind: 'module-out', payload: 'out', timestamp: 0.3 },
            ],
        });

        const stage2Out = await waitForOut(stage2);
        if (!stage2Out) {
            return {
                stage: 'stage2',
                ok: false,
                error: 'stage2 never produced an output',
                stage1Display: stage1Out.displayText ?? stage1Out.display,
                stage1OutLen: (stage1.outQueues.out || []).length,
                stage2In: { ...stage2.inQueues },
            };
        }

        return {
            stage: 'done',
            ok: true,
            seedDisplay: seedOut.displayText ?? seedOut.display ?? '',
            stage1Display: stage1Out.displayText ?? stage1Out.display ?? '',
            stage2Display: stage2Out.displayText ?? stage2Out.display ?? '',
        };
    }, FIB_STEP);

    expect(result, JSON.stringify(result)).toMatchObject({ stage: 'done', ok: true });
    // Seed eval: [0, 1] → [0, 1, 1]
    expect(result.seedDisplay).toContain('0');
    expect(result.seedDisplay).toContain('1');
    // Stage 1: → [0, 1, 1, 2]
    expect(result.stage1Display).toContain('2');
    // Stage 2: → [0, 1, 1, 2, 3]
    expect(result.stage2Display).toContain('3');
    expect(result.stage2Display).not.toContain('5');

    // Headed watch: leave the browser open so you can pan, poke, and take over.
    if (process.env.WATCH) await page.pause();
});

// Fibonacci as a Pez dispenser: a list traps the last two numbers, looper pedals
// ditto-copy both ends onto `+`, gravity drops the sum back into the list, then a
// poke discards the oldest so the window slides forward. [0,1] → [1,1] → [1,2] → [2,3]
test('looper pedals ditto a list through plus to grow Fibonacci', async ({ page }) => {
    test.setTimeout(process.env.WATCH ? 0 : 60_000);

    const result = await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const { looperSystem, LOOPER_HUES } = await import('/examples/game/looperSystem.js');
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        const { LogicalListObject } = await import('/examples/game/logicalObjects.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');

        const gw = EW.getEvalWorldContext().gameWorld;
        EW.setReplayGrabNearby(true);

        const plus = EW.spawnOperatorAt(LJS.vec2(8, 24), '+', gw);
        plus.setBodyType(LJS.box2d.bodyTypeStatic);

        // Bigger list so the Pez slots are easy to hit; pin it so it stays the trap.
        const list = new LogicalListObject(LJS.vec2(8.4, 18), LJS.vec2(2.4, 2.4));
        objectRegistry.addObjectToAppropriateCollection(list, gw);
        list.setPinned(true);
        list.pushBack(0);
        list.pushBack(1);

        const slots = list._slots();
        const ports = plus._portLayout();
        const portA = ports.inSlots.find(s => s.name === 'a').pos;
        const portB = ports.inSlots.find(s => s.name === 'b').pos;
        const portOut = ports.outSlots[0].pos;
        LJS.setCameraPos(LJS.vec2(8, 21));

        // Approach each in-port from its left so nearestInPort picks the matching slot
        // (coming from below always prefers `a`, the lower port).
        const leftOf = (p) => ({ x: p.x - 1.4, y: p.y });

        function stroke(points, t0, tool, travel, hold) {
            const events = [];
            const segs = points.length - 1;
            const per = travel / segs;
            events.push({
                x: points[0].x, y: points[0].y, dt: 0,
                isPressed: true, isReleased: false, timestamp: t0, mouseHeld: true, tool,
            });
            let t = t0;
            for (let s = 0; s < segs; s++) {
                const a = points[s], b = points[s + 1];
                const steps = Math.max(6, Math.round(per * 60));
                for (let i = 1; i <= steps; i++) {
                    const u = i / steps;
                    t = t0 + s * per + u * per;
                    events.push({
                        x: a.x + (b.x - a.x) * u,
                        y: a.y + (b.y - a.y) * u,
                        dt: per / steps,
                        isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
                    });
                }
            }
            const holdSteps = Math.max(4, Math.round(hold * 60));
            const last = points[points.length - 1];
            for (let i = 1; i <= holdSteps; i++) {
                t += hold / holdSteps;
                events.push({
                    x: last.x, y: last.y, dt: hold / holdSteps,
                    isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
                });
            }
            events.push({
                x: last.x, y: last.y, dt: 0,
                isPressed: false, isReleased: true, timestamp: t + 0.02, mouseHeld: false,
            });
            return events;
        }

        const mouseEvents = [
            ...stroke([slots.front, leftOf(portA), portA], 0.2, 'copy-grab', 0.55, 0.35),
            ...stroke([slots.back, leftOf(portB), portB], 1.25, 'copy-grab', 0.55, 0.35),
            ...stroke(
                [slots.front, { x: slots.front.x - 5, y: slots.front.y }],
                3.4, 'poke', 0.35, 0.1,
            ),
        ];

        for (const rec of mouseRecorderSystem.getState().allRecordings) rec.muted = true;

        const LOOP = 5;
        const t0 = musicTiming.getTotalTime();
        musicTiming.setBarDuration(LOOP);
        musicTiming.setBarOrigin(t0);
        const idx = mouseRecorderSystem.getState().allRecordings.length;
        mouseRecorderSystem.insertRecordingAtIndex(idx, {
            mouseEvents,
            spawnEvents: [
                { x: portOut.x, y: portOut.y, kind: 'module-out', payload: 'out', timestamp: 2.4 },
            ],
        });
        const rec = mouseRecorderSystem.getState().allRecordings[idx];
        rec.loopDuration = LOOP;
        rec.sourceDuration = LOOP;
        rec.startTotalTime = t0;
        rec.trailHue = LOOPER_HUES[2];
        rec.muted = false;
        looperSystem.addPlayingPedal(LOOPER_HUES[2], idx);

        const start = Date.now();
        while (!list.items.includes(3) && Date.now() - start < 25000) {
            await new Promise(r => requestAnimationFrame(r));
        }

        return {
            items: list.items.slice(),
            plusIn: { a: plus.inQueues.a, b: plus.inQueues.b },
            plusOutLen: (plus.outQueues.out || []).length,
        };
    });

    expect(result, JSON.stringify(result)).toMatchObject({ items: expect.any(Array) });
    expect(result.items, JSON.stringify(result)).toContain(2);
    expect(result.items, JSON.stringify(result)).toContain(3);
    expect(result.items, JSON.stringify(result)).not.toContain(5);

    if (process.env.WATCH) await page.pause();
});

// Wrap the Pez-dispenser list machine in a Place with a derived interface (in n,
// out fib(n)). n is a circulating countdown (n + -1). A gate latches that n on
// `dir` and shoves the list-front left (falsy 0) into a catcher or right (truthy).
// A looping poke drags the catcher front onto out fib(n). Empty pokes grab nothing.
// A caller Place embeds two copies, plugs in 4 and 5, and pokes each result onto the floor.
// Inject-then-run (empty n-list, poke in-port) is the real path: one Pez slide happens
// while n is still seating, so 4→5 and 5→8. Studio preloading [4] skips that slide.
test('a nested Place with n → fib(n) drops the result on the floor', async ({ page }) => {
    test.setTimeout(process.env.WATCH ? 0 : 180_000);
    const watch = !!process.env.WATCH;

    const result = await page.evaluate(async (watch) => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { mouseRecorderSystem } = await import('/examples/game/mouseRecorderSystem.js');
        const { LOOPER_HUES } = await import('/examples/game/looperSystem.js');
        const { musicTiming } = await import('/examples/game/musicTiming.js');
        const { LogicalListObject } = await import('/examples/game/logicalObjects.js');
        const { objectRegistry } = await import('/examples/game/objectRegistry.js');

        await EW.whenWorldReady();
        const gw = EW.getEvalWorldContext().gameWorld;
        EW.setReplayGrabNearby(false);

        function stroke(points, t0, tool, travel, hold) {
            const events = [];
            const segs = points.length - 1;
            const per = travel / segs;
            events.push({
                x: points[0].x, y: points[0].y, dt: 0,
                isPressed: true, isReleased: false, timestamp: t0, mouseHeld: true, tool,
            });
            let t = t0;
            for (let s = 0; s < segs; s++) {
                const a = points[s], b = points[s + 1];
                const steps = Math.max(6, Math.round(per * 60));
                for (let i = 1; i <= steps; i++) {
                    const u = i / steps;
                    t = t0 + s * per + u * per;
                    events.push({
                        x: a.x + (b.x - a.x) * u,
                        y: a.y + (b.y - a.y) * u,
                        dt: per / steps,
                        isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
                    });
                }
            }
            const holdSteps = Math.max(4, Math.round(hold * 60));
            const last = points[points.length - 1];
            for (let i = 1; i <= holdSteps; i++) {
                t += hold / holdSteps;
                events.push({
                    x: last.x, y: last.y, dt: hold / holdSteps,
                    isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
                });
            }
            events.push({
                x: last.x, y: last.y, dt: 0,
                isPressed: false, isReleased: true, timestamp: t + 0.02, mouseHeld: false,
            });
            return events;
        }

        function liveObjects() {
            return [...(objectRegistry.getAllRenderableObjects(gw) || [])];
        }

        function findModule(name, pos) {
            return liveObjects().find(o =>
                o.type === 'module' &&
                o.moduleDef?.name === name &&
                (!pos || (Math.abs(o.pos.x - pos.x) < 1.5 && Math.abs(o.pos.y - pos.y) < 1.5))
            );
        }

        function addRec({ mouseEvents, spawnEvents = [], loop, schedule, hue }) {
            for (const r of mouseRecorderSystem.getState().allRecordings) r.muted = true;
            const idx = mouseRecorderSystem.getState().allRecordings.length;
            mouseRecorderSystem.insertRecordingAtIndex(idx, { mouseEvents, spawnEvents });
            const rec = mouseRecorderSystem.getState().allRecordings[idx];
            rec.loopDuration = loop;
            rec.sourceDuration = loop;
            rec.startTotalTime = 0;
            rec.trailHue = hue;
            rec.muted = true; // don't play while authoring; muted is not snapshotted
            if (schedule) rec.schedule = schedule;
            return rec;
        }

        const leftOf = (p) => ({ x: p.x - 1.4, y: p.y });
        const LOOP = 10;
        // One recording, one cursor: a new press is ignored while still held, so strokes
        // on the same rec must not overlap (Pez already sequences copy / copy / poke).
        function appendStroke(bucket, points, tool, travel, hold, gap = 0.15) {
            const t0 = bucket.t + gap;
            bucket.events.push(...stroke(points, t0, tool, travel, hold));
            bucket.t = t0 + travel + hold + 0.05;
            return t0;
        }

        // ── Inner Place: Pez + countdown + gate/catcher ────────────────────────
        const fibPlace = EW.createPlace('fib');
        if (!EW.enterPlace(fibPlace.id)) return { stage: 'enter-fib', ok: false };

        const plusFib = EW.spawnOperatorAt(LJS.vec2(8, 24), '+', gw);
        plusFib.setPinned(true);
        const fibList = new LogicalListObject(LJS.vec2(8.4, 18), LJS.vec2(2.4, 2.4));
        objectRegistry.addObjectToAppropriateCollection(fibList, gw);
        fibList.setPinned(true);
        fibList.pushBack(0);
        fibList.pushBack(1);

        // Stay in the play area (x≈0..40). The left world wall occupies x<0.
        const plusDec = EW.spawnOperatorAt(LJS.vec2(28, 24), '+', gw);
        plusDec.setPinned(true);
        const nList = new LogicalListObject(LJS.vec2(28.4, 18), LJS.vec2(2.4, 2.4));
        objectRegistry.addObjectToAppropriateCollection(nList, gw);
        nList.setPinned(true);
        const minusList = new LogicalListObject(LJS.vec2(22, 24.4), LJS.vec2(2.0, 2.0));
        objectRegistry.addObjectToAppropriateCollection(minusList, gw);
        minusList.setPinned(true);
        minusList.pushBack(-1);

        // In-port sits above n-list so a poked n can fall in after release.
        const inPort = EW.spawnInPortAtCursor(LJS.vec2(28.4, 21.2), gw, 'n');

        const gate = EW.spawnFromPaletteArgAt(LJS.vec2(20, 12), 'gate', gw);
        if (typeof gate.setPinned === 'function') gate.setPinned(true);
        const dir = gate._portLayout().inSlots[0].pos;
        const catcher = new LogicalListObject(LJS.vec2(16.5, 12), LJS.vec2(2.4, 2.4));
        objectRegistry.addObjectToAppropriateCollection(catcher, gw);
        catcher.setPinned(true);
        // Above the catcher so the n→dir latch path does not drop n onto out.
        const outPort = EW.spawnOutPortAtCursor(LJS.vec2(16.5, 15.5), gw, 'fib(n)');

        LJS.setCameraPos(LJS.vec2(17, 13));
        musicTiming.setBarDuration(LOOP);

        const fibSlots = fibList._slots();
        const fibPorts = plusFib._portLayout();
        const fibA = fibPorts.inSlots.find(s => s.name === 'a').pos;
        const fibB = fibPorts.inSlots.find(s => s.name === 'b').pos;
        const fibOut = fibPorts.outSlots[0].pos;

        const nSlots = nList._slots();
        const minusSlots = minusList._slots();
        const decPorts = plusDec._portLayout();
        const decA = decPorts.inSlots.find(s => s.name === 'a').pos;
        const decB = decPorts.inSlots.find(s => s.name === 'b').pos;
        const decOut = decPorts.outSlots[0].pos;
        const catcherSlots = catcher._slots();
        const tap = { x: inPort.pos.x, y: inPort.pos.y };
        const nDrop = { x: nList.pos.x, y: nList.pos.y + 2.6 };

        addRec({
            mouseEvents: [
                ...stroke([tap, nDrop], 0.15, 'poke', 0.45, 0.1),
            ],
            loop: LOOP,
            schedule: { startBar: 0, endBar: 1 },
            hue: LOOPER_HUES[0],
        });
        addRec({
            mouseEvents: [
                ...stroke([fibSlots.front, leftOf(fibA), fibA], 0.2, 'copy-grab', 0.55, 0.35),
                ...stroke([fibSlots.back, leftOf(fibB), fibB], 1.25, 'copy-grab', 0.55, 0.35),
                ...stroke(
                    [fibSlots.front, { x: fibSlots.front.x - 5, y: fibSlots.front.y }],
                    3.4, 'poke', 0.35, 0.1,
                ),
            ],
            spawnEvents: [
                { x: fibOut.x, y: fibOut.y, kind: 'module-out', payload: 'out', timestamp: 2.4 },
            ],
            loop: LOOP,
            hue: LOOPER_HUES[2],
            schedule: { startBar: 1 },
        });
        const dec = { events: [], t: 1.55 };
        appendStroke(dec, [nSlots.front, leftOf(decA), decA], 'copy-grab', 0.55, 0.35);
        appendStroke(dec, [minusSlots.front, leftOf(decB), decB], 'copy-grab', 0.55, 0.35);
        // Discard old n before the sum lands so the 1-item countdown replaces rather than
        // poking the new value (Pez can poke after absorb because it keeps a 2-item window).
        appendStroke(dec, [nSlots.front, { x: nSlots.front.x + 6, y: nSlots.front.y + 5 }], 'poke', 0.35, 0.1);
        const decOutT = dec.t + 0.15;
        dec.t = decOutT;
        appendStroke(dec, [
            nSlots.front,
            { x: nSlots.front.x, y: 22 },
            { x: 14, y: 22 },
            { x: 14, y: 14 },
            { x: dir.x - 0.4, y: 14 },
            { x: dir.x - 0.4, y: dir.y },
        ], 'copy-grab', 1.0, 0.25, 1.8);
        appendStroke(dec, [
            fibSlots.front,
            { x: 20.2, y: fibSlots.front.y },
            { x: 20.2, y: 16.5 },
        ], 'copy-grab', 0.8, 0.15, 0.3);
        addRec({
            mouseEvents: dec.events,
            spawnEvents: [
                { x: decOut.x, y: decOut.y, kind: 'module-out', payload: 'out', timestamp: decOutT },
            ],
            loop: LOOP,
            hue: LOOPER_HUES[1],
            schedule: { startBar: 1 },
        });
        addRec({
            mouseEvents: [
                ...stroke([
                    catcherSlots.front,
                    { x: outPort.pos.x, y: outPort.pos.y },
                ], 9.2, 'poke', 0.45, 0.15),
            ],
            loop: LOOP,
            hue: LOOPER_HUES[0],
            schedule: { startBar: 1 },
        });

        const innerKinds = liveObjects().map(o => ({
            type: o.type,
            label: o.label ?? null,
            paramName: o.paramName ?? null,
        }));

        const saved = EW.saveActivePlaceNow();
        const def = EW.getModuleDef('fib');
        if (!def) {
            return {
                stage: 'save-fib',
                ok: false,
                error: 'fib Place did not become a module',
                savedInterface: saved?.interface ?? null,
                innerKinds,
            };
        }

        // ── Outer Place: two fib modules, 4→5 and 5→8 ─────────────────────────
        const caller = EW.createPlace('caller');
        if (!EW.enterPlace(caller.id)) return { stage: 'enter-caller', ok: false, def, innerKinds };

        async function runFib(n, pos) {
            const fibMod = EW.spawnModuleAtCursor(pos, 'fib', gw);
            if (!fibMod) return { ok: false, error: 'embed failed', n };
            fibMod.setPinned(true);
            if (typeof fibMod.setGravityScale === 'function') fibMod.setGravityScale(0);
            const embedLayout = fibMod._portLayout();
            const nSlot = embedLayout.inSlots.find(s => s.name === 'n');
            const fibSlot = embedLayout.outSlots.find(s => s.name === 'fib(n)');
            if (!nSlot || !fibSlot) {
                return {
                    ok: false, error: 'missing ports', n,
                    inSlots: embedLayout.inSlots.map(s => s.name),
                    outSlots: embedLayout.outSlots.map(s => s.name),
                };
            }
            EW.spawnValueBoxAtCursor(LJS.vec2(nSlot.pos.x, nSlot.pos.y + 1.4), n, gw);

            const evalStart = Date.now();
            let restored = null;
            while (Date.now() - evalStart < 80000) {
                restored = findModule('fib', pos);
                if (restored && typeof restored.setPinned === 'function') restored.setPinned(true);
                if (restored && (restored.outQueues['fib(n)'] || []).length) break;
                await new Promise(r => requestAnimationFrame(r));
            }
            if (!restored || !(restored.outQueues['fib(n)'] || []).length) {
                return {
                    ok: false, error: 'never produced fib(n)', n,
                    lastEval: restored?._lastEval ? {
                        inputSet: restored._lastEval.inputSet,
                        captured: restored._lastEval.captured,
                        missing: restored._lastEval.missing,
                        stepsRan: restored._lastEval.stepsRan,
                        maxSteps: restored._lastEval.maxSteps,
                        timedOut: restored._lastEval.timedOut,
                        worldDump: restored._lastEval.worldDump,
                        recDump: restored._lastEval.recDump,
                    } : null,
                    inQueues: restored?.inQueues ?? null,
                    outQueues: restored?.outQueues ?? null,
                };
            }

            const captured = restored.outQueues['fib(n)'][0];
            const outLayout = restored._portLayout();
            const liveOut = outLayout.outSlots.find(s => s.name === 'fib(n)');
            EW.pokeModuleOutAtPos(restored, 'fib(n)', gw, LJS.vec2(liveOut.pos.x, liveOut.pos.y - 0.9));

            let floor = null;
            const dropStart = Date.now();
            while (Date.now() - dropStart < 8000) {
                const values = liveObjects().filter(o => o.type === 'value' && !o.destroyed);
                floor = values.find(o => o.value === captured && o.pos.y < 8);
                if (floor) break;
                await new Promise(r => requestAnimationFrame(r));
            }
            return {
                ok: !!floor,
                n,
                captured,
                floorValue: floor?.value,
                lastEval: restored._lastEval ? {
                    captured: restored._lastEval.captured,
                    missing: restored._lastEval.missing,
                    timedOut: restored._lastEval.timedOut,
                    stepsRan: restored._lastEval.stepsRan,
                    maxSteps: restored._lastEval.maxSteps,
                } : null,
            };
        }

        LJS.setCameraPos(LJS.vec2(8, 10));
        const run4 = await runFib(4, LJS.vec2(2, 16));
        // WATCH: keep going so a wrong floor drop does not skip the second module.
        if (!run4.ok && !watch) {
            return { stage: 'done', ok: false, def, innerKinds, run4, run5: { skipped: true } };
        }
        const run5 = await runFib(5, LJS.vec2(14, 16));

        return {
            stage: 'done',
            ok: run4.ok && run5.ok && run4.floorValue === 5 && run5.floorValue === 8,
            def,
            innerKinds,
            run4,
            run5,
        };
    }, watch);

    // Pause before expects so a wrong floor value does not tear down the page.
    if (watch) await page.pause();

    expect(result, JSON.stringify(result)).toMatchObject({ stage: 'done', ok: true });
    expect(result.def).toMatchObject({ name: 'fib', inPorts: ['n'], outPorts: ['fib(n)'] });
    expect(result.innerKinds).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'list' }),
        expect.objectContaining({ type: 'function', label: '+' }),
        expect.objectContaining({ type: 'gate' }),
        expect.objectContaining({ type: 'in', paramName: 'n' }),
        expect.objectContaining({ type: 'out', paramName: 'fib(n)' }),
    ]));
    expect(result.innerKinds.find(o => o.type === 'function' && o.label === 'fib')).toBeUndefined();
    expect(result.run4.floorValue).toBe(5);
    expect(result.run5.floorValue).toBe(8);
});
