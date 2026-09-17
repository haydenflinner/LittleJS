/**
 * Run all unit tests for box2d eval-world port modules.
 * Usage (from LittleJS/examples/box2d): node tests/run-all.js
 * From repo root: node LittleJS/examples/box2d/tests/run-all.js
 *
 * Requires Node 18+ (ES modules). No npm install needed.
 */

const modules = [
    './objectRegistry.test.js',
    './collisionSystem.test.js',
    './mouseRecorderSystem.test.js',
    './musicTiming.test.js',
    './saveLoadSystem.test.js',
    './persistTypes.test.js',
    './persistPolicy.test.js',
    './segmentation.test.js',
    './hwMatchMode.test.js',
    './hwAutocorrect.test.js',
    './nand2tetris.test.js',
    './mimasChips.test.js',
    './placeLayoutLint.test.js',
    './worldBackup.test.js'
];

let failed = 0;
for (const mod of modules) {
    try {
        await import(mod);
    } catch (e) {
        console.error(mod, 'failed:', e.message);
        if (e.stack) console.error(e.stack);
        failed++;
    }
}
if (failed > 0) {
    process.exit(1);
}
console.log('All test modules passed.');
