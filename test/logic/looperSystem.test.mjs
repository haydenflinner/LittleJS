// Pure state-machine tests for the looper pedal system — no browser, no Box2D, no audio.
// looperSystem.js imports clean in plain Node, so these run in milliseconds via `node --test`.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { looperSystem as looper } from '../../examples/game/looperSystem.js';

beforeEach(() => looper.init());

test('tapping an empty pedal starts recording immediately (no arm/wait step)', () => {
    const [p0] = looper.getPedals();
    const updated = looper.tapPedal(p0.id);
    assert.equal(updated.state, 'recording');
    assert.equal(updated.hue, looper.LOOPER_HUES[0]);
});

test('occupying a pedal appends a fresh trailing empty pedal', () => {
    const [p0] = looper.getPedals();
    looper.tapPedal(p0.id);
    const pedals = looper.getPedals();
    assert.equal(pedals.length, 2);
    assert.equal(pedals[1].state, 'empty');
});

test('recording -> playing -> muted -> playing lifecycle', () => {
    const [p0] = looper.getPedals();
    looper.tapPedal(p0.id); // -> recording
    let p = looper.tapPedal(p0.id); // -> playing
    assert.equal(p.state, 'playing');
    p = looper.tapPedal(p0.id); // -> muted
    assert.equal(p.state, 'muted');
    p = looper.tapPedal(p0.id); // -> playing
    assert.equal(p.state, 'playing');
});

test('cannot start a second pedal while one is already recording', () => {
    const p0 = looper.getPedals()[0];
    looper.tapPedal(p0.id); // p0 -> recording, trailing empty appended
    const secondEmpty = looper.getPedals()[1];
    const rejected = looper.tapPedal(secondEmpty.id);
    assert.equal(rejected, null);
    assert.equal(looper.getPedals()[1].state, 'empty');
});

test('isRecordingActive / getRecordingPedal reflect the live pedal', () => {
    assert.equal(looper.isRecordingActive(), false);
    assert.equal(looper.getRecordingPedal(), null);
    const [p0] = looper.getPedals();
    looper.tapPedal(p0.id);
    assert.equal(looper.isRecordingActive(), true);
    assert.equal(looper.getRecordingPedal().id, p0.id);
});

test('deletePedal (hold) clears the pedal and prunes extra trailing empties', () => {
    const [p0] = looper.getPedals();
    looper.tapPedal(p0.id); // recording
    looper.tapPedal(p0.id); // playing
    const before = looper.getPedals().length;
    const result = looper.deletePedal(p0.id);
    assert.deepEqual(result, { recordingIndex: null, wasActive: false });
    assert.equal(looper.getPedals()[0].state, 'empty');
    // pruned back down, never grows unboundedly with empties
    assert.ok(looper.getPedals().length <= before);
});

test('deleting the pedal that is actively recording reclaims its hue slot', () => {
    const [p0] = looper.getPedals();
    looper.tapPedal(p0.id); // recording, _nextHueIndex advances to 1
    const result = looper.deletePedal(p0.id);
    assert.equal(result.wasActive, true);
    // next tap should reuse hue index 0, proving the hue counter was rolled back
    const p1 = looper.getPedals()[0];
    const retapped = looper.tapPedal(p1.id);
    assert.equal(retapped.hue, looper.LOOPER_HUES[0]);
});

test('addPlayingPedal inserts before the trailing empty and respects the 16-pedal cap', () => {
    const added = looper.addPlayingPedal(0.5, 3);
    assert.equal(added.state, 'playing');
    assert.equal(added.recordingIndex, 3);
    const pedals = looper.getPedals();
    assert.equal(pedals[pedals.length - 1].state, 'empty'); // trailing empty preserved

    for (let i = 0; i < 20; i++) looper.addPlayingPedal(0.1, i); // hammer past MAX_PEDALS
    // The cap is on *occupied* pedals; one extra trailing empty is allowed on top of that.
    const occupied = looper.getPedals().filter(p => p.state !== 'empty');
    assert.ok(occupied.length <= 16, `expected <=16 occupied pedals, got ${occupied.length}`);
    assert.ok(looper.getPedals().length <= 17, `expected <=17 total pedals, got ${looper.getPedals().length}`);
});

test('getMutedRecordingIndices only reports muted pedals with a recording', () => {
    const p0 = looper.getPedals()[0];
    looper.tapPedal(p0.id); // recording
    looper.tapPedal(p0.id); // playing
    looper.setRecordingIndex(p0.id, 7);
    looper.tapPedal(p0.id); // muted
    assert.deepEqual(looper.getMutedRecordingIndices(), [7]);
});

test('serialize/deserialize round-trips full state, including hue/id counters', () => {
    const p0 = looper.getPedals()[0];
    looper.tapPedal(p0.id);
    looper.tapPedal(p0.id);
    looper.setRecordingIndex(p0.id, 2);
    const snapshot = looper.serialize();

    looper.init(); // simulate a fresh session
    looper.deserialize(snapshot);
    assert.deepEqual(looper.getPedals(), snapshot.pedals);

    // counters must also survive, or a post-load tap would reuse an id/hue already in use
    const freshEmpty = looper.getPedals().find(p => p.state === 'empty');
    const tapped = looper.tapPedal(freshEmpty.id);
    assert.equal(tapped.hue, looper.LOOPER_HUES[snapshot.nextHueIndex % looper.LOOPER_HUES.length]);
});

test('deserialize falls back to init() on missing/malformed data', () => {
    looper.deserialize(null);
    assert.equal(looper.getPedals().length, 1);
    assert.equal(looper.getPedals()[0].state, 'empty');
});
