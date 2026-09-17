// Project 01 chips as Places: given-place eval (NAND-only) fills out-ports
// without a nested physics recording.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    await page.goto('/examples/game/index.html');
    await page.evaluate(async () => {
        window.__LJS = await import('/dist/littlejs.esm.js');
    });
    await page.waitForFunction(() => window.__LJS?.box2d !== undefined, null, { timeout: 15000 });
});

test('Project 01 gate Places eval from NAND', async ({ page }) => {
    test.setTimeout(process.env.WATCH ? 0 : 60_000);

    const result = await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        const { CHIP_SPECS } = await import('/examples/game/nand2tetris.js');
        await EW.whenWorldReady();
        const gw = EW.getEvalWorldContext().gameWorld;

        function evalModule(name, inputs) {
            const pos = LJS.vec2(12, 16);
            const mod = EW.spawnModuleAtCursor(pos, name, gw);
            if (!mod) return { ok: false, error: 'spawn failed', name };
            if (typeof mod.setPinned === 'function') mod.setPinned(true);
            const def = EW.getModuleDef(name);
            if (!def) return { ok: false, error: 'no module def', name };
            for (const p of def.inPorts) {
                if (!(p in inputs)) return { ok: false, error: `missing input ${p}`, name, def };
                mod.inQueues[p] = inputs[p];
            }
            const lastEval = EW.evalModuleNow(mod);
            const out = {};
            for (const p of def.outPorts) out[p] = (mod.outQueues[p] || [])[0];
            const dump = {
                ok: true, name, def, out, lastEval,
                chip: def.chip, levelId: def.levelId,
                inQueuesAfter: { ...mod.inQueues },
                outQueues: Object.fromEntries((def.outPorts || []).map(p => [p, mod.outQueues[p]])),
                moduleInPorts: mod.moduleDef?.inPorts,
                moduleLevelId: mod.moduleDef?.levelId,
            };
            if (mod.destroy && !mod.destroyed) mod.destroy();
            return dump;
        }

        const nand11 = await evalModule('Nand', { a: 1, b: 1 });
        const not0 = await evalModule('Not', { in: 0 });
        const and11 = await evalModule('And', { a: 1, b: 1 });
        const xor10 = await evalModule('Xor', { a: 1, b: 0 });
        const muxSel1 = await evalModule('Mux', { a: 0, b: 1, sel: 1 });
        const dmux = await evalModule('DMux', { in: 1, sel: 0 });
        const not16 = await evalModule('Not16', { in: 0 });
        const mux4 = await evalModule('Mux4Way16', { a: 1, b: 2, c: 4, d: 8, sel: 2 });
        const dmux8 = await evalModule('DMux8Way', { in: 1, sel: 5 });

        const defs = CHIP_SPECS.map(s => {
            const d = EW.getModuleDef(s.name);
            return d ? { name: d.name, inPorts: d.inPorts, outPorts: d.outPorts } : { name: s.name, missing: true };
        });
        const demoId = EW.findPlaceIdByName('Project 01');

        return {
            nand11, not0, and11, xor10, muxSel1, dmux, not16, mux4, dmux8,
            defs, demoId,
        };
    });

    expect(result.nand11, JSON.stringify(result.nand11)).toMatchObject({ ok: true, chip: 'Nand' });
    expect(result.nand11.lastEval?.captured?.out, JSON.stringify(result.nand11)).toBe(0);
    expect(result.nand11.out.out).toBe(0);
    expect(result.not0.out.out).toBe(1);
    expect(result.and11.out.out).toBe(1);
    expect(result.xor10.out.out).toBe(1);
    expect(result.muxSel1.out.out).toBe(1);
    expect(result.dmux.out).toEqual({ a: 1, b: 0 });
    expect(result.not16.out.out).toBe(65535);
    expect(result.mux4.out.out).toBe(4);
    expect(result.dmux8.out.f).toBe(1);
    expect(result.nand11.lastEval?.chip).toBe('Nand');
    expect(result.defs.every(d => !d.missing), JSON.stringify(result.defs)).toBe(true);
    expect(result.demoId).toBeTruthy();

    if (process.env.WATCH) await page.pause();
});

test('module-editor save keeps nand interface.chip so the installer does not rebuild', async ({ page }) => {
    test.setTimeout(30_000);

    const result = await page.evaluate(async () => {
        const LJS = window.__LJS;
        const EW = await import('/examples/game/evalWorld.js');
        await EW.whenWorldReady();
        const gw = EW.getEvalWorldContext().gameWorld;
        const before = EW.getModuleDef('Mux4Way16');
        const mod = EW.spawnModuleAtCursor(LJS.vec2(12, 16), 'Mux4Way16', gw);
        EW.openModuleEditor(mod);
        const editorFrame = document.getElementById('evalWorldModeFrame');
        const editorMode = editorFrame?.getAttribute('data-mode') || null;
        const editorLabel = editorFrame?.querySelector('#evalWorldModeFrameLabel')?.textContent || '';
        EW.saveActivePlaceNow();
        const afterSave = EW.getModuleDef('Mux4Way16');
        const installed = EW.ensureNand2TetrisPlacesNow();
        const afterEnsure = EW.getModuleDef('Mux4Way16');
        EW.closeModuleEditor();
        const afterClose = EW.getModuleDef('Mux4Way16');
        EW.enterPlace(EW.findPlaceIdByName('Mux4Way16'));
        const placeFrame = document.getElementById('evalWorldModeFrame');
        return {
            before,
            afterSave: {
                chip: afterSave?.chip,
                tag: afterSave?.tag,
                nandLayoutVersion: afterSave?.nandLayoutVersion,
                interfaceKeys: afterSave?.interfaceKeys,
            },
            installerChanged: installed.changed,
            afterEnsureChip: afterEnsure?.chip,
            afterCloseChip: afterClose?.chip,
            editorMode,
            editorLabel,
            placeMode: placeFrame?.getAttribute('data-mode') || null,
            placeLabel: placeFrame?.querySelector('#evalWorldModeFrameLabel')?.textContent || '',
        };
    });

    expect(result.before.chip).toBe('Mux4Way16');
    expect(result.afterSave.chip, JSON.stringify(result)).toBe('Mux4Way16');
    expect(result.afterSave.tag).toBe(result.before.tag);
    expect(result.afterSave.nandLayoutVersion).toBe(result.before.nandLayoutVersion);
    expect(result.afterSave.interfaceKeys).toEqual(result.before.interfaceKeys);
    expect(result.installerChanged, JSON.stringify(result)).toBe(false);
    expect(result.afterEnsureChip).toBe('Mux4Way16');
    expect(result.afterCloseChip).toBe('Mux4Way16');
    expect(result.editorMode).toBe('module');
    expect(result.editorLabel).toMatch(/Module editor/);
    expect(result.placeMode).toBe('place');
    expect(result.placeLabel).toMatch(/Place · Mux4Way16/);
});
