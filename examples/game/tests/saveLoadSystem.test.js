'use strict';

// Minimal browser-ish globals so LittleJS (and modules that import it) can load in Node.
if (typeof globalThis.window === 'undefined') {
    globalThis.window = {};
}
if (typeof globalThis.document === 'undefined') {
    globalThis.document = {};
}
if (typeof globalThis.performance === 'undefined') {
    globalThis.performance = { now: () => Date.now() };
}
if (typeof globalThis.AudioContext === 'undefined') {
    globalThis.AudioContext = class AudioContext {
        constructor() {}
        suspend() { return Promise.resolve(); }
        resume() { return Promise.resolve(); }
        createGain() { return { connect: () => {}, gain: { value: 1 } }; }
        createBufferSource() { return { connect: () => {}, start: () => {}, stop: () => {} }; }
        createOscillator() { return { connect: () => {}, start: () => {}, stop: () => {}, frequency: { value: 440 } }; }
        createAnalyser() { return { fftSize: 2048, getByteFrequencyData: () => {} }; }
        get destination() { return { connect: () => {} }; }
        get sampleRate() { return 44100; }
        get currentTime() { return 0; }
    };
}

import assert from 'assert';

console.log('saveLoadSystem snapshot tests...');

function makeEmptyGameWorld(objectRegistry) {
    const gameWorld = {};
    const gameArea = { x: 0, y: 0, width: 40, height: 20 };
    objectRegistry.ensureCommonFields(gameWorld, gameArea);
    return gameWorld;
}

