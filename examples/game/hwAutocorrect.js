/**
 * Map noisy handwriting to reserved palette/operator names.
 * Double-quoted ink is a literal string and is not autocorrected.
 */

const CONFUSABLES = [
    ['t', '+'], ['t', '7'], ['t', 'f'],
    ['l', 'i'], ['l', '|'], ['l', '/'],
    ['o', 'c'], ['e', 'c'],
    ['s', 'z'], ['u', 'v'],
    ['g', 'q'], ['n', 'h'], ['m', 'n'],
    ['a', 'o'], ['a', 'e'],
];

function substCost(a, b) {
    if (a === b) return 0;
    const x = a.toLowerCase(), y = b.toLowerCase();
    if (x === y) return 0;
    for (const [p, q] of CONFUSABLES) {
        if ((p === x && q === y) || (q === x && p === y)) return 0.35;
    }
    return 1;
}

export function weightedLevenshtein(a, b) {
    const s = [...(a || '')], t = [...(b || '')];
    const n = s.length, m = t.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 0; i <= n; i++) dp[i][0] = i;
    for (let j = 0; j <= m; j++) dp[0][j] = j;
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= m; j++) {
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + substCost(s[i - 1], t[j - 1]),
            );
        }
    }
    return dp[n][m];
}

function maxEdit(len) {
    if (len <= 1) return 0;
    if (len === 2) return 0.4;
    if (len === 3) return 1;
    return Math.min(2, len * 0.4);
}

export function isQuoteChar(ch) {
    return ch === '"' || ch === '“' || ch === '”' || ch === '〃';
}

/** A lone ditto / quotes with nothing inside → copy operator, not a string. */
export function isDittoInk(text) {
    const s = (text || '').replace(/\s/g, '');
    if (!s) return false;
    const lower = s.toLowerCase();
    if (s === '〃' || lower === 'ditto') return true;
    if (s.startsWith('`') && s.length > 1 && isDittoInk(s.slice(1))) return true;
    return [...s].every(ch => isQuoteChar(ch) || ch === "'");
}

/** `"hello"` / `"this is a string"` → literal inner text. */
export function unwrapQuoted(text) {
    const s = (text || '').trim();
    if (s.length >= 2 && isQuoteChar(s[0]) && isQuoteChar(s[s.length - 1])) {
        return { quoted: true, text: s.slice(1, -1) };
    }
    return { quoted: false, text: s };
}

/**
 * If the first word starts with " and the last ends with ", join with spaces.
 * @param {string[]} texts
 */
export function joinQuotedPhrase(texts) {
    if (!texts?.length) return null;
    const first = (texts[0] || '').trim();
    const last = (texts[texts.length - 1] || '').trim();
    if (!first || !last || !isQuoteChar(first[0]) || !isQuoteChar(last[last.length - 1])) return null;
    return texts.map(t => (t || '').trim()).join(' ');
}

/**
 * Nearest reserved word, or null to keep `raw`.
 * Exact match (case-insensitive) wins. Numbers are left alone.
 */
export function autocorrectReserved(raw, vocab) {
    const s = (raw || '').trim();
    if (!s) return null;
    if (/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
    const words = (vocab || []).filter(Boolean);
    const lower = s.toLowerCase();
    for (const w of words) {
        if (w.toLowerCase() === lower) return w;
    }
    let best = null, bestCost = Infinity, second = Infinity;
    const cap = maxEdit(s.length);
    if (cap <= 0) return null;
    for (const w of words) {
        if (Math.abs(w.length - s.length) > 2) continue;
        const c = weightedLevenshtein(lower, w.toLowerCase());
        if (c < bestCost) {
            second = bestCost;
            bestCost = c;
            best = w;
        } else if (c < second) {
            second = c;
        }
    }
    if (best == null || bestCost > cap) return null;
    if (second - bestCost < 0.3) return null;
    return best;
}
