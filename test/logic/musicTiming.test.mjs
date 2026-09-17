// musicTiming's clock is driven entirely by dt fed into update(dt) — no real AudioContext or
// wall clock involved — so bar math can be exercised at any speed, e.g. simulating hours of
// looping in a tight loop, without waiting in real time.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { musicTiming as mt } from '../../examples/game/musicTiming.js';

beforeEach(() => { mt.reset(); mt.setMinBarDuration(4); mt.setBarDuration(4); });

test('update() accumulates totalTime and rolls bar boundaries', () => {
    mt.update(1);
    mt.update(1);
    assert.equal(mt.getTotalTime(), 2);
    assert.equal(mt.getBarNumber(), 0);
    mt.update(2.5); // crosses the 4s bar boundary
    assert.equal(mt.getBarNumber(), 1);
    assert.ok(Math.abs(mt.getCurrentBarTime() - 0.5) < 1e-9);
});

test('update() can roll multiple bar boundaries in one call', () => {
    mt.update(10.25); // 2 full bars (8s) + 2.25s into bar 3
    assert.equal(mt.getBarNumber(), 2);
    assert.ok(Math.abs(mt.getCurrentBarTime() - 2.25) < 1e-9);
});

test('simulating 1000 bars is fast (fixed-timestep, no real time elapses)', () => {
    const dt = 1 / 60;
    const stepsPerBar = Math.round(4 / dt);
    const t0 = performance.now();
    for (let bar = 0; bar < 1000; bar++) {
        for (let s = 0; s < stepsPerBar; s++) mt.update(dt);
    }
    const elapsedMs = performance.now() - t0;
    // 240,000 additions of 1/60 accumulate ordinary float drift, so allow +/-1 bar rather than
    // asserting exact equality — the point of this test is speed, not sub-frame precision.
    assert.ok(Math.abs(mt.getBarNumber() - 1000) <= 1, `expected ~1000 bars, got ${mt.getBarNumber()}`);
    assert.ok(elapsedMs < 1000, `expected well under 1s of real time, took ${elapsedMs}ms`);
});

test('setBarDuration recomputes bar/phase from barOrigin without jumping totalTime', () => {
    mt.update(6); // bar 1, 2s in, at 4s/bar
    const totalBefore = mt.getTotalTime();
    mt.setBarDuration(2); // shrink to 2s bars
    assert.equal(mt.getTotalTime(), totalBefore); // totalTime itself never jumps
    assert.equal(mt.getBarNumber(), 3); // floor(6/2)
    assert.ok(Math.abs(mt.getCurrentBarTime() - 0) < 1e-9);
});

test('setBarOrigin re-anchors phase to a recording start without changing totalTime', () => {
    mt.update(9); // totalTime = 9, bar 2 (4s bars), 1s into bar
    mt.setBarOrigin(5); // pretend a recording started at totalTime=5
    assert.equal(mt.getTotalTime(), 9);
    assert.equal(mt.getBarNumber(), 1); // floor((9-5)/4)
    assert.ok(Math.abs(mt.getCurrentBarTime() - 0) < 1e-9);
});

test('computeAutoBarDuration is a pure function of recordings, clamped to the floor', () => {
    assert.equal(mt.computeAutoBarDuration([]), 4); // empty -> floor
    const recs = [
        { timeline: { offset: 0 }, mouseEvents: [{ timestamp: 3 }], spawnEvents: [] },
        { timeline: { offset: 2 }, mouseEvents: [], spawnEvents: [{ timestamp: 10 }] }, // ends at 12
    ];
    assert.equal(mt.computeAutoBarDuration(recs), 12);
    assert.equal(mt.computeAutoBarDuration(recs, 20), 20); // floor wins when higher than content
    // must not mutate any timing state
    assert.equal(mt.getBarDuration(), 4);
});

test('getState/setState round-trips the full clock, e.g. after a save/load', () => {
    mt.update(13.5);
    mt.setBarOrigin(1);
    const snap = mt.getState();
    mt.reset();
    assert.equal(mt.getTotalTime(), 0);
    mt.setState(snap);
    assert.deepEqual(mt.getState(), snap);
});
