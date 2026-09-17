/**
 * Combinational Mimas → Places compiler.
 * Run: node tests/mimasChips.test.js
 */
import assert from 'assert';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
    DEFAULT_SOURCE,
    compile,
    evalMimasFn,
    getMimasFn,
    MIMAS_TRUTH,
    ensureMimasChipPlaces,
    MIMAS_CHIPS_TAG,
    MIMAS_DEMO_PLACE,
    MIMAS_CHIPS_LAYOUT_VERSION,
    buildFnSnapshot,
    muxBit,
    nandBit,
    parseMimasChips,
} from '../mimasChips.js';
import { lintPlaceLayout } from '../placeLayoutLint.js';
import {
    TRACK,
    countLayerCrossings,
    createChannelBook,
    orderLayers,
    destNet,
    wiresShareTrack,
    routeWire,
} from '../talaLayout.js';
import { MAX_PEDALS } from '../looperSystem.js';

const here = dirname(fileURLToPath(import.meta.url));
const chipsMim = readFileSync(join(here, '../chips.mim'), 'utf8');

console.log('mimasChips tests...');

assert.strictEqual(chipsMim, DEFAULT_SOURCE, 'chips.mim must match DEFAULT_SOURCE');
console.log('  chips.mim sync: ok');

{
    const ast = parseMimasChips(DEFAULT_SOURCE);
    assert.deepStrictEqual(ast.fns.map((f) => f.name), [
        'nand', 'not', 'and', 'or', 'xor', 'mux', 'dmux', 'mux4',
        'half_adder', 'full_adder', 'add4', 'inc4', 'alu1',
    ]);
    const mux = ast.fns.find((f) => f.name === 'mux');
    assert.strictEqual(mux.body.kind, 'match');
    const mux4 = ast.fns.find((f) => f.name === 'mux4');
    assert.strictEqual(mux4.body.kind, 'call');
    const fa = ast.fns.find((f) => f.name === 'full_adder');
    assert.strictEqual(fa.body.kind, 'block');
    assert.strictEqual(fa.body.lets.length, 2);
    console.log('  parse: ok');
}

{
    const { graphs } = compile(DEFAULT_SOURCE);
    const muxNodes = graphs.mux.nodes.filter((n) => n.kind === 'mux');
    const muxCalls = graphs.mux.nodes.filter((n) => n.kind === 'call');
    assert.strictEqual(muxNodes.length, 1, 'mux match lowers to one mux');
    assert.strictEqual(muxCalls.length, 0);
    assert.deepStrictEqual(graphs.mux.params, ['sel', 'a', 'b']);

    const nandMux = graphs.nand.nodes.filter((n) => n.kind === 'mux');
    assert.strictEqual(nandMux.length, 2, 'nand nested match is a mux tree');

    const mux4Calls = graphs.mux4.nodes.filter((n) => n.kind === 'call' && n.name === 'mux');
    assert.strictEqual(mux4Calls.length, 3, 'mux4 is three mux calls');
    assert.ok(!graphs.mux4.nodes.some((n) => n.kind === 'mux'), 'mux4 body has no match');

    const dmuxMux = graphs.dmux.nodes.filter((n) => n.kind === 'mux');
    assert.strictEqual(dmuxMux.length, 2, 'tuple match becomes two muxes');
    assert.deepStrictEqual(graphs.dmux.outPorts, ['a', 'b']);
    console.log('  lower (match is mux, calls are calls): ok');
}

assert.strictEqual(muxBit(0, 1, 0), 1);
assert.strictEqual(muxBit(1, 1, 0), 0);
assert.strictEqual(nandBit(1, 1), 0);

for (const [name, rows] of Object.entries(MIMAS_TRUTH)) {
    for (const row of rows) {
        const inputs = { ...row };
        const expected = {};
        for (const k of Object.keys(row)) {
            if (getMimasFn(name).params.includes(k)) continue;
            expected[k] = row[k];
            delete inputs[k];
        }
        const got = evalMimasFn(name, inputs);
        for (const [k, v] of Object.entries(expected)) {
            assert.strictEqual(got[k], v, `${name} ${JSON.stringify(row)} → ${k}=${got[k]} want ${v}`);
        }
    }
}
console.log('  eval truth tables: ok');

