import assert from 'assert';
import { cloneWorldStrippingThumbnails, isSnapshotDocument, isWorldDocument } from '../worldBackup.js';

console.log('worldBackup tests...');

const world = {
    version: 2,
    levels: [
        { id: 'a', name: 'A', thumbnail: 'data:image/png;base64,xxxx', snapshot: { objects: [] } },
    ],
};
assert.strictEqual(isWorldDocument(world), true);
assert.strictEqual(isSnapshotDocument(world), false);
assert.strictEqual(isSnapshotDocument({ version: 1, objects: [], springs: [] }), true);

const lean = cloneWorldStrippingThumbnails(world);
assert.strictEqual(lean.levels[0].thumbnail, null);
assert.strictEqual(world.levels[0].thumbnail.startsWith('data:'), true);

console.log('worldBackup tests passed.');
