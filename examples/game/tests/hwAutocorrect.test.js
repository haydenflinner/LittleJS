import assert from 'node:assert';
import {
    autocorrectReserved,
    joinQuotedPhrase,
    unwrapQuoted,
    weightedLevenshtein,
    isDittoInk,
} from '../hwAutocorrect.js';

const VOCAB = ['eval', 'prism', 'gate', 'copy', 'list', 'magnet', 'in', 'out', 'module', '+', '=', 'or', 'not', 'nand', 'true', 'false'];

console.log('hwAutocorrect tests...');

assert.strictEqual(autocorrectReserved('ga+a', VOCAB), 'gate');
assert.strictEqual(autocorrectReserved('gote', VOCAB), 'gate');
assert.strictEqual(autocorrectReserved('+', VOCAB), '+');
assert.strictEqual(autocorrectReserved('gate', VOCAB), 'gate');
assert.strictEqual(autocorrectReserved('42', VOCAB), null);
assert.ok(weightedLevenshtein('ga+a', 'gate') < weightedLevenshtein('ga+a', 'list'));
console.log('  ga+a → gate: ok');

assert.ok(isDittoInk('"'));
assert.ok(isDittoInk('""'));
assert.ok(isDittoInk('〃'));
assert.ok(isDittoInk('`"'));
assert.ok(isDittoInk("'"));
assert.ok(!isDittoInk('"hello"'));
assert.ok(!isDittoInk('gate'));
assert.deepStrictEqual(unwrapQuoted('"this is a string"'), { quoted: true, text: 'this is a string' });
assert.deepStrictEqual(unwrapQuoted('gate'), { quoted: false, text: 'gate' });
assert.strictEqual(joinQuotedPhrase(['"this', 'is', 'a', 'string"']), '"this is a string"');
assert.strictEqual(joinQuotedPhrase(['gate', 'list']), null);
assert.strictEqual(unwrapQuoted('"ga+a"').text, 'ga+a');
console.log('  quotes skip-or-keep: ok');

console.log('All hwAutocorrect tests passed.');
