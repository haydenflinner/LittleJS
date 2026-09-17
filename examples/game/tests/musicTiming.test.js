/**
 * Tests for musicTiming.js
 * Run with: node tests/musicTiming.test.js  (from examples/box2d/)
 */

import assert from 'assert';
import { musicTiming } from '../musicTiming.js';

console.log('musicTiming tests...');

// ── update advances time ──────────────────────────────────────────────────────
musicTiming.reset();
musicTiming.setBarDuration(4);
musicTiming.update(1);
assert(Math.abs(musicTiming.getTotalTime() - 1) < 1e-9, 'totalTime after update(1)');
assert(Math.abs(musicTiming.getCurrentBarTime() - 1) < 1e-9, 'currentBarTime after update(1)');
assert.strictEqual(musicTiming.getBarNumber(), 0, 'barNumber stays 0 before wrap');
console.log('  update advances time: ok');

// ── bar wraps at barDuration ──────────────────────────────────────────────────
musicTiming.reset();
musicTiming.setBarDuration(4);
musicTiming.update(4.016);
assert.strictEqual(musicTiming.getBarNumber(), 1, 'barNumber increments at wrap');
assert(Math.abs(musicTiming.getCurrentBarTime() - 0.016) < 1e-9, 'currentBarTime is overflow after wrap');
assert(Math.abs(musicTiming.getTotalTime() - 4.016) < 1e-9, 'totalTime keeps accumulating');
console.log('  bar wraps at barDuration: ok');

// ── multiple bars ─────────────────────────────────────────────────────────────
musicTiming.reset();
musicTiming.setBarDuration(2);
musicTiming.update(7.1); // 3 full 2s bars + 1.1s overflow
assert.strictEqual(musicTiming.getBarNumber(), 3);
assert(Math.abs(musicTiming.getCurrentBarTime() - 1.1) < 1e-9);
console.log('  multiple bars: ok');

// ── setBarDuration preserves totalTime, recomputes bar/time ──────────────────
musicTiming.reset();
musicTiming.setBarDuration(4);
musicTiming.update(3);
// Now: totalTime=3, barNumber=0, currentBarTime=3
musicTiming.setBarDuration(8);
assert(Math.abs(musicTiming.getTotalTime() - 3) < 1e-9, 'totalTime unchanged after setBarDuration');
assert.strictEqual(musicTiming.getBarNumber(), 0, 'barNumber recomputed (still bar 0 at t=3 with 8s bars)');
assert(Math.abs(musicTiming.getCurrentBarTime() - 3) < 1e-9, 'currentBarTime recomputed');
console.log('  setBarDuration preserves totalTime: ok');

// ── setState overrides all fields ─────────────────────────────────────────────
musicTiming.reset();
musicTiming.setBarDuration(4);
musicTiming.setState({ barNumber: 5, currentBarTime: 2.5, totalTime: 22.5 });
assert.strictEqual(musicTiming.getBarNumber(), 5);
assert(Math.abs(musicTiming.getCurrentBarTime() - 2.5) < 1e-9);
assert(Math.abs(musicTiming.getTotalTime() - 22.5) < 1e-9);
console.log('  setState overrides all fields: ok');

// ── bar extension math (hold-at-bar-end) ─────────────────────────────────────
// Simulate: prevBar=0, oldDur=4, bar wraps to 1, mouse held → extend to 8s.
musicTiming.reset();
musicTiming.setBarDuration(4);
musicTiming.update(4.016); // barNumber=1, currentBarTime=0.016, totalTime=4.016
const prevBar = 0;
const oldDur = 4;
const newDur = 8;
const curBarTimeAfterWrap = musicTiming.getCurrentBarTime(); // ~0.016
const newTotalTime = prevBar * newDur + oldDur + curBarTimeAfterWrap;
musicTiming.setState({ barNumber: prevBar, currentBarTime: oldDur + curBarTimeAfterWrap, totalTime: newTotalTime });
musicTiming.setBarDuration(newDur);
assert.strictEqual(musicTiming.getBarNumber(), 0, 'bar extension: barNumber stays at prevBar=0');
assert(Math.abs(musicTiming.getCurrentBarTime() - (oldDur + curBarTimeAfterWrap)) < 1e-9,
    `bar extension: currentBarTime should be ${oldDur} + epsilon`);
