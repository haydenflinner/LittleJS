/**
 * Handwrite match signalling: digits are off unless the word starts with #.
 * T9-style disambiguation can layer on later; this only gates the candidate set.
 */

import { fuseRecognizerResults } from './qdollar-recognizer/trajectoryRecognizer.js';

export function isDigitGlyph(name) {
    return typeof name === 'string' && name.length === 1 && name >= '0' && name <= '9';
}

export function isLetterGlyph(name) {
    return typeof name === 'string' && name.length === 1 && /[A-Za-z]/.test(name);
}

export function isHashGlyph(name) {
    if (typeof name !== 'string' || !name) return false;
    const n = name.toLowerCase();
    return name === '#' || n === 'hash' || n === 'number-sign' || n === 'numbersign' || n === 'sharp';
}

export function isQuoteGlyph(name) {
    if (typeof name !== 'string' || !name) return false;
    const n = name.toLowerCase();
    return name === '"' || name === '“' || name === '”' || name === '〃'
        || n === 'quote' || n === 'quotemark' || n === 'doublequote' || n === 'ditto';
}

/** Default: not writing a number — skip digit templates (1 vs l, 0 vs O, …). */
export function allowLetterMode(name) {
    if (!name || name === 'No match.') return false;
    return !isDigitGlyph(name);
}

/** After # — digits and sign/decimal marks only. */
export function allowDigitMode(name) {
    if (!name || name === 'No match.') return false;
    if (isDigitGlyph(name)) return true;
    const n = name.toLowerCase();
    return name === '-' || name === '+' || name === '.'
        || n === 'minus' || n === 'plus' || n === 'dot' || n === 'period';
}

export function fuseAllowed(qTop, trajTop, trajDistinctAllowed, allow) {
    const q = (qTop || []).filter(m => allow(m?.Name));
    const t = (trajTop || []).filter(m => allow(m?.Name));
    return fuseRecognizerResults(q, t, trajDistinctAllowed);
}

export function glyphChar(name) {
    if (!name) return '';
    if (isHashGlyph(name)) return '#';
    if (isQuoteGlyph(name)) return '"';
    return name;
}

/** `#42` → `42` for spawn; Calibrate can keep the sigil in the overlay. */
export function stripNumberSigil(text) {
    const s = (text || '').trim();
    return s.startsWith('#') ? s.slice(1) : s;
}

/**
 * Recognize clusters left-to-right; first `#` switches the rest of the word to digits.
 * @param {object[]} wordClusters
 * @param {(cluster: object, allow: (name: string) => boolean) => string|null} recognizeOne
 * @returns {Array<string|null>}
 */
export function recognizeWordGlyphs(wordClusters, recognizeOne) {
    let digitMode = false;
    const names = [];
    for (let i = 0; i < wordClusters.length; i++) {
        const allow = digitMode ? allowDigitMode : allowLetterMode;
        const name = recognizeOne(wordClusters[i], allow);
        names.push(name);
        if (i === 0 && isHashGlyph(name)) digitMode = true;
    }
    return names;
}
