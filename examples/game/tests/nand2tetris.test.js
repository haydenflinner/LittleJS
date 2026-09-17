/**
 * Project 01 nand2tetris chips — NAND-only composition.
 * Run: node tests/nand2tetris.test.js
 */
import assert from 'assert';
import {
    nand, Not, And, Or, Xor, Mux, DMux,
    Not16, And16, Or16, Mux16, Or8Way,
    Mux4Way16, Mux8Way16, DMux4Way, DMux8Way,
    evalChip, CHIP_SPECS, CHIP_TRUTH, toBits, fromBitsInt,
    ensureNand2TetrisPlaces, NAND2TETRIS_TAG, DEMO_PLACE_NAME,
    NAND2TETRIS_LAYOUT_VERSION,
    momentsFromRecordings, resolvePlaceScanShots, PLACE_SCAN_MOMENTS,
    chipPlaceInputRows, placeValueEquals,
} from '../nand2tetris.js';
import { coalesceEvents, capEvents } from '../nandScanEvents.js';
import { lintPlaceLayout } from '../placeLayoutLint.js';
import { MAX_PEDALS } from '../looperSystem.js';

console.log('nand2tetris tests...');

for (const [name, rows] of Object.entries(CHIP_TRUTH)) {
    for (const row of rows) {
        const inputs = { ...row };
        const expected = {};
        if ('out' in row) {
            expected.out = row.out;
            delete inputs.out;
        }
        if (name === 'DMux') {
            expected.a = row.a;
            expected.b = row.b;
            delete inputs.a;
            delete inputs.b;
        }
        const got = evalChip(name, inputs);
        for (const [k, v] of Object.entries(expected)) {
            assert.strictEqual(got[k], v, `${name} ${JSON.stringify(row)} → ${k}=${got[k]} want ${v}`);
        }
    }
}
console.log('  1-bit truth tables: ok');

assert.strictEqual(nand(1, 1), 0);
assert.strictEqual(nand(true, true), 0);
assert.strictEqual(nand(65535, 65535), 0);
assert.strictEqual(And(65535, 43690), 43690);
assert.strictEqual(Not(0), 1);
assert.strictEqual(Not(65535), 0);
console.log('  wide integer nand/And/Not: ok');
assert.deepStrictEqual(Not([0, 1, 1, 0]), [1, 0, 0, 1]);
console.log('  nand/Not arrays + booleans: ok');