assert(Math.abs(musicTiming.getBarDuration() - 8) < 1e-9, 'bar extension: barDuration doubled');
// Extended bar should still end at 8s (barNumber increments at t=8.016)
musicTiming.update(8.016 - musicTiming.getTotalTime()); // advance to just past 8s mark
assert.strictEqual(musicTiming.getBarNumber(), 1, 'bar extension: bar ends at new doubled boundary');
console.log('  bar extension math: ok');

// ── minBarDuration ────────────────────────────────────────────────────────────
musicTiming.reset();
assert.strictEqual(musicTiming.getMinBarDuration(), 4, 'default minBarDuration is 4');
musicTiming.setMinBarDuration(8);
assert.strictEqual(musicTiming.getMinBarDuration(), 8);
musicTiming.setMinBarDuration(-1); // invalid, should be ignored
assert.strictEqual(musicTiming.getMinBarDuration(), 8, 'invalid setMinBarDuration ignored');
musicTiming.setMinBarDuration(4); // restore default
console.log('  minBarDuration: ok');

// ── computeAutoBarDuration ────────────────────────────────────────────────────
musicTiming.setMinBarDuration(4);

// No recordings → returns minBarDuration
assert.strictEqual(musicTiming.computeAutoBarDuration([], 4), 4, 'no recordings → min');
assert.strictEqual(musicTiming.computeAutoBarDuration(null, 4), 4, 'null recordings → min');

// Recordings fit inside min → returns min
const shortRec = [{ timeline: { offset: 0, scale: 1 }, mouseEvents: [{ timestamp: 2.5, isReleased: true }], spawnEvents: [] }];
assert.strictEqual(musicTiming.computeAutoBarDuration(shortRec, 4), 4, 'recording shorter than min → min');

// Recording longer than min → returns its length
const longRec = [{ timeline: { offset: 0, scale: 1 }, mouseEvents: [{ timestamp: 5.5, isReleased: true }], spawnEvents: [] }];
assert(Math.abs(musicTiming.computeAutoBarDuration(longRec, 4) - 5.5) < 1e-9, 'recording longer than min → its length');

// Spawn event extends beyond mouse events
const spawnExtends = [{
    timeline: { offset: 0, scale: 1 },
    mouseEvents: [{ timestamp: 2 }],
    spawnEvents: [{ timestamp: 6.5 }]
}];
assert(Math.abs(musicTiming.computeAutoBarDuration(spawnExtends, 4) - 6.5) < 1e-9, 'spawn event at 6.5s extends bar');

// Recording with offset
const offsetRec = [{
    timeline: { offset: 1, scale: 1 },
    mouseEvents: [{ timestamp: 3.5 }],
    spawnEvents: []
}];
// end time = offset(1) + lastTs(3.5) = 4.5
assert(Math.abs(musicTiming.computeAutoBarDuration(offsetRec, 4) - 4.5) < 1e-9, 'offset + lastTs = 4.5');

// Multiple recordings: uses the latest end
const multiRec = [
    { timeline: { offset: 0, scale: 1 }, mouseEvents: [{ timestamp: 3 }], spawnEvents: [] },
    { timeline: { offset: 0, scale: 1 }, mouseEvents: [{ timestamp: 2 }], spawnEvents: [{ timestamp: 5.2 }] }
];
assert(Math.abs(musicTiming.computeAutoBarDuration(multiRec, 4) - 5.2) < 1e-9, 'multiple recordings: max end time');

console.log('  computeAutoBarDuration: ok');

console.log('musicTiming: all tests passed.\n');
