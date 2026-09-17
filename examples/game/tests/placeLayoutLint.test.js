/**
 * Port-clearance lint.
 * Run: node tests/placeLayoutLint.test.js
 */
import assert from 'assert';
import {
    lintPlaceLayout,
} from '../placeLayoutLint.js';
import { ensureNand2TetrisPlaces, CHIP_SPECS } from '../nand2tetris.js';

function bitSnap(x, y, n = 0) {
    return {
        type: 'function',
        pos: { x, y },
        size: { x: 2.7, y: 1.4 },
        params: ['in'],
        label: `bit${n}`,
    };
}

{
    const row = [bitSnap(8.0, 2.4), bitSnap(10.7, 2.4)];
    const r = lintPlaceLayout(row, [], { strokes: false });
    assert.strictEqual(r.ok, false, 'horizontal bit0s must fail');
    assert.ok(r.hits.some((h) => h.kind === 'bit-row'), JSON.stringify(r.hits));
    assert.ok(r.hits.some((h) => h.kind === 'out-in-scrape'), JSON.stringify(r.hits));
    console.log('  horizontal bit0 row: flagged');
}

{
    const col = [bitSnap(9.5, 9.0), bitSnap(9.5, 6.8), bitSnap(9.5, 4.6), bitSnap(9.5, 2.4)];
    const r = lintPlaceLayout(col, [], { strokes: false });
    assert.ok(r.ok, `vertical bit0s should pass: ${JSON.stringify(r.hits)}`);
    console.log('  vertical bit0 column: ok');
}

{
    const world = { version: 2, levels: [] };
    let n = 0;
    ensureNand2TetrisPlaces(world, () => `id-${n++}`);
    const fails = [];
    for (const spec of CHIP_SPECS) {
        const level = world.levels.find((l) => l.name === spec.name);
        const recs = level.snapshot.recordings?.allRecordings || [];
        const r = lintPlaceLayout(level.snapshot.objects, recs, { strokes: false });
        if (!r.ok) fails.push({ name: spec.name, hits: r.hits });
    }
    assert.deepStrictEqual(fails, [], JSON.stringify(fails, null, 2));
    console.log('  generated chip snapshots (ports): ok');
}

console.log('placeLayoutLint tests passed.');
