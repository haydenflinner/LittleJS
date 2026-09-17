/**
 * Symbol system: user-defined composite object templates with 9-piece scaling.
 *
 * 9-piece scaling: two X slice points (s0, s1) and two Y slice points divide the
 * bounding box into a 3×3 grid.
 *   - Corner regions (outside both slices): translate only — no size change
 *   - Edge regions (outside one slice): scale in one axis only
 *   - Center region (inside both slices): scale in both axes
 *
 * Wall endpoints are mapped directly through the 9-piece transform, which naturally
 * handles walls that span multiple regions. Physics objects have their center mapped
 * and their size scaled only in the axis/axes that stretch at that position.
 */

'use strict';

let _nextId = 1;
let _symbols = []; // Array<SymbolDef>

// ── 9-piece coordinate transform ─────────────────────────────────────────────

/**
 * Map a capture-space coordinate through the 9-piece transform.
 * @param {number} x          capture-space coordinate (0…capSize)
 * @param {number} s0         left/bottom slice (capture-space)
 * @param {number} s1         right/top slice (capture-space)
 * @param {number} capSize    capture dimension (width or height)
 * @param {number} targetSize target dimension
 * @returns {number} target-space coordinate (0…targetSize), before adding origin offset
 */
export function apply9piece(x, s0, s1, capSize, targetSize) {
    if (capSize <= 0 || s0 >= s1) return x * (targetSize / Math.max(capSize, 1e-6));
    const leftFixed = s0;
    const rightFixed = capSize - s1;
    const centerCap = s1 - s0;
    const centerTarget = Math.max(0, targetSize - leftFixed - rightFixed);
    if (x <= s0) return x;
    if (x >= s1) return targetSize - (capSize - x);
    const t = (x - s0) / centerCap;
    return s0 + t * centerTarget;
}

/**
 * Return the local scale factor for sizes at capture-space position x.
 * - Fixed zones (outside slices): 1.0 (no size change)
 * - Center zone (inside both slices): centerTarget / centerCap
 */
export function apply9pieceScale(x, s0, s1, capSize, targetSize) {
    if (capSize <= 0 || s0 >= s1) return targetSize / Math.max(capSize, 1e-6);
    const leftFixed = s0;
    const rightFixed = capSize - s1;
    const centerCap = s1 - s0;
    const centerTarget = Math.max(0, targetSize - leftFixed - rightFixed);
    if (x < s0 || x > s1) return 1.0;
    return centerCap > 0 ? centerTarget / centerCap : 1.0;
}

// ── Entry scaling ─────────────────────────────────────────────────────────────

/**
 * Scale a serialized entry from capture-relative coords to world space.
 *
 * Pass `ninepiece` for 9-piece-aware scaling; omit for simple proportional.
 * @param {Object} entry
 * @param {number} sx    - simple proportional x scale (used only when no ninepiece)
 * @param {number} sy    - simple proportional y scale
 * @param {number} ox    - world x of spawn origin (left edge)
 * @param {number} oy    - world y of spawn origin (bottom edge)
 * @param {Object} [ninepiece] - { sliceX:[s0,s1], sliceY:[s0,s1], capW, capH, targetW, targetH }
 * @returns {Object} new entry with world-space positions
 */
export function scaleSymbolEntry(entry, sx, sy, ox, oy, ninepiece) {
    const e = Object.assign({}, entry);

    if (!ninepiece) {
        // Simple proportional (legacy / no slices defined)
        if (e.pos) e.pos = { x: e.pos.x * sx + ox, y: e.pos.y * sy + oy };
        if (e.size) e.size = { x: e.size.x * sx, y: e.size.y * sy };
        if (e.worldP1) {
            e.worldP1 = { x: e.worldP1.x * sx + ox, y: e.worldP1.y * sy + oy };
            e.worldP2 = { x: e.worldP2.x * sx + ox, y: e.worldP2.y * sy + oy };
        }
        if (e.wheelCenter) {
            e.wheelCenter = { x: e.wheelCenter.x * sx + ox, y: e.wheelCenter.y * sy + oy };
            if (typeof e.wheelRadius === 'number') e.wheelRadius *= Math.min(sx, sy);
        }
        return e;
    }

    const { sliceX, sliceY, capW, capH, targetW, targetH } = ninepiece;
    const mapX = x => apply9piece(x, sliceX[0], sliceX[1], capW, targetW) + ox;
    const mapY = y => apply9piece(y, sliceY[0], sliceY[1], capH, targetH) + oy;

    if (e.worldP1) {
        // Map each endpoint; wall naturally stretches or stays fixed depending on where it lives
        e.worldP1 = { x: mapX(e.worldP1.x), y: mapY(e.worldP1.y) };
        e.worldP2 = { x: mapX(e.worldP2.x), y: mapY(e.worldP2.y) };
    }
    if (e.pos != null) {
        const origX = e.pos.x, origY = e.pos.y; // capture-relative before mapping
        e.pos = { x: mapX(origX), y: mapY(origY) };
        if (e.size) {
            // Scale size only in the axis/axes that stretch at this object's position
            const scX = apply9pieceScale(origX, sliceX[0], sliceX[1], capW, targetW);
            const scY = apply9pieceScale(origY, sliceY[0], sliceY[1], capH, targetH);
            e.size = { x: e.size.x * scX, y: e.size.y * scY };
        }
    }
    if (e.wheelCenter) {
        const origX = e.wheelCenter.x, origY = e.wheelCenter.y;
        e.wheelCenter = { x: mapX(origX), y: mapY(origY) };
        if (typeof e.wheelRadius === 'number') {
            const scX = apply9pieceScale(origX, sliceX[0], sliceX[1], capW, targetW);
            const scY = apply9pieceScale(origY, sliceY[0], sliceY[1], capH, targetH);
            e.wheelRadius *= (scX + scY) / 2;
        }
    }
    return e;
}

