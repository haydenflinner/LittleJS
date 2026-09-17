'use strict';

import assert from 'assert';
import { collectBarRecordPersistFields } from '../persistPolicy.js';

console.log('persistPolicy bar-record tests...');

const { fields, omissions } = collectBarRecordPersistFields({
    mouseEvents: [{ x: 1 }],
    spawnEvents: [],
    volume: 0.2,
    surprise: { wet: 0.5 },
    muted: true,
    getPhase: () => 0,
    weirdHook: () => 0,
});
assert.strictEqual(fields.volume, 0.2);
assert.deepStrictEqual(fields.surprise, { wet: 0.5 });
assert.strictEqual(fields.muted, true);
assert.strictEqual(fields.mouseEvents, undefined);
assert.ok(omissions.some((o) => o.key === 'weirdHook'));

console.log('  persist-by-default recording fields: ok');
console.log('persistPolicy: all tests passed.\n');
