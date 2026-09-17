// Regression test for the port render/collision-alignment bug: LogicalFunctionObject,
// LogicalModuleObject, and PyretCodeObject render their in/out ports against the box's
// half-width/height (_portLayout()), but used to collide as a circle inscribed in the box
// (min(w,h)/2) — for a wide, multi-param object the outer ports sat outside the collision
// shape entirely. Fixed by giving them a box fixture matching `size`. This test constructs a
// fresh object on a fresh page load (no shared-tab state) and asserts every rendered port
// position is physically contained in the fixture, for 1..6 params.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    await page.goto('/examples/game/index.html');
    // Same absolute URL game.js imports, so this resolves to the identical cached module
    // instance — no debug hook needed. Then wait for the app's own async box2dInit() to finish
    // rather than guessing a delay.
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
});

for (const paramCount of [1, 2, 3, 4, 6]) {
    test(`LogicalFunctionObject with ${paramCount} param(s): every rendered port is physically reachable`, async ({ page }) => {
        const result = await page.evaluate(async (n) => {
            const LJS = window.__LJS;
            const mod = await import('/examples/game/logicalObjects.js');
            const params = Array.from({ length: n }, (_, i) => String.fromCharCode(97 + i));
            const obj = new mod.LogicalFunctionObject(LJS.vec2(-500, -500), null, params); // far off in unused space
            try {
                const layout = obj._portLayout();
                const fixture = obj.body.GetFixtureList();
                const shapeType = fixture.GetShape().GetType();
                const allSlots = [...layout.inSlots, ...layout.outSlots];
                // Fixture.TestPoint takes a Box2D b2Vec2 in world space, not a LittleJS Vector2
                // (passing Vector2 reads as a null wasm pointer and always returns false).
                const containment = allSlots.map(slot => ({
                    name: slot.name,
                    contained: fixture.TestPoint(LJS.box2d.vec2dTo(slot.pos)),
                }));
                return { shapeType, containment, isFixedRotation: obj.body.IsFixedRotation() };
            } finally {
                obj.destroy();
            }
        }, paramCount);

        expect(result.shapeType).toBe(2); // b2Shape.e_polygon, not e_circle (0)
        expect(result.isFixedRotation).toBe(true);
        for (const port of result.containment) {
            expect(port.contained, `port "${port.name}" should be physically reachable at its rendered position`).toBe(true);
        }
    });
}

test('a value dropped exactly on a rendered in-port position is absorbed into that port', async ({ page }) => {
    // End-to-end version of the fixture check above: uses the real spawn + gravity + contact +
    // flushPendingModuleAbsorbs pipeline, same as a player dragging a value onto a function.
    const result = await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const ctx = EW.getEvalWorldContext();
        const mod = await import('/examples/game/logicalObjects.js');

        // EngineObject's constructor already registers it into LJS.engineObjects (LittleJS's own
        // update/step loop), so contact callbacks fire without any further wiring.
        const fn = new mod.LogicalFunctionObject(LJS.vec2(-40, 20), null, ['a', 'b', 'c']);
        fn.setGravityScale(0); // stay put so the drop is a port hit, not two bodies falling together

        const layout = fn._portLayout();
        const targetPort = layout.inSlots[layout.inSlots.length - 1]; // the extreme/last port — most likely to have been broken
        // Gravity is (0, -20) (Y-up). Spawn well above the in-port so the value falls onto the
        // box rather than starting overlapping (Box2D may skip BeginContact for initial overlap).
        const spawnPos = LJS.vec2(targetPort.pos.x, targetPort.pos.y + 1.2);
        const value = EW.spawnValueBoxAtCursor(spawnPos, 99, ctx.gameWorld);

        // Pump real engine frames (rAF-driven) until absorbed or timeout.
        const start = Date.now();
        while (fn.inQueues[targetPort.name] == null && Date.now() - start < 5000) {
            await new Promise(r => requestAnimationFrame(r));
        }
        const absorbed = fn.inQueues[targetPort.name];
        fn.destroy();
        return { absorbed, portName: targetPort.name };
    });

    expect(result.absorbed).toBe(99);
});
