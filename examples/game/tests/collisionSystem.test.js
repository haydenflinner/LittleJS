/**
 * Tests for collisionSystem.js
 * Run with: node tests/collisionSystem.test.js
 */

import assert from 'assert';
import { collisionSystem } from '../collisionSystem.js';

const w = {}; // mock world context

// Track removed objects (mock removeObject) and eval result spawns
const removed = [];
const evalResultSpawns = [];
collisionSystem.setRemoveObjectFn((_w, obj) => { removed.push(obj); });
collisionSystem.setEvalResultSpawnFn((pos, result, gameWorld) => { evalResultSpawns.push({ pos, result, gameWorld }); });
collisionSystem.setBarNumberFn(() => 1);

function resetRemoved() {
    removed.length = 0;
}

console.log('collisionSystem tests...');

// value + function: value absorbed into nearest in-port; auto-eval when all inputs filled
resetRemoved();
evalResultSpawns.length = 0;
const func = {
    type: 'function', params: ['x'],
    inQueues: { x: null }, outQueues: { out: [] },
    jsFuncName: 'Math.sqrt',
    x: 0, y: 0, pos: { x: 0, y: 0 },
    pushIn(port, val) {
        if (!(port in this.inQueues) || this.inQueues[port] !== null) return false;
        this.inQueues[port] = val; return true;
    },
    nearestInPort() { return 'x'; },
    _portLayout() { return { outSlots: [{ name: 'out', pos: { x: 1, y: 0 } }] }; },
};
const value = { type: 'value', value: 4, x: 0, y: 0, pos: { x: 0, y: 0 }, body: {} };
w.gameWorld = {};
collisionSystem.handleContact(w, value, func);
collisionSystem.flushPendingModuleAbsorbs();
collisionSystem.flushPendingRemovals();
collisionSystem.flushPendingEvalResultSpawns();
assert.strictEqual(func.inQueues.x, null, 'inQueues reset after eval');
assert.strictEqual(removed.length, 1);
assert.strictEqual(removed[0], value);
assert.strictEqual(evalResultSpawns.length, 1);
assert.strictEqual(evalResultSpawns[0].result, 2);
console.log('  function+value auto-eval: ok');

// stack + value: push and remove value
resetRemoved();
const stack = { type: 'stack', storedValues: [], x: 0, y: 0 };
const value2 = { type: 'value', value: 'hello', x: 0, y: 0 };
collisionSystem.handleContact(w, stack, value2);
collisionSystem.flushPendingRemovals();
assert.strictEqual(stack.storedValues.length, 1);
assert.strictEqual(stack.storedValues[0], 'hello');
assert.strictEqual(removed.length, 1);
assert.strictEqual(removed[0], value2);
console.log('  stack+value: ok');

// two values: bounce (lastTouchedBar set)
resetRemoved();
const v1 = { type: 'value', x: 0, y: 0, vx: 10, vy: 0 };
const v2 = { type: 'value', x: 5, y: 0, vx: -5, vy: 0 };
collisionSystem.handleContact(w, v1, v2);
collisionSystem.flushPendingRemovals();
assert.strictEqual(v1.lastTouchedBar, 1);
assert.strictEqual(v2.lastTouchedBar, 1);
assert.strictEqual(removed.length, 0);
console.log('  value+value bounce: ok');

// ghost skipped
resetRemoved();
const ghost = { type: 'value', ghost: true, x: 0, y: 0 };
const v4 = { type: 'value', x: 0, y: 0 };
collisionSystem.handleContact(w, ghost, v4);
collisionSystem.flushPendingRemovals();
assert.strictEqual(removed.length, 0);
console.log('  ghost skipped: ok');