{
    const src = `
        enum Bit { Lo, Hi }
        fn mux(sel: Bit, a: Bit, b: Bit) -> Bit {
            match sel { Bit::Lo => a, Bit::Hi => b }
        }
        fn mux4(sel0: Bit, sel1: Bit, a: Bit, b: Bit, c: Bit, d: Bit) -> Bit {
            match (sel1, sel0) {
                (Bit::Lo, Bit::Lo) => a,
                (Bit::Lo, Bit::Hi) => b,
                (Bit::Hi, Bit::Lo) => c,
                (Bit::Hi, Bit::Hi) => d,
            }
        }
        fn mux4tree(sel0: Bit, sel1: Bit, a: Bit, b: Bit, c: Bit, d: Bit) -> Bit {
            mux(sel1, mux(sel0, a, b), mux(sel0, c, d))
        }
    `;
    const rows = [
        { sel0: 0, sel1: 0, a: 1, b: 0, c: 0, d: 0 },
        { sel0: 1, sel1: 0, a: 0, b: 1, c: 0, d: 0 },
        { sel0: 0, sel1: 1, a: 0, b: 0, c: 1, d: 0 },
        { sel0: 1, sel1: 1, a: 0, b: 0, c: 0, d: 1 },
    ];
    for (const row of rows) {
        const match = evalMimasFn('mux4', row, src);
        const tree = evalMimasFn('mux4tree', row, src);
        assert.deepStrictEqual(match, tree, JSON.stringify(row));
        assert.strictEqual(match.out, 1);
    }
    console.log('  mux4 match vs calls: ok');
}

{
    const world = { version: 2, levels: [] };
    let n = 0;
    const { ids, changed } = ensureMimasChipPlaces(world, () => `m-${n++}`);
    assert.ok(changed);
    assert.ok(ids.nand && ids.mux && ids.mux4 && ids.dmux);
    const demo = world.levels.find((l) => l.name === MIMAS_DEMO_PLACE);
    assert.ok(demo);
    assert.strictEqual(demo.tag, MIMAS_CHIPS_TAG);

    const mux = world.levels.find((l) => l.name === 'mux');
    assert.strictEqual(mux.interface.chip, 'mux');
    assert.strictEqual(mux.interface.lang, 'mimas');
    assert.strictEqual(mux.mimasLayoutVersion, MIMAS_CHIPS_LAYOUT_VERSION);
    assert.ok(mux.snapshot.objects.filter((o) => o.type === 'gate').length >= 2);
    assert.ok(mux.snapshot.objects.some((o) => o.type === 'gate' && o.invert));
    assert.ok(mux.snapshot.objects.filter((o) => o.type === 'drawn-wall').length >= 8);
    assert.ok(!mux.snapshot.objects.some((o) => o.type === 'function'));

    const mux4 = world.levels.find((l) => l.name === 'mux4');
    const mux4Mods = mux4.snapshot.objects.filter((o) => o.type === 'module' && o.moduleDef.name === 'mux');
    assert.strictEqual(mux4Mods.length, 3, 'mux4 Place has three mux modules');

    const and = world.levels.find((l) => l.name === 'and');
    assert.ok(and.snapshot.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'not'));
    assert.ok(and.snapshot.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'nand'));

    const dmux = world.levels.find((l) => l.name === 'dmux');
    assert.deepStrictEqual(
        dmux.snapshot.objects.filter((o) => o.type === 'out').map((o) => o.paramName).sort(),
        ['a', 'b'],
    );

    const ha = world.levels.find((l) => l.name === 'half_adder');
    assert.deepStrictEqual(
        ha.snapshot.objects.filter((o) => o.type === 'out').map((o) => o.paramName).sort(),
        ['carry', 'sum'],
    );
    assert.ok(ha.snapshot.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'xor'));
    assert.ok(ha.snapshot.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'and'));

    const fa = world.levels.find((l) => l.name === 'full_adder');
    const faMods = fa.snapshot.objects.filter((o) => o.type === 'module').map((o) => o.moduleDef.name).sort();
    assert.deepStrictEqual(faMods, ['half_adder', 'half_adder', 'or']);

    const add4 = world.levels.find((l) => l.name === 'add4');
    assert.ok(add4.snapshot.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'half_adder'));
    assert.strictEqual(add4.snapshot.objects.filter((o) => o.type === 'module' && o.moduleDef.name === 'full_adder').length, 3);

    const again = ensureMimasChipPlaces(world, () => `m-${n++}`);
    assert.strictEqual(again.changed, false);
    console.log('  ensure Places: ok');
}

{
    const world = { version: 2, levels: [] };
    let n = 0;
    ensureMimasChipPlaces(world, () => `m-${n++}`);
    const fails = [];
    for (const level of world.levels.filter((l) => l.tag === MIMAS_CHIPS_TAG && l.interface)) {
        const recs = level.snapshot.recordings?.allRecordings || [];
        const r = lintPlaceLayout(level.snapshot.objects, recs);
        if (!r.ok) fails.push({ name: level.name, hits: r.hits });
    }
    assert.deepStrictEqual(fails, [], JSON.stringify(fails, null, 2));
    console.log('  Place port lint: ok');
}

