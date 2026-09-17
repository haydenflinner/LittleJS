/**
 * Tests for objectRegistry.js
 * Run with: node tests/objectRegistry.test.js
 * (from repo root: node LittleJS/examples/box2d/tests/objectRegistry.test.js)
 */

import assert from 'assert';
import { objectRegistry } from '../objectRegistry.js';

function makeWorld() {
    return {
        anchoredObjects: [],
        physicsObjects: [],
        ghostObjects: [],
        walls: []
    };
}

console.log('objectRegistry tests...');

const gameArea = { x: 0, y: 0, width: 800, height: 600 };

// ensureCommonFields
const gw1 = makeWorld();
objectRegistry.ensureCommonFields(gw1, gameArea);
assert.strictEqual(gw1.barSeconds, 0);
assert.strictEqual(gw1.gameArea, gameArea);
assert(Array.isArray(gw1.anchoredObjects));
assert(Array.isArray(gw1.physicsObjects));
assert(Array.isArray(gw1.magnets));
assert(Array.isArray(gw1.ghostObjects));
assert(Array.isArray(gw1.walls));
console.log('  ensureCommonFields: ok');

// addObjectToAppropriateCollection
const gw2 = makeWorld();
objectRegistry.ensureCommonFields(gw2, gameArea);

const valueObj = { type: 'value', value: 42 };
objectRegistry.addObjectToAppropriateCollection(valueObj, gw2);
assert.strictEqual(gw2.physicsObjects.length, 1);
assert.strictEqual(gw2.physicsObjects[0], valueObj);

const stackObj = { type: 'stack', anchored: true };
objectRegistry.addObjectToAppropriateCollection(stackObj, gw2);
assert.strictEqual(gw2.anchoredObjects.length, 1);
assert.strictEqual(gw2.anchoredObjects[0], stackObj);

const ghostObj = { type: 'value', ghost: true };
objectRegistry.addObjectToAppropriateCollection(ghostObj, gw2);
assert.strictEqual(gw2.ghostObjects.length, 1);

const wallObj = { type: 'prism' };
objectRegistry.addObjectToAppropriateCollection(wallObj, gw2);
assert.strictEqual(gw2.walls.length, 1);
console.log('  addObjectToAppropriateCollection: ok');

// getAllRenderableObjects
const all = objectRegistry.getAllRenderableObjects(gw2);
assert(all.includes(valueObj));
assert(all.includes(stackObj));
assert(all.includes(ghostObj));
assert(all.includes(wallObj));
assert.strictEqual(all.length, 4);
console.log('  getAllRenderableObjects: ok');

// getAllInteractiveObjects (anchored + physics only)
const interactive = objectRegistry.getAllInteractiveObjects(gw2);
assert(interactive.includes(valueObj));
assert(interactive.includes(stackObj));
assert(!interactive.includes(ghostObj));
assert(!interactive.includes(wallObj));
assert.strictEqual(interactive.length, 2); // value + stack (anchored)
console.log('  getAllInteractiveObjects: ok');

// getMagnets: physics object with magneticStrength is tracked
const magnetObj = { type: 'magnet', magneticStrength: 1 };
objectRegistry.addObjectToAppropriateCollection(magnetObj, gw2);
assert(objectRegistry.getMagnets(gw2).includes(magnetObj));
assert.strictEqual(objectRegistry.getMagnets(gw2).length, 1);
objectRegistry.removeObjectFromCollections(magnetObj, gw2);
assert.strictEqual(objectRegistry.getMagnets(gw2).length, 0);
console.log('  getMagnets (add/remove): ok');

// removeObjectFromCollections
objectRegistry.removeObjectFromCollections(valueObj, gw2);
assert.strictEqual(gw2.physicsObjects.length, 0);
assert(!objectRegistry.getAllRenderableObjects(gw2).includes(valueObj));
console.log('  removeObjectFromCollections: ok');

console.log('objectRegistry: all tests passed.\n');
