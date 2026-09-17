'use strict';

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { classifyWorldObjectType } from '../persistPolicy.js';

console.log('persistTypes classification tests...');

const gameDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = ['logicalObjects.js', 'evalWorld.js', 'waterWheel.js', 'saveLoadSystem.js'];
const types = new Set();
for (const file of files) {
    const src = fs.readFileSync(path.join(gameDir, file), 'utf8');
    for (const m of src.matchAll(/(?:this|obj|anchor|wheel)\.type\s*=\s*'([^']+)'/g)) types.add(m[1]);
}

assert.ok(types.has('image'), 'expected image constructor type');
assert.ok(types.has('spring-anchor'), 'expected spring-anchor ephemeral type');
assert.strictEqual(classifyWorldObjectType('spring-anchor'), 'ephemeral');
assert.strictEqual(classifyWorldObjectType('image'), 'world');
assert.strictEqual(classifyWorldObjectType('brand-new-gadget'), 'unclassified');

for (const t of types) {
    assert.notEqual(
        classifyWorldObjectType(t),
        'unclassified',
        `${t} is a live object type with no persist classification — add serialize/deserialize or EPHEMERAL_OBJECT_TYPES`
    );
}

console.log(`  classified ${types.size} constructor types: ok`);
console.log('persistTypes: all tests passed.\n');