{
    const { graphs } = compile(DEFAULT_SOURCE);
    const snap = buildFnSnapshot('xor', { not: 'id-not', and: 'id-and', or: 'id-or' });
    assert.ok(snap.objects.some((o) => o.type === 'module' && o.moduleDef.name === 'or'));
    assert.ok(snap.recordings.allRecordings.length > 0);
    assert.ok(graphs.xor.nodes.some((n) => n.kind === 'call' && n.name === 'or'));
    console.log('  xor PARTS snapshot: ok');
}

{
    const { graphs } = compile(DEFAULT_SOURCE);
    assert.deepStrictEqual(graphs.half_adder.outPorts, ['sum', 'carry']);
    assert.deepStrictEqual(graphs.full_adder.outPorts, ['sum', 'carry']);
    const faCalls = graphs.full_adder.nodes.filter((n) => n.kind === 'call');
    assert.strictEqual(faCalls.filter((n) => n.name === 'half_adder').length, 2);
    assert.strictEqual(faCalls.filter((n) => n.name === 'or').length, 1);
    assert.ok(graphs.full_adder.nodes.some((n) => n.kind === 'field'));
    const ids = {
        xor: 'id-xor', and: 'id-and', or: 'id-or', half_adder: 'id-ha', full_adder: 'id-fa',
        mux: 'id-mux', not: 'id-not',
    };
    const faSnap = buildFnSnapshot('full_adder', ids);
    const haMods = faSnap.objects.filter((o) => o.type === 'module' && o.moduleDef.name === 'half_adder');
    assert.strictEqual(haMods.length, 2);
    assert.ok(haMods.every((m) => m.moduleDef.outPorts.includes('sum') && m.moduleDef.outPorts.includes('carry')));
    console.log('  Project 02 lower/Places: ok');
}

{
    function recSpan(r) {
        const ev = r.mouseEvents || [];
        const ts = ev.map((e) => e.timestamp ?? 0);
        return {
            t0: Math.min(...ts),
            t1: Math.max(...ts),
            minX: Math.min(...ev.map((e) => e.x)),
            nPress: ev.filter((e) => e.isPressed).length,
            nSpawn: (r.spawnEvents || []).length,
        };
    }
    const ids = Object.fromEntries(
        ['not', 'and', 'or', 'xor', 'mux', 'half_adder', 'full_adder', 'add4', 'nand']
            .map((k) => [k, `id-${k}`]),
    );
    const mux4Snap = buildFnSnapshot('mux4', ids);
    const mux4Around = mux4Snap.recordings.allRecordings.find((r) => recSpan(r).minX < 4.5);
    assert.ok(mux4Around, 'mux4 second sel0 copy detours left of the in-column');
    const mux4CopyT = Object.entries(mux4Around.pressTools || {})
        .filter(([, tool]) => tool === 'copy-grab')
        .map(([ts]) => Number(ts));
    assert.ok(mux4CopyT.some((t) => t >= 0.7 && t < 2), `mux4 sel0 copy at ${mux4CopyT.map((t) => t.toFixed(2))}, overlaps the first poke`);
    assert.ok(mux4CopyT.length, 'mux4 fan-out uses copy-grab, not a second poke');
    const mux4Early = mux4Snap.recordings.allRecordings.filter((r) => recSpan(r).t0 < 0.8);
    assert.ok(mux4Early.length >= 2, 'mux4 leaf muxes start in parallel');
    assert.ok(mux4Snap.recordings.allRecordings.length >= 5, 'mux4 row-wise: one hand per first-column move');

    const xorSnap = buildFnSnapshot('xor', ids);
    const xorAround = xorSnap.recordings.allRecordings.filter((r) => recSpan(r).minX < 4.5);
    assert.ok(xorAround.length >= 1, 'xor later a/b copies detour left');
    const xorCopyT = xorAround.flatMap((r) => Object.entries(r.pressTools || {})
        .filter(([, tool]) => tool === 'copy-grab')
        .map(([ts]) => Number(ts)));
    assert.ok(xorCopyT.every((t) => t >= 0.7), 'xor fan-out copies wait for the first in-port poke');
    assert.ok(xorCopyT.length, 'xor fan-out uses copy-grab');

    const notSnap = buildFnSnapshot('not', ids);
    assert.ok(
        notSnap.recordings.allRecordings.some((r) => Object.values(r.pressTools || {}).includes('copy-grab')),
        'not(in, in) dittos the second nand pin with copy-grab',
    );

    const faSnapRecs = buildFnSnapshot('full_adder', ids).recordings.allRecordings;
    for (const r of faSnapRecs) {
        const spawnT = (r.spawnEvents || []).map((e) => e.timestamp ?? 0);
        const pressT = (r.mouseEvents || []).filter((e) => e.isPressed).map((e) => e.timestamp ?? 0);
        for (const st of spawnT) {
            const seated = pressT.filter((t) => t < st - 0.05);
            if (seated.length === 0) {
                assert.ok(st >= 1, `full_adder carry-only hand at t=${st.toFixed(2)} did not wait for earlier gates`);
            }
        }
    }

    const muxPrimSnap = buildFnSnapshot('mux', ids);
    assert.ok(muxPrimSnap.recordings.allRecordings.length >= 3, 'mux one hand per pin');
    assert.ok(muxPrimSnap.objects.filter((o) => o.type === 'gate').length >= 2);
    assert.ok(muxPrimSnap.recordings.allRecordings.some((r) =>
        Object.values(r.pressTools || {}).includes('copy-grab')), 'mux copies sel onto the inverted gate');

    const world = { version: 2, levels: [] };
    let n = 0;
    ensureMimasChipPlaces(world, () => `s-${n++}`);
    for (const name of ['mux4', 'xor', 'full_adder', 'add4', 'alu1', 'half_adder']) {
        const level = world.levels.find((l) => l.name === name);
        const recs = level.snapshot.recordings?.allRecordings || [];
        const playing = (level.snapshot.looperState?.pedals || []).filter((p) => p.state === 'playing');
        assert.strictEqual(playing.length, recs.length, `${name} one pedal per recording`);
        assert.ok(playing.length <= MAX_PEDALS, `${name} has ${playing.length} playing pedals`);
    }
    console.log('  seating schedule: ok');
}