assert.strictEqual(Not16(0), 65535);
assert.strictEqual(Not16(65535), 0);
assert.strictEqual(And16(65535, 43690), 43690); // 0xFFFF & 0xAAAA
assert.strictEqual(Or16(0, 1), 1);
assert.strictEqual(Mux16(0, 65535, 0), 0);
assert.strictEqual(Mux16(0, 65535, 1), 65535);
assert.deepStrictEqual(Not16([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).slice(0, 4), [1, 1, 1, 1]);
console.log('  16-bit Not/And/Or/Mux: ok');

assert.strictEqual(Or8Way(0), 0);
assert.strictEqual(Or8Way(1), 1);
assert.strictEqual(Or8Way(128), 1);
assert.strictEqual(Or8Way(255), 1);
console.log('  Or8Way: ok');

assert.strictEqual(Mux4Way16(1, 2, 4, 8, 0), 1);
assert.strictEqual(Mux4Way16(1, 2, 4, 8, 1), 2);
assert.strictEqual(Mux4Way16(1, 2, 4, 8, 2), 4);
assert.strictEqual(Mux4Way16(1, 2, 4, 8, 3), 8);
assert.strictEqual(Mux4Way16(1, 2, 4, 8, [0, 1]), 4); // sel[0]=0, sel[1]=1 → 2
console.log('  Mux4Way16: ok');

assert.strictEqual(Mux8Way16(1, 2, 4, 8, 16, 32, 64, 128, 0), 1);
assert.strictEqual(Mux8Way16(1, 2, 4, 8, 16, 32, 64, 128, 7), 128);
assert.strictEqual(Mux8Way16(1, 2, 4, 8, 16, 32, 64, 128, [1, 1, 0]), 8); // sel=011b = 3
console.log('  Mux8Way16: ok');

assert.deepStrictEqual(DMux4Way(1, 0), { a: 1, b: 0, c: 0, d: 0 });
assert.deepStrictEqual(DMux4Way(1, 1), { a: 0, b: 1, c: 0, d: 0 });
assert.deepStrictEqual(DMux4Way(1, 2), { a: 0, b: 0, c: 1, d: 0 });
assert.deepStrictEqual(DMux4Way(1, 3), { a: 0, b: 0, c: 0, d: 1 });
console.log('  DMux4Way: ok');

assert.deepStrictEqual(DMux8Way(1, 0), { a: 1, b: 0, c: 0, d: 0, e: 0, f: 0, g: 0, h: 0 });
assert.deepStrictEqual(DMux8Way(1, 5), { a: 0, b: 0, c: 0, d: 0, e: 0, f: 1, g: 0, h: 0 });
assert.deepStrictEqual(DMux8Way(1, 7), { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: 0, h: 1 });
console.log('  DMux8Way: ok');

assert.strictEqual(fromBitsInt(toBits(43690, 16)), 43690);
console.log('  toBits/fromBitsInt round-trip: ok');

let n = 0;
const world = { version: 2, levels: [] };
const { ids, changed } = ensureNand2TetrisPlaces(world, () => `id-${n++}`);
assert.ok(changed);
assert.strictEqual(world.levels.length, CHIP_SPECS.length + 1);
for (const spec of CHIP_SPECS) {
    const level = world.levels.find(l => l.name === spec.name);
    assert.ok(level, spec.name);
    assert.strictEqual(level.tag, NAND2TETRIS_TAG);
    assert.strictEqual(level.interface.chip, spec.name);
    assert.deepStrictEqual(level.interface.inPorts, spec.inPorts);
    assert.deepStrictEqual(level.interface.outPorts, spec.outPorts);
    assert.ok(level.snapshot.objects.some(o => o.type === 'in'), `${spec.name} has in-port`);
    assert.ok(level.snapshot.objects.some(o => o.type === 'out'), `${spec.name} has out-port`);
    for (const [k, v] of Object.entries(level.interface.demo)) {
        assert.strictEqual(typeof v, 'string', `${spec.name} demo.${k} is a string (editor splits on commas)`);
    }
    for (const obj of level.snapshot.objects) {
        assert.ok(!obj.color, `${spec.name} ${obj.type} omits color so constructor fills apply`);
    }
    const recs = level.snapshot.recordings?.allRecordings || [];
    const lint = lintPlaceLayout(level.snapshot.objects, recs, { strokes: false });
    assert.ok(lint.ok, `${spec.name} port clearance: ${JSON.stringify(lint.hits)}`);
    assert.ok(recs.length > 0, `${spec.name} has looper recordings`);
    assert.ok(recs.every(r => r.mouseEvents?.length), `${spec.name} recs have strokes`);
    const playing = (level.snapshot.looperState?.pedals || []).filter(p => p.state === 'playing');
    assert.strictEqual(playing.length, recs.length, `${spec.name} pedal per rec`);
    assert.ok(playing.length <= MAX_PEDALS, `${spec.name} stays under ${MAX_PEDALS} pedals`);
    assert.strictEqual(ids[spec.name], level.id);
}
const nandLevel = world.levels.find(l => l.name === 'Nand');
assert.strictEqual(nandLevel.snapshot.recordings.allRecordings.length, 4);
assert.ok(nandLevel.snapshot.objects.filter((o) => o.type === 'gate').length >= 2);
assert.ok(nandLevel.snapshot.objects.filter((o) => o.type === 'gate').every((o) => o.chute), 'Nand gates chute into pockets');
assert.ok(nandLevel.snapshot.objects.filter((o) => o.type === 'drawn-wall').length >= 8, 'Nand has funnel walls');
assert.ok(nandLevel.snapshot.objects.filter((o) => o.type === 'list').length >= 2, 'Nand keep pockets are lists');
assert.ok(!nandLevel.snapshot.objects.some(o => o.type === 'function' && o.label === 'nand'));
{
    function recSpan(r) {
        const ts = (r.mouseEvents || []).map((e) => e.timestamp ?? 0);
        return { t0: Math.min(...ts), t1: Math.max(...ts), nSpawn: (r.spawnEvents || []).length };
    }
    const orRecs = world.levels.find((l) => l.name === 'Or').snapshot.recordings.allRecordings;
    assert.strictEqual(orRecs.length, 2, 'Or two first-column hands, last arriver continues');
    const spawns = orRecs.flatMap((r) => r.spawnEvents || []).map((e) => e.timestamp ?? 0).sort((a, b) => a - b);
    assert.ok(spawns.length >= 3, 'Or Not→nand a, Not→nand b, nand→out');
    assert.ok(spawns[spawns.length - 1] >= spawns[1] + 0.3,
        'Or nand-out grab waits until both nand inputs are seated');
    assert.ok(orRecs.every((r) => recSpan(r).t0 < 1), 'Or both hands start in the first column');
}
{
    const muxLevel = world.levels.find((l) => l.name === 'Mux');
    assert.ok(muxLevel.snapshot.objects.filter((o) => o.type === 'gate').length >= 2, 'Mux is two transistors');
    assert.ok(muxLevel.snapshot.objects.some((o) => o.type === 'gate' && o.invert), 'Mux second transistor is inverted');
    assert.ok(muxLevel.snapshot.objects.filter((o) => o.type === 'drawn-wall').length >= 8, 'Mux has funnel walls');
    assert.ok(muxLevel.snapshot.objects.filter((o) => o.type === 'list').length >= 2, 'Mux keep pockets are lists');
    assert.ok(muxLevel.snapshot.recordings.allRecordings.some((r) =>
        Object.values(r.pressTools || {}).includes('copy-grab')),
        'Mux copies sel onto the second gate dir');
    const notTools = world.levels.find((l) => l.name === 'Not').snapshot.recordings.allRecordings
        .flatMap((r) => Object.values(r.pressTools || {}));
    assert.ok(notTools.includes('copy-grab'), 'Not dittos in onto nand.b with copy-grab');
    const xorRecs = world.levels.find((l) => l.name === 'Xor').snapshot.recordings.allRecordings;
    assert.ok(xorRecs.some((r) => {
        const minX = Math.min(...(r.mouseEvents || []).map((e) => e.x));
        return minX < 4.5 && Object.values(r.pressTools || {}).includes('copy-grab');
    }), 'Xor second a/b copies detour left of the in-column');
}
assert.strictEqual(chipPlaceInputRows('Or').length, 4);
assert.ok(placeValueEquals([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 65535));
const and16 = world.levels.find(l => l.name === 'And16');
assert.ok(and16.snapshot.objects.some(o => o.type === 'module' && o.moduleDef.name === 'And'), 'And16 is composed of And');
assert.ok(!and16.snapshot.objects.some(o => o.label === 'And16'));
const aIn = and16.snapshot.objects.find(o => o.type === 'in' && o.paramName === 'a');
const bIn = and16.snapshot.objects.find(o => o.type === 'in' && o.paramName === 'b');
assert.ok(aIn.pos.y > bIn.pos.y, 'in-port a is above b');
const mux4 = world.levels.find(l => l.name === 'Mux4Way16');
{
    const b0 = mux4.snapshot.objects.filter((o) => o.label === 'bit0');
    assert.strictEqual(b0.length, 2);
    assert.strictEqual(new Set(b0.map((o) => o.pos.x)).size, 1,
        'Mux4Way16 bit0s sit in one vertical column');
    assert.ok(Math.abs(b0[0].pos.y - b0[1].pos.y) >= 2.0,
        'Mux4Way16 bit0s are spaced taller than a body');
}
const mux8 = world.levels.find(l => l.name === 'Mux8Way16');
assert.strictEqual(mux8.snapshot.objects.filter(o => o.type === 'module' && o.moduleDef.name === 'Mux16').length, 7);
{
    const b0 = mux8.snapshot.objects.filter((o) => o.label === 'bit0');
    assert.strictEqual(b0.length, 4);
    assert.strictEqual(new Set(b0.map((o) => o.pos.x)).size, 1,
        'Mux8Way16 bit0s sit in one vertical column, not a horizontal row');
    const ys = b0.map((o) => o.pos.y).sort((a, b) => b - a);
    for (let i = 1; i < ys.length; i++) {
        assert.ok(ys[i - 1] - ys[i] >= 2.0, 'Mux8Way16 bit0s are spaced taller than a body');
    }
}
    const or8 = world.levels.find(l => l.name === 'Or8Way');
    assert.ok(or8.snapshot.objects.filter(o => o.type === 'function' && String(o.label).startsWith('bit')).length >= 8);
    assert.ok(or8.snapshot.objects.filter(o => o.type === 'module' && o.moduleDef.name === 'Or').length >= 7);
    assert.ok(Math.max(...or8.snapshot.objects.filter(o => String(o.label).startsWith('bit')).map(o => o.pos.y)) < 22,
        'Or8Way bitOps stay below the ceiling');
    const or8Recs = or8.snapshot.recordings.allRecordings;
    assert.ok(or8Recs.length >= 8, `Or8Way row-wise hands, got ${or8Recs.length}`);
    const or8Fan = or8Recs.filter((r) => {
        const ev = r.mouseEvents || [];
        const minX = Math.min(...ev.map((e) => e.x));
        const tools = Object.values(r.pressTools || {});
        return minX < 4.5 && tools.includes('copy-grab');
    });
    assert.ok(or8Fan.length >= 1, 'Or8Way later in-copies detour left of the in-column');
    const or8Early = or8Recs.filter((r) => {
        const t0 = Math.min(...(r.mouseEvents || []).map((e) => e.timestamp ?? 0));
        return t0 < 2;
    });
    assert.ok(or8Early.length >= 3, 'Or8Way several first-column hands start without waiting on later columns');
const demo = world.levels.find(l => l.name === DEMO_PLACE_NAME);
assert.ok(demo);
assert.ok(demo.snapshot.objects.filter(o => o.type === 'module').length >= CHIP_SPECS.length);
const again = ensureNand2TetrisPlaces(world, () => `id-${n++}`);
assert.strictEqual(again.changed, false);

const stale = {
    version: 2,
    levels: [{
        id: 'stale-or16',
        name: 'Or16',
        tag: NAND2TETRIS_TAG,
        nandLayoutVersion: 1,
        snapshot: { version: 1, objects: [{ type: 'in', color: { r: 1, g: 1, b: 1, a: 1 } }], springs: [] },
        interface: { chip: 'Or16', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 0, b: 1 } },
        createdAt: 0,
        updatedAt: 0,
        thumbnail: null,
    }],
};
const refreshed = ensureNand2TetrisPlaces(stale, () => `id-${n++}`);
assert.ok(refreshed.changed);
const or16 = stale.levels.find(l => l.name === 'Or16');
assert.strictEqual(or16.nandLayoutVersion, NAND2TETRIS_LAYOUT_VERSION);
assert.strictEqual(typeof or16.interface.demo.a, 'string');
assert.ok(!or16.snapshot.objects.some(o => o.color));
console.log('  ensureNand2TetrisPlaces: ok');

{
    const recs = [
        { mouseEvents: [{ timestamp: 0.4 }, { timestamp: 2.4 }], spawnEvents: [{ timestamp: 1.7 }] },
        { mouseEvents: [{ timestamp: 0.35 }, { timestamp: 3.1 }] },
    ];
    const m = momentsFromRecordings(recs);
    assert.strictEqual(m.begin, 0.35);
    assert.ok(Math.abs(m.mid - (0.35 + (3.1 - 0.35) * 0.45)) < 1e-9);
    assert.ok(Math.abs(m.returning - 3.55) < 1e-9);
    const shots = resolvePlaceScanShots('Nand', recs);
    assert.deepStrictEqual(shots.map(s => s.label), PLACE_SCAN_MOMENTS);
    assert.strictEqual(shots[0].t, 0.35);
}
console.log('  place scan moments: ok');

{
    const coalesced = coalesceEvents([
        { kind: 'entered-param', t: 1, x: 0, y: 0 },
        { kind: 'entered-param', t: 1.05, x: 0.4, y: 0.2 },
        { kind: 'entered-param', t: 2, x: 8, y: 0 },
    ]);
    assert.strictEqual(coalesced.length, 2);
    const many = [];
    for (let i = 0; i < 20; i++) many.push({ kind: 'out-ready', t: i, x: i, y: 0, label: 'r' });
    many.unshift({ kind: 'overview', t: 0, x: 0, y: 0 });
    many.push({ kind: 'out-received', t: 21, x: 1, y: 1 });
    many.push({ kind: 'floor', t: 22, x: 2, y: 0 });
    const capped = capEvents(many, 5);
    assert.strictEqual(capped.length, 5);
    assert.ok(capped.some(e => e.kind === 'overview'));
    assert.ok(capped.some(e => e.kind === 'out-received'));
    assert.ok(capped.some(e => e.kind === 'floor'));
}
console.log('  place scan event cap: ok');

console.log('nand2tetris tests passed.');
