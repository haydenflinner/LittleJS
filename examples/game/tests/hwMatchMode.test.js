import assert from 'node:assert';
import {
    allowDigitMode,
    allowLetterMode,
    fuseAllowed,
    glyphChar,
    isDigitGlyph,
    isHashGlyph,
    recognizeWordGlyphs,
    stripNumberSigil,
} from '../hwMatchMode.js';

console.log('hwMatchMode tests...');

assert.ok(isDigitGlyph('1') && !isDigitGlyph('l') && !isDigitGlyph('11'));
assert.ok(isHashGlyph('#') && isHashGlyph('hash') && !isHashGlyph('H'));
assert.ok(allowLetterMode('l') && allowLetterMode('+') && allowLetterMode('#') && !allowLetterMode('1'));
assert.ok(allowDigitMode('1') && allowDigitMode('-') && !allowDigitMode('l') && !allowDigitMode('#'));
assert.strictEqual(glyphChar('hash'), '#');
assert.strictEqual(stripNumberSigil('#42'), '42');
assert.strictEqual(stripNumberSigil('gate'), 'gate');
console.log('  glyph classes: ok');

const qDigitWins = [
    { Name: '1', Distance: 0.1, Score: 0.9 },
    { Name: 'l', Distance: 0.2, Score: 0.8 },
];
assert.strictEqual(fuseAllowed(qDigitWins, [], 0, allowLetterMode), 'l');
assert.strictEqual(fuseAllowed(qDigitWins, [], 0, allowDigitMode), '1');
console.log('  letter mode skips digits: ok');

const names = recognizeWordGlyphs(['a', 'b', 'c'], (cluster, allow) => {
    if (cluster === 'a') {
        assert.ok(allow('l') && !allow('1'));
        return 'hash';
    }
    assert.ok(allow('1') && !allow('l'));
    return cluster === 'b' ? '4' : '2';
});
assert.deepStrictEqual(names, ['hash', '4', '2']);
assert.strictEqual(names.map(glyphChar).join(''), '#42');
console.log('  # switches rest of word to digits: ok');

const noHash = recognizeWordGlyphs(['x', 'y'], (cluster, allow) => {
    assert.ok(!allow('5'));
    return cluster === 'x' ? 'g' : 'o';
});
assert.deepStrictEqual(noHash, ['g', 'o']);
console.log('  no # stays letters: ok');

console.log('All hwMatchMode tests passed.');