(async () => {
    // Dynamic imports so our globals exist before littlejs.esm.js runs.
    const { mouseRecorderSystem } = await import('../mouseRecorderSystem.js');
    const { objectRegistry } = await import('../objectRegistry.js');
    const { buildSnapshot, applySnapshot, serializeSprings, removePersistedDynamicObjectsForBarCheckpoint, serializeGameWorld } = await import('../saveLoadSystem.js');

    // Empty world (no Box2D objects — we don't init the engine in Node).
    const gameWorld = makeEmptyGameWorld(objectRegistry);

    // Recordings: two bars with strokes + spawns (use literal positions).
    mouseRecorderSystem.resetState();

    // Bar 0
    mouseRecorderSystem.recordMouseEvent(1, 2, 0.01, true, false, 0);
    mouseRecorderSystem.recordMouseEvent(2, 3, 0.01, false, false, 0.01);
    mouseRecorderSystem.recordMouseEvent(3, 4, 0.01, false, true, 0.02);
    mouseRecorderSystem.recordSpawnEvent(5, 5, 'out', null, 0.5);
    mouseRecorderSystem.startNewBar();

    // Bar 1
    mouseRecorderSystem.recordMouseEvent(10, 20, 0.01, true, false, 0);
    mouseRecorderSystem.recordMouseEvent(11, 21, 0.01, false, true, 0.01);
    mouseRecorderSystem.recordSpawnEvent(10, 5, 'in', null, 0.25);
    mouseRecorderSystem.startNewBar();

    const recordingsState = mouseRecorderSystem.getSerializableState();
    const context = { gameWorld, gameArea: gameWorld.gameArea };

    const snapshot = buildSnapshot(context, recordingsState, {
        barNumber: 0,
        currentBarTime: 0,
        totalTime: 0,
        barDuration: 16
    });

    assert.strictEqual(snapshot.version, 1);
    assert(snapshot.recordings != null);
    assert(Array.isArray(snapshot.objects));
    assert(Array.isArray(snapshot.springs));
    assert.strictEqual(snapshot.objects.length, 0);
    assert.strictEqual(snapshot.time.barDuration, 16);

    // Apply snapshot into a fresh world
    const newWorld = makeEmptyGameWorld(objectRegistry);
    mouseRecorderSystem.resetState();

    const fakeMusicTiming = {
        lastState: null,
        lastBarDuration: null,
        setState(s) { this.lastState = s; },
        setBarDuration(s) { this.lastBarDuration = s; }
    };

    applySnapshot(
        { gameWorld: newWorld, gameArea: newWorld.gameArea },
        snapshot,
        {
            musicTiming: fakeMusicTiming,
            mouseRecorderSystem,
            beforeClearObjects: () => {},
            restoreSprings: () => {}
        }
    );

    const stateAfter = mouseRecorderSystem.getState();

    // Recordings round-trip
    assert.strictEqual(stateAfter.allRecordings.length, 2);
    assert.strictEqual(stateAfter.allRecordings[0].mouseEvents.length, 3);
    assert.strictEqual(stateAfter.allRecordings[1].mouseEvents.length, 2);
    assert.strictEqual(stateAfter.allRecordings[0].spawnEvents.length, 1);
    assert.strictEqual(stateAfter.allRecordings[1].spawnEvents.length, 1);

    // Replay cursors initialized
    assert.strictEqual(stateAfter.replayPositions.length, 2);
    assert.strictEqual(stateAfter.replayCursors.length, 2);
    assert(stateAfter.isReplaying);

    // Bar duration restored from snapshot
    assert.strictEqual(fakeMusicTiming.lastBarDuration, 16);

    // World still empty (we didn't serialize any objects)
    const created = objectRegistry.getAllRenderableObjects(newWorld);
    assert.strictEqual(created.length, 0);

    // preserveMusicTiming + skipRecordings: replace world only; leave clock and recordings untouched
    fakeMusicTiming.lastState = { barNumber: 7, currentBarTime: 0.5, totalTime: 30 };
    fakeMusicTiming.lastBarDuration = 99;
    const recLenBefore = mouseRecorderSystem.getState().allRecordings.length;
    const ctxNew = { gameWorld: newWorld, gameArea: newWorld.gameArea };
    const snapWorldOnly = buildSnapshot(ctxNew, { currentEvents: [], allRecordings: [], spawnEvents: [] }, {
        barNumber: 0,
        currentBarTime: 0,
        totalTime: 0,
        barDuration: 4
    });
    applySnapshot(
        { gameWorld: newWorld, gameArea: newWorld.gameArea },
        snapWorldOnly,
        {
            musicTiming: fakeMusicTiming,
            mouseRecorderSystem,
            beforeClearObjects: () => {},
            restoreSprings: () => {},
            preserveMusicTiming: true,
            skipRecordings: true
        }
    );
    assert.deepStrictEqual(fakeMusicTiming.lastState, { barNumber: 7, currentBarTime: 0.5, totalTime: 30 });
    assert.strictEqual(fakeMusicTiming.lastBarDuration, 99);
    assert.strictEqual(mouseRecorderSystem.getState().allRecordings.length, recLenBefore);

    console.log('  buildSnapshot/applySnapshot round-trip (recordings): ok');

    // ── spring serialization with mock joints ──────────────────────────────────
    // serializeSprings works on plain objects with the right shape — no real Box2D needed.
    const makeObj = (id) => ({ _id: id }); // stand-in for a Box2dObject
    const objA = makeObj('A');
    const objB = makeObj('B');
    const objC = makeObj('C'); // anchor (not in objectRefs — should serialize as index -1)

    const mockJoint1 = {
        getObjectA() { return objA; },
        getObjectB() { return objB; },
        getAnchorA() { return { x: 1, y: 2 }; },
        getAnchorB() { return { x: 3, y: 4 }; },
        getLength() { return 2.5; }
    };
    // Spring from objA to a static anchor (objC not in objectRefs → index -1)
    const mockJoint2 = {
        getObjectA() { return objA; },
        getObjectB() { return objC; },
        getAnchorA() { return { x: 0, y: 0 }; },
        getAnchorB() { return { x: 5, y: 6 }; },
        getLength() { return 1.0; }
    };
    // Spring whose joint throws (stale/destroyed body) — should be skipped gracefully
    const badJoint = {
        getObjectA() { throw new Error('body destroyed'); },
        getObjectB() { return objB; },
        getAnchorA() { return { x: 0, y: 0 }; },
        getAnchorB() { return { x: 0, y: 0 }; }
    };

    const mockGameWorld = {
        springs: [
            { joint: mockJoint1 },
            { joint: mockJoint2 },
            { joint: badJoint },        // should be skipped
            { joint: null },            // no joint — should be skipped
        ]
    };
    const objectRefs = [objA, objB]; // objC intentionally absent (acts as untracked anchor)

    const springsData = serializeSprings(mockGameWorld, objectRefs);

    // Only the two valid springs serialize; bad + null are skipped
    assert.strictEqual(springsData.length, 2, 'two valid springs serialized');

    // Spring 1: A(0) → B(1) with length 2.5
    assert.strictEqual(springsData[0].indexA, 0, 's1 indexA');
    assert.strictEqual(springsData[0].indexB, 1, 's1 indexB');
    assert(Math.abs(springsData[0].worldAnchorA.x - 1) < 1e-9, 's1 anchorA.x');
    assert(Math.abs(springsData[0].worldAnchorA.y - 2) < 1e-9, 's1 anchorA.y');
    assert(Math.abs(springsData[0].worldAnchorB.x - 3) < 1e-9, 's1 anchorB.x');
    assert(Math.abs(springsData[0].worldAnchorB.y - 4) < 1e-9, 's1 anchorB.y');
    assert(Math.abs(springsData[0].length - 2.5) < 1e-9, 's1 length');

    // Spring 2: A(0) → static anchor (index -1) with length 1.0
    assert.strictEqual(springsData[1].indexA, 0, 's2 indexA');
    assert.strictEqual(springsData[1].indexB, -1, 's2 indexB (untracked anchor → -1)');
    assert(Math.abs(springsData[1].worldAnchorB.x - 5) < 1e-9, 's2 anchorB.x');
    assert(Math.abs(springsData[1].worldAnchorB.y - 6) < 1e-9, 's2 anchorB.y');
    assert(Math.abs(springsData[1].length - 1.0) < 1e-9, 's2 length');

    // JSON round-trip: springsData itself preserves data
    const snap2rt = JSON.parse(JSON.stringify({ springs: springsData }));
    assert.strictEqual(snap2rt.springs.length, 2);
    assert.strictEqual(snap2rt.springs[0].indexA, 0);
    assert.strictEqual(snap2rt.springs[1].indexB, -1);
    assert(Math.abs(snap2rt.springs[0].length - 2.5) < 1e-9, 'spring length survives JSON round-trip');

    // buildSnapshot with empty world (no objects registered) → springs with untracked objects get indexA/B = -1
    // This is correct behaviour: anchor-at-world-position will be recreated on restore.
    const recState2 = mouseRecorderSystem.getSerializableState();
    const gw2 = makeEmptyGameWorld(objectRegistry);
    gw2.springs = mockGameWorld.springs;
    const snap2 = buildSnapshot({ gameWorld: gw2 }, recState2, { barDuration: 4 });
    assert.strictEqual(snap2.springs.length, 2, 'springs survive buildSnapshot');
    // Both indices are -1 because objects aren't in the registry
    assert.strictEqual(snap2.springs[0].indexA, -1, 'unregistered objA → -1');
    assert.strictEqual(snap2.springs[0].indexB, -1, 'unregistered objB → -1');
    assert.strictEqual(snap2.springs[1].indexB, -1);
    console.log('  spring serialization (mock joints, bad-joint safety, round-trip): ok');

    // applySnapshot calls restoreSprings with correct springsData and createdObjects
    let restoreCalledWith = null;
    applySnapshot(
        { gameWorld: makeEmptyGameWorld(objectRegistry), gameArea: {} },
        snap2,
        {
            musicTiming: { setState() {}, setBarDuration() {} },
            mouseRecorderSystem,
            beforeClearObjects: () => {},
            restoreSprings: (gw, data, created) => { restoreCalledWith = { data, created }; },
            skipRecordings: true
        }
    );
    assert(restoreCalledWith !== null, 'restoreSprings was called');
    assert.strictEqual(restoreCalledWith.data.length, 2, 'restoreSprings received 2 entries');
    // snap2 was built from an empty world so all indices are -1 (correct for static anchors)
    assert.strictEqual(restoreCalledWith.data[0].indexA, -1);
    assert.strictEqual(restoreCalledWith.data[1].indexB, -1);
    // Anchor positions are preserved
    assert(Math.abs(restoreCalledWith.data[0].worldAnchorA.x - 1) < 1e-9, 'anchorA.x preserved');
    assert(Math.abs(restoreCalledWith.data[0].worldAnchorB.x - 3) < 1e-9, 'anchorB.x preserved');
    console.log('  applySnapshot calls restoreSprings with correct data: ok');

    // Restore's beforeRemove re-enters getAllRenderableObjects (shared buffer).
    // Iterating that buffer in place used to skip every other body and leave ghosts.
    const gwChk = makeEmptyGameWorld(objectRegistry);
    const names = ['plusFib', 'fibList', 'plusDec', 'nList', 'minus', 'gate', 'catcher', 'out'];
    for (const name of names) {
        objectRegistry.addObjectToAppropriateCollection({
            type: 'list',
            name,
            destroyed: false,
            destroy() { this.destroyed = true; },
        }, gwChk);
    }
    removePersistedDynamicObjectsForBarCheckpoint(gwChk, () => {
        objectRegistry.getAllRenderableObjects(gwChk);
    });
    assert.strictEqual(gwChk.physicsObjects.length, 0, 'checkpoint restore must remove every dynamic body');
    console.log('  checkpoint restore does not skip bodies when beforeRemove re-queries: ok');

    const gwOmit = makeEmptyGameWorld(objectRegistry);
    objectRegistry.addObjectToAppropriateCollection({
        type: 'brand-new-gadget',
        destroyed: false,
        pos: { x: 3, y: 4 },
        destroy() { this.destroyed = true; },
    }, gwOmit);
    const packed = serializeGameWorld(gwOmit);
    assert.strictEqual(packed.objectEntries.length, 0, 'unclassified types must not be written as objects');
    assert.strictEqual(packed.persistOmissions.length, 1);
    assert.strictEqual(packed.persistOmissions[0].type, 'brand-new-gadget');
    const omitSnap = buildSnapshot({ gameWorld: gwOmit, gameArea: {} }, null, null);
    assert.strictEqual(omitSnap.persistOmissions[0].type, 'brand-new-gadget');
    console.log('  unclassified live types are persist omissions, not silent drops: ok');

    console.log('saveLoadSystem: all tests passed.\n');
})().catch((e) => {
    console.error('saveLoadSystem snapshot tests FAILED:', e);
    process.exitCode = 1;
});