{
    const layers = [['L', 'R'], ['B', 'A']];
    const edges = [{ from: 'L', to: 'A' }, { from: 'R', to: 'B' }];
    assert.strictEqual(countLayerCrossings(layers, edges), 1);
    const ordered = orderLayers(layers, edges);
    assert.deepStrictEqual(ordered[0], ['L', 'R'], 'in-column stays put');
    assert.strictEqual(countLayerCrossings(ordered, edges), 0);
    assert.deepStrictEqual(ordered[1], ['A', 'B']);
    console.log('  TALA barycenter/sift uncrosses: ok');
}

{
    const book = createChannelBook();
    const y1 = book.claimH(10, 0, 8, 'chipA', 0, 24);
    const y2 = book.claimH(10, 0, 8, 'chipB', 0, 24);
    assert.ok(Math.abs(y1 - y2) >= TRACK - 0.05, 'unrelated wires do not share a rail');
    const y3 = book.claimH(10, 1, 7, 'chipA', 0, 24);
    assert.strictEqual(y3, y1, 'same-net copies may share a rail');
    const destA = { pos: { x: 16, y: 18 }, size: { x: 3.5, y: 2 }, type: 'function' };
    const destB = { pos: { x: 16, y: 14 }, size: { x: 3.5, y: 2 }, type: 'function' };
    const destHold = (d) => ({ x: d.pos.x - 1, y: d.pos.y });
    const approachX = (d) => d.pos.x - d.size.x / 2 - 1.2;
    const aPts = routeWire({ x: 5.5, y: 18 }, destA, 'a', { book, destHold, approachX, boxes: [destA, destB] });
    const bPts = routeWire({ x: 5.5, y: 14 }, destB, 'a', { book, destHold, approachX, boxes: [destA, destB] });
    assert.notStrictEqual(destNet(destA), destNet(destB));
    assert.ok(!wiresShareTrack(aPts, bPts), 'two chips in one column get distinct vertical channels');
    console.log('  TALA channel book: ok');
}

{
    const ids = Object.fromEntries(['not', 'and', 'or', 'xor'].map((k) => [k, `id-${k}`]));
    const xorSnap = buildFnSnapshot('xor', ids);
    const nots = xorSnap.objects.filter((o) => o.type === 'module' && o.moduleDef.name === 'not');
    assert.strictEqual(nots.length, 2);
    const top = nots[0].pos.y >= nots[1].pos.y ? nots[0] : nots[1];
    const inA = xorSnap.objects.find((o) => o.type === 'in' && o.paramName === 'a');
    const inB = xorSnap.objects.find((o) => o.type === 'in' && o.paramName === 'b');
    assert.ok(Math.abs(top.pos.y - inA.pos.y) <= Math.abs(top.pos.y - inB.pos.y) + 0.05, 'not(a) sits with a');
    console.log('  xor column order follows pins: ok');
}

console.log('mimasChips tests passed.');