// gate dir-port latches mode; fall-through uses latched sign, not the value's truthiness
resetRemoved();
const gate = {
    type: 'gate',
    pos: { x: 0, y: 0 },
    size: { x: 2.4, y: 1.8 },
    modeSign: 1,
    modeValue: undefined,
    inQueues: { dir: null },
    latchDir(value) {
        this.modeValue = value;
        this.modeSign = value ? 1 : -1;
        this.inQueues.dir = value;
    },
    isControlHit(worldPos) { return worldPos.x < -0.8; },
};
const control = { type: 'value', value: 0, pos: { x: -1.2, y: 0 }, body: {} };
w.gameWorld = {};
collisionSystem.handleContact(w, control, gate);
collisionSystem.flushPendingGateControlAbsorbs();
assert.strictEqual(gate.modeSign, -1, 'falsy control latches push-left');
assert.strictEqual(removed.length, 1);
assert.strictEqual(removed[0], control);

resetRemoved();
let applied = null;
const falling = {
    type: 'value',
    value: 3,
    pos: { x: 0, y: 0 },
    body: {},
    getLinearVelocity() { return { x: 0, y: -5 }; },
    setLinearVelocity(v) { applied = { x: v.x, y: v.y }; },
};
collisionSystem.handleContact(w, falling, gate);
assert.ok(!applied, 'overlap fall-through is tickGates, not beginContact');
collisionSystem.tickGates({
    ...w,
    gameWorld: { physicsObjects: [gate, falling] },
    prismParams: { prismBoostStrength: 1 },
});
assert.ok(applied, 'tickGates applies thrust');
assert.ok(applied.x < 0, 'latched left mode sends a truthy 3 left');
assert.strictEqual(removed.length, 0, 'fall-through is not absorbed as control');
applied = null;
collisionSystem.tickGates({
    ...w,
    gameWorld: { physicsObjects: [gate, falling] },
    prismParams: { prismBoostStrength: 1 },
});
assert.strictEqual(applied, null, 'each transistor fires once per token');
applied = null;
const chuteGate = { ...gate, chute: true, modeSign: 1 };
const chuteTok = {
    type: 'value',
    value: 0,
    pos: { x: 0, y: 0 },
    body: {},
    getLinearVelocity() { return { x: 0, y: -1 }; },
    setLinearVelocity(v) { applied = { x: v.x, y: v.y }; },
};
collisionSystem.tickGates({
    ...w,
    gameWorld: { physicsObjects: [chuteGate, chuteTok] },
    prismParams: { prismBoostStrength: 1 },
});
assert.ok(applied.x > 0 && applied.y < 0, 'chute gates shove sideways and down into pockets');
let fires = 0;
const linger = {
    type: 'value',
    value: 0,
    pos: { x: 0, y: 0 },
    body: { id: 'linger' },
    getLinearVelocity() { return { x: 0, y: -2 }; },
    setLinearVelocity() { fires += 1; },
};
const lingerGate = { ...gate, body: { id: 'g-linger' }, chute: true, modeSign: 1 };
for (let i = 0; i < 20; i++) {
    collisionSystem.tickGates({
        ...w,
        gameWorld: { physicsObjects: [lingerGate, linger] },
        prismParams: { prismBoostStrength: 1 },
    });
}
assert.strictEqual(fires, 1, 'a token overlapping a gate gets one impulse, not one per frame');
console.log('  gate latch + one-shot fall-through: ok');

resetRemoved();
const inv = {
    type: 'gate',
    pos: { x: 0, y: 0 },
    size: { x: 2.4, y: 1.8 },
    invert: true,
    modeSign: 1,
    modeValue: undefined,
    inQueues: { dir: null },
    latchDir(value) {
        this.modeValue = value;
        this.inQueues.dir = value;
        const right = this.invert ? !value : !!value;
        this.modeSign = right ? 1 : -1;
    },
    isControlHit(worldPos) { return worldPos.x < -0.8; },
};
const hi = { type: 'value', value: 1, pos: { x: -1.2, y: 0 }, body: {} };
collisionSystem.handleContact(w, hi, inv);
collisionSystem.flushPendingGateControlAbsorbs();
assert.strictEqual(inv.modeSign, -1, 'inverted gate: truthy control pushes left');
console.log('  inverted gate latch: ok');

console.log('collisionSystem: all tests passed.\n');