// ── Auto-slice detection ──────────────────────────────────────────────────────

/**
 * Automatically compute good initial slice points from the distribution of object edges.
 * Looks for gaps (dead space) between the left/bottom clusters and the right/top clusters.
 * Falls back to 30%/70% if no clear gap exists.
 */
function autoComputeSlices(relObjects, captureWidth, captureHeight) {
    const xs = [], ys = [];
    for (const e of relObjects) {
        if (e.worldP1) {
            xs.push(e.worldP1.x, e.worldP2.x);
            ys.push(e.worldP1.y, e.worldP2.y);
        } else if (e.pos) {
            xs.push(e.pos.x);
            ys.push(e.pos.y);
        } else if (e.wheelCenter) {
            const r = e.wheelRadius || 1;
            xs.push(e.wheelCenter.x - r, e.wheelCenter.x + r);
            ys.push(e.wheelCenter.y - r, e.wheelCenter.y + r);
        }
    }

    function findSlices(vals, size) {
        vals = vals.map(v => Math.max(0, Math.min(size, v))).sort((a, b) => a - b);
        const gapThresh = size * 0.12;
        let s0 = size * 0.3, s1 = size * 0.7;
        // Find the largest gap in the left half → that's where s0 goes
        let bestLeftGap = gapThresh, bestRightGap = gapThresh;
        for (let i = 0; i < vals.length - 1; i++) {
            const gap = vals[i + 1] - vals[i];
            if (gap > bestLeftGap && vals[i] < size * 0.6) {
                bestLeftGap = gap;
                s0 = (vals[i] + vals[i + 1]) / 2;
            }
            if (gap > bestRightGap && vals[i] >= size * 0.4) {
                bestRightGap = gap;
                s1 = (vals[i] + vals[i + 1]) / 2;
            }
        }
        s0 = Math.max(size * 0.05, Math.min(s0, size * 0.45));
        s1 = Math.max(s0 + size * 0.1, Math.min(s1, size * 0.95));
        return [s0, s1];
    }

    return {
        sliceX: findSlices(xs, captureWidth),
        sliceY: findSlices(ys, captureHeight)
    };
}

// ── Core API ──────────────────────────────────────────────────────────────────

/**
 * Capture live objects + springs into a SymbolDef.
 * @param {object} [options] - optional overrides: { origin, captureWidth, captureHeight, sliceX, sliceY }
 *   If origin/captureWidth/captureHeight are provided, use them instead of auto-computing from object bounds.
 *   If sliceX/sliceY are provided, skip autoComputeSlices.
 */
