/**
 * Tests for handwriting character/word segmentation.
 * Run with: node tests/segmentation.test.js
 */

import assert from 'assert';
import {
    HW_GAP,
    HW_WORD_GAP,
    segmentStrokes,
    segmentWords,
    looksLikeTriangle,
    letterSplitGuide,
} from '../segmentation.js';

console.log('segmentation tests...');

function stroke(x0, y0, x1, y1) {
    return { pts: [{ x: x0, y: y0 }, { x: x1, y: y1 }] };
}

function boxStroke(x, y, w = 10, h = 16) {
    return {
        pts: [
            { x, y },
            { x: x + w, y },
            { x: x + w, y: y + h },
            { x, y: y + h },
        ],
    };
}

// Nearby letters (gap < HW_WORD_GAP, >= HW_GAP) are two characters, one word
{
    const a = boxStroke(0, 0);
    const b = boxStroke(10 + HW_GAP, 0); // exactly HW_GAP → new character
    const clusters = segmentStrokes([a, b]);
    assert.strictEqual(clusters.length, 2, 'HW_GAP splits characters');
    const words = segmentWords(clusters);
    assert.strictEqual(words.length, 1, 'letter-sized gap stays one word');
    console.log('  letter gap is one word: ok');
}

// A space-sized px gap starts a second word
{
    const a = boxStroke(0, 0);
    const b = boxStroke(10 + HW_WORD_GAP, 0);
    const clusters = segmentStrokes([a, b]);
    assert.strictEqual(clusters.length, 2);
    const words = segmentWords(clusters);
    assert.strictEqual(words.length, 2, 'HW_WORD_GAP px starts a new word');
    console.log('  word gap is two words: ok');
}

// Three letters then a space then two more → two words
{
    const pitch = 10 + HW_GAP + 4; // character boxes with a px gap, still one word
    const letters = [
        boxStroke(0, 0),
        boxStroke(pitch, 0),
        boxStroke(pitch * 2, 0),
        boxStroke(pitch * 2 + 10 + HW_WORD_GAP, 0),
        boxStroke(pitch * 2 + 10 + HW_WORD_GAP + pitch, 0),
    ];
    const clusters = segmentStrokes(letters);
    assert.strictEqual(clusters.length, 5, `expected 5 character clusters, got ${clusters.length}`);
    const words = segmentWords(clusters);
    assert.strictEqual(words.length, 2);
    assert.strictEqual(words[0].length, 3);
    assert.strictEqual(words[1].length, 2);
    console.log('  `gate` then space then `+`: ok');
}

// Closed triangle ink is a prism candidate
{
    const tri = {
        pts: [
            { x: 40, y: 10 },
            { x: 70, y: 60 },
            { x: 10, y: 60 },
            { x: 40, y: 10 },
        ],
    };
    assert.strictEqual(looksLikeTriangle([tri]), true, 'closed triangle');
    console.log('  looksLikeTriangle closed: ok');
}

// Open V is not a triangle
{
    const vee = {
        pts: [
            { x: 10, y: 10 },
            { x: 40, y: 60 },
            { x: 70, y: 10 },
        ],
    };
    assert.strictEqual(looksLikeTriangle([vee]), false, 'open V is not closed');
    console.log('  looksLikeTriangle rejects open V: ok');
}

assert.ok(HW_WORD_GAP > HW_GAP, 'word gap is wider than character gap');

// Same layout at 3× pixel size still splits the same way (game framebuffer vs test canvas)
{
    const mul = 3;
    const scaleBox = (x, y) => boxStroke(x * mul, y * mul, 10 * mul, 16 * mul);
    const letters = [
        scaleBox(0, 0),
        scaleBox(10 + HW_GAP + 4, 0),
        scaleBox((10 + HW_GAP + 4) * 2, 0),
        scaleBox((10 + HW_GAP + 4) * 2 + 10 + HW_WORD_GAP, 0),
        scaleBox((10 + HW_GAP + 4) * 2 + 10 + HW_WORD_GAP + (10 + HW_GAP + 4), 0),
    ];
    const clusters = segmentStrokes(letters);
    assert.strictEqual(clusters.length, 5, `3× ink: expected 5 clusters, got ${clusters.length}`);
    const words = segmentWords(clusters);
    assert.strictEqual(words.length, 2, '3× ink: two words');
    console.log('  scale-invariant word split: ok');
}

{
    const a = boxStroke(0, 0);
    const g = letterSplitGuide([a]);
    assert.ok(g, 'guide exists');
    assert.ok(g.x > 10, 'guide sits past the letter');
    assert.strictEqual(segmentStrokes([a, boxStroke(g.x, 0)]).length, 2, 'stroke starting on the guide is a new letter');
    assert.strictEqual(segmentStrokes([a, boxStroke(g.x + 4, 0)]).length, 2, 'stroke starting right of the guide is a new letter');
    console.log('  letter-split guide: ok');
}

console.log('All segmentation tests passed.');