export function captureSymbol(name, serializedObjs, springEntries, sourceObjects, options = {}) {
    if (!serializedObjs || !serializedObjs.length) return null;

    let minX, minY, captureWidth, captureHeight;
    if (options.origin != null && options.captureWidth != null) {
        minX = options.origin.x;
        minY = options.origin.y;
        captureWidth = options.captureWidth;
        captureHeight = options.captureHeight;
    } else {
        // Union AABB from objects
        let aMinX = Infinity, aMinY = Infinity, aMaxX = -Infinity, aMaxY = -Infinity;
        for (const entry of serializedObjs) {
            const b = _entryBounds(entry);
            if (b.minX < aMinX) aMinX = b.minX;
            if (b.minY < aMinY) aMinY = b.minY;
            if (b.maxX > aMaxX) aMaxX = b.maxX;
            if (b.maxY > aMaxY) aMaxY = b.maxY;
        }
        if (!isFinite(aMinX)) return null;
        minX = aMinX; minY = aMinY;
        captureWidth = Math.max(0.1, aMaxX - aMinX);
        captureHeight = Math.max(0.1, aMaxY - aMinY);
    }
    if (!isFinite(minX)) return null;

    const ox = minX, oy = minY;

    // Translate to capture-relative
    const relObjects = serializedObjs.map(entry => {
        const e = Object.assign({}, entry);
        if (e.pos) e.pos = { x: e.pos.x - ox, y: e.pos.y - oy };
        if (e.worldP1) {
            e.worldP1 = { x: e.worldP1.x - ox, y: e.worldP1.y - oy };
            e.worldP2 = { x: e.worldP2.x - ox, y: e.worldP2.y - oy };
        }
        if (e.wheelCenter) e.wheelCenter = { x: e.wheelCenter.x - ox, y: e.wheelCenter.y - oy };
        return e;
    });

    // Capture springs
    const relSprings = [];
    if (Array.isArray(springEntries) && Array.isArray(sourceObjects)) {
        for (const entry of springEntries) {
            const joint = entry?.joint;
            if (!joint) continue;
            try {
                const objA = joint.getObjectA();
                const objB = joint.getObjectB();
                const indexA = sourceObjects.indexOf(objA);
                const indexB = sourceObjects.indexOf(objB);
                if (indexA === -1 && indexB === -1) continue;
                const anchorA = joint.getAnchorA();
                const anchorB = joint.getAnchorB();
                const len = typeof joint.getLength === 'function' ? joint.getLength() : null;
                relSprings.push({
                    indexA,
                    indexB,
                    relAnchorA: { x: anchorA.x - ox, y: anchorA.y - oy },
                    relAnchorB: { x: anchorB.x - ox, y: anchorB.y - oy },
                    length: (typeof len === 'number' && isFinite(len)) ? len : null
                });
            } catch (_) {}
        }
    }

    const { sliceX, sliceY } = (options.sliceX && options.sliceY)
        ? { sliceX: options.sliceX, sliceY: options.sliceY }
        : autoComputeSlices(relObjects, captureWidth, captureHeight);

    return {
        id: String(_nextId++),
        name: name || 'symbol',
        version: 2,
        captureWidth,
        captureHeight,
        sliceX,
        sliceY,
        objects: relObjects,
        springs: relSprings
    };
}

/**
 * Spawn a symbol into a target rect, applying 9-piece scaling if slices are defined.
 */
export function spawnSymbol(def, spawnX, spawnY, spawnW, spawnH, gameWorld, deserializeObjFn, addObjFn, createSpringFn, LJS) {
    if (!def || !def.objects) return [];

    const sx = def.captureWidth > 0 ? spawnW / def.captureWidth : 1;
    const sy = def.captureHeight > 0 ? spawnH / def.captureHeight : 1;

    // Build ninepiece context if slice points are defined
    const ninepiece = (def.sliceX && def.sliceY) ? {
        sliceX: def.sliceX, sliceY: def.sliceY,
        capW: def.captureWidth, capH: def.captureHeight,
        targetW: spawnW, targetH: spawnH
    } : null;

    const created = [];
    for (const entry of def.objects) {
        const scaled = scaleSymbolEntry(entry, sx, sy, spawnX, spawnY, ninepiece);
        const obj = deserializeObjFn(scaled, LJS);
        if (obj) {
            addObjFn(obj, gameWorld);
            created.push(obj);
        } else {
            created.push(null);
        }
    }

    if (def.springs && createSpringFn && LJS) {
        for (const s of def.springs) {
            const objA = (s.indexA >= 0 && s.indexA < created.length) ? created[s.indexA] : null;
            const objB = (s.indexB >= 0 && s.indexB < created.length) ? created[s.indexB] : null;
            let ax, ay, bx, by;
            if (ninepiece) {
                ax = apply9piece(s.relAnchorA.x, ninepiece.sliceX[0], ninepiece.sliceX[1], ninepiece.capW, ninepiece.targetW) + spawnX;
                ay = apply9piece(s.relAnchorA.y, ninepiece.sliceY[0], ninepiece.sliceY[1], ninepiece.capH, ninepiece.targetH) + spawnY;
                bx = apply9piece(s.relAnchorB.x, ninepiece.sliceX[0], ninepiece.sliceX[1], ninepiece.capW, ninepiece.targetW) + spawnX;
                by = apply9piece(s.relAnchorB.y, ninepiece.sliceY[0], ninepiece.sliceY[1], ninepiece.capH, ninepiece.targetH) + spawnY;
            } else {
                ax = s.relAnchorA.x * sx + spawnX; ay = s.relAnchorA.y * sy + spawnY;
                bx = s.relAnchorB.x * sx + spawnX; by = s.relAnchorB.y * sy + spawnY;
            }
            // Scale natural length by the geometric ratio of anchor distance in target vs capture space.
            // This correctly handles 9-piece zones: corner springs stay the same length, center springs
            // stretch proportionally, and cross-zone springs blend naturally.
            let naturalLen;
            if (s.length != null && isFinite(s.length)) {
                const capDx = s.relAnchorB.x - s.relAnchorA.x;
                const capDy = s.relAnchorB.y - s.relAnchorA.y;
                const capDist = Math.sqrt(capDx * capDx + capDy * capDy);
                const targetDx = bx - ax;
                const targetDy = by - ay;
                const targetDist = Math.sqrt(targetDx * targetDx + targetDy * targetDy);
                const lenScale = capDist > 1e-6 ? targetDist / capDist : Math.min(sx, sy);
                naturalLen = s.length * lenScale;
            }
            try {
                createSpringFn(gameWorld, objA, objB, LJS.vec2(ax, ay), LJS.vec2(bx, by), naturalLen, true);
            } catch (_) {}
        }
    }

    return created.filter(Boolean);
}

// ── Bounding-box helper (used by captureSymbol and evalWorld preview) ─────────

export function _entryBounds(entry) {
    if (entry.worldP1 && entry.worldP2) {
        return {
            minX: Math.min(entry.worldP1.x, entry.worldP2.x),
            minY: Math.min(entry.worldP1.y, entry.worldP2.y),
            maxX: Math.max(entry.worldP1.x, entry.worldP2.x),
            maxY: Math.max(entry.worldP1.y, entry.worldP2.y)
        };
    }
    if (entry.wheelCenter) {
        const r = typeof entry.wheelRadius === 'number' ? entry.wheelRadius : 1;
        return {
            minX: entry.wheelCenter.x - r, minY: entry.wheelCenter.y - r,
            maxX: entry.wheelCenter.x + r, maxY: entry.wheelCenter.y + r
        };
    }
    const p = entry.pos || { x: 0, y: 0 };
    const s = entry.size || { x: 1, y: 1 };
    const hw = (s.x || 1) / 2, hh = (s.y || 1) / 2;
    return { minX: p.x - hw, minY: p.y - hh, maxX: p.x + hw, maxY: p.y + hh };
}

// ── Registry ──────────────────────────────────────────────────────────────────

export function addSymbol(def) {
    if (!def) return;
    const i = _symbols.findIndex(s => s.id === def.id);
    if (i !== -1) _symbols[i] = def; else _symbols.push(def);
}

export function getSymbols() { return _symbols; }
export function getSymbolById(id) { return _symbols.find(s => s.id === id) || null; }
export function removeSymbol(id) {
    const i = _symbols.findIndex(s => s.id === id);
    if (i !== -1) _symbols.splice(i, 1);
}
export function clearSymbols() { _symbols = []; }

/**
 * Replace the recordings attached to a symbol.
 * @param {string} id
 * @param {Array} recordings  array of { hue, loopDuration, mouseEvents, spawnEvents, audioDataUrl }
 */
export function attachRecordingsToSymbol(id, recordings) {
    const sym = getSymbolById(id);
    if (!sym) return false;
    sym.recordings = Array.isArray(recordings) ? recordings.map(r => ({ ...r })) : [];
    return true;
}

/** Remove a single recording from a symbol by index. */
export function removeRecordingFromSymbol(id, index) {
    const sym = getSymbolById(id);
    if (!sym || !Array.isArray(sym.recordings) || index < 0 || index >= sym.recordings.length) return false;
    sym.recordings.splice(index, 1);
    return true;
}

// ── Persistence ───────────────────────────────────────────────────────────────

export function serializeSymbols() { return _symbols.map(s => JSON.parse(JSON.stringify(s))); }

export function deserializeSymbols(data) {
    if (!Array.isArray(data)) return;
    _symbols = [];
    for (const d of data) {
        if (d && d.id) {
            _symbols.push(JSON.parse(JSON.stringify(d)));
            const n = parseInt(String(d.id), 10);
            if (!isNaN(n) && n >= _nextId) _nextId = n + 1;
        }
    }
}

export const symbolSystem = {
    captureSymbol, spawnSymbol, scaleSymbolEntry, apply9piece, apply9pieceScale,
    addSymbol, getSymbols, getSymbolById, removeSymbol, clearSymbols,
    serializeSymbols, deserializeSymbols,
    attachRecordingsToSymbol, removeRecordingFromSymbol
};
