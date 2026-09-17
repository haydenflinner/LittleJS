/**
 * Place CAD layout borrowed from TALA (D2's native engine) and Benkert et al.
 *
 * Ranking stays with the caller (dataflow depth). This module:
 *   1. Orders nodes inside each rank to cut crossings — Gansner barycenter
 *      plus neighbor swaps, then Matuszewski sifting (TALA hierarchy).
 *   2. Hands each unrelated wire its own orthogonal track so two nets do not
 *      share a corridor — intra-edge line order (Benkert, Nöllenburg, Uno,
 *      Wolff, GD 2006) and TALA's channel nudge.
 *
 * Same-net copies (fan-out from one port, or several pins of one chip) may
 * share a track; relative order does not change inside a node.
 */

/** Gap between parallel tracks. Stays under placeLayoutLint.PORT_CLEAR_MIN. */
export const TRACK = 0.58;
const EPS = 0.12;

function spansOverlap(a0, a1, b0, b1) {
    const loA = Math.min(a0, a1), hiA = Math.max(a0, a1);
    const loB = Math.min(b0, b1), hiB = Math.max(b0, b1);
    return Math.min(hiA, hiB) - Math.max(loA, loB) > EPS;
}

function indexMap(ids) {
    const m = new Map();
    ids.forEach((id, i) => m.set(id, i));
    return m;
}

/** Two-layer inversion count. Shared endpoints (fan-in/out) are not crossings. */
export function countBipartiteCrossings(left, right, edges) {
    const L = indexMap(left);
    const R = indexMap(right);
    const segs = [];
    for (const e of edges) {
        if (!L.has(e.from) || !R.has(e.to)) continue;
        segs.push([L.get(e.from), R.get(e.to)]);
    }
    segs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cross = 0;
    for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
            if (segs[i][0] < segs[j][0] && segs[i][1] > segs[j][1]) cross++;
        }
    }
    return cross;
}

export function countLayerCrossings(layers, edges) {
    let n = 0;
    for (let i = 0; i < layers.length - 1; i++) {
        n += countBipartiteCrossings(layers[i], layers[i + 1], edges);
    }
    return n;
}

function neighborLists(edges) {
    const succs = new Map();
    const preds = new Map();
    const add = (m, k, v) => {
        const arr = m.get(k);
        if (arr) arr.push(v);
        else m.set(k, [v]);
    };
    for (const e of edges) {
        add(succs, e.from, e.to);
        add(preds, e.to, e.from);
    }
    return { succs, preds };
}

function barySort(ids, neighbors, pos) {
    const scored = ids.map((id, i) => {
        const ns = neighbors.get(id) || [];
        let avg = i;
        if (ns.length) {
            let sum = 0, k = 0;
            for (const n of ns) {
                if (pos.has(n)) { sum += pos.get(n); k++; }
            }
            if (k) avg = sum / k;
        }
        return { id, avg, i };
    });
    scored.sort((a, b) => a.avg - b.avg || a.i - b.i);
    return scored.map((s) => s.id);
}

function posMap(ids) {
    const m = new Map();
    ids.forEach((id, i) => m.set(id, i));
    return m;
}

function degreeMap(edges) {
    const d = new Map();
    const bump = (id) => d.set(id, (d.get(id) || 0) + 1);
    for (const e of edges) { bump(e.from); bump(e.to); }
    return d;
}

function layerIndex(layers, id) {
    for (let i = 0; i < layers.length; i++) {
        if (layers[i].includes(id)) return i;
    }
    return -1;
}

/** Gansner-style dummy vertices so a long wire occupies each skipped rank. */
function withDummies(layers, edges) {
    const next = layers.map((l) => l.slice());
    const e2 = [];
    let dummy = 0;
    for (const e of edges) {
        const fromL = layerIndex(next, e.from);
        const toL = layerIndex(next, e.to);
        if (fromL < 0 || toL < 0 || toL <= fromL + 1) {
            e2.push(e);
            continue;
        }
        let prev = e.from;
        for (let L = fromL + 1; L < toL; L++) {
            const id = `__d${dummy++}`;
            next[L].push(id);
            e2.push({ from: prev, to: id });
            prev = id;
        }
        e2.push({ from: prev, to: e.to });
    }
    return { layers: next, edges: e2 };
}

function stripDummies(layers) {
    return layers.map((l) => l.filter((id) => !String(id).startsWith('__d')));
}

/**
 * Gansner et al. barycenter + local swaps (TALA minimizeHierarchyCrossings),
 * then Matuszewski sifting for k-layer crossing min.
 * `layers[0]` is the in-column and is not permuted (Place interface order).
 */
export function orderLayers(layers, edges) {
    const dummy = withDummies(layers, edges);
    const next = dummy.layers;
    edges = dummy.edges;
    if (next.length < 2) return stripDummies(next);
    const { succs, preds } = neighborLists(edges);
    const widest = next.reduce((w, l) => Math.max(w, l.length), 0);
    for (let n = 0; n < widest; n++) {
        for (let i = 1; i < next.length; i++) {
            next[i] = barySort(next[i], preds, posMap(next[i - 1]));
        }
        for (let i = next.length - 2; i >= 1; i--) {
            next[i] = barySort(next[i], succs, posMap(next[i + 1]));
        }
        for (let i = 1; i < next.length; i++) {
            swapNeighborsIfBetter(next, i, edges);
        }
    }
    siftLayers(next, edges);
    return stripDummies(next);
}

function swapNeighborsIfBetter(layers, i, edges) {
    const nodes = layers[i];
    let crossings = countLayerCrossings(layers, edges);
    for (let j = 0; j < nodes.length; j++) {
        for (let k = j + 1; k < Math.min(nodes.length, j + 4); k++) {
            [nodes[j], nodes[k]] = [nodes[k], nodes[j]];
            const c = countLayerCrossings(layers, edges);
            if (c < crossings) crossings = c;
            else [nodes[j], nodes[k]] = [nodes[k], nodes[j]];
        }
    }
}

function siftLayers(layers, edges) {
    const deg = degreeMap(edges);
    const owned = [];
    for (let i = 1; i < layers.length; i++) {
        for (const id of layers[i]) owned.push({ id, layer: i });
    }
    owned.sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0) || String(a.id).localeCompare(String(b.id)));
    for (let iter = 0; iter < 10; iter++) {
        let improved = false;
        for (const { id, layer } of owned) {
            const siblings = layers[layer];
            const from = siblings.indexOf(id);
            if (from < 0 || siblings.length < 2) continue;
            let bestI = from;
            let bestC = countLayerCrossings(layers, edges);
            siblings.splice(from, 1);
            for (let i = 0; i <= siblings.length; i++) {
                siblings.splice(i, 0, id);
                const c = countLayerCrossings(layers, edges);
                if (c < bestC) { bestC = c; bestI = i; improved = true; }
                siblings.splice(i, 1);
            }
            siblings.splice(bestI, 0, id);
        }
        if (!improved) break;
    }
}

function boxHitsH(box, y, x0, x1, pad) {
    const hw = (box.size?.x ?? 2) / 2 + pad;
    const hh = (box.size?.y ?? 1.4) / 2 + pad;
    if (y < box.pos.y - hh || y > box.pos.y + hh) return false;
    return spansOverlap(x0, x1, box.pos.x - hw, box.pos.x + hw);
}

function boxHitsV(box, x, y0, y1, pad) {
    const hw = (box.size?.x ?? 2) / 2 + pad;
    const hh = (box.size?.y ?? 1.4) / 2 + pad;
    if (x < box.pos.x - hw || x > box.pos.x + hw) return false;
    return spansOverlap(y0, y1, box.pos.y - hh, box.pos.y + hh);
}

/**
 * Track ledger: an occupied interval may be reused only by the same net.
 * Unrelated wires that would share a corridor are nudged to the next TRACK.
 */
export function createChannelBook() {
    const h = [];
    const v = [];

    function takenH(y, x0, x1, net) {
        return h.some((s) => Math.abs(s.y - y) < TRACK - EPS
            && spansOverlap(x0, x1, s.x0, s.x1)
            && s.net !== net);
    }
    function takenV(x, y0, y1, net) {
        return v.some((s) => Math.abs(s.x - x) < TRACK - EPS
            && spansOverlap(y0, y1, s.y0, s.y1)
            && s.net !== net);
    }

    function claimH(preferY, x0, x1, net, lo, hi, blocked) {
        const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
        const reuse = h.find((s) => s.net === net && Math.abs(s.y - preferY) < TRACK
            && (spansOverlap(xa, xb, s.x0, s.x1) || Math.abs(s.x0 - xb) < TRACK || Math.abs(s.x1 - xa) < TRACK));
        if (reuse) {
            reuse.x0 = Math.min(reuse.x0, xa);
            reuse.x1 = Math.max(reuse.x1, xb);
            return reuse.y;
        }
        const ok = (y) => y >= lo && y <= hi && !takenH(y, xa, xb, net) && !blocked?.(y, xa, xb);
        if (ok(preferY)) {
            h.push({ y: preferY, x0: xa, x1: xb, net });
            return preferY;
        }
        for (let k = 1; k < 48; k++) {
            const up = preferY + k * TRACK;
            const down = preferY - k * TRACK;
            if (ok(up)) { h.push({ y: up, x0: xa, x1: xb, net }); return up; }
            if (ok(down)) { h.push({ y: down, x0: xa, x1: xb, net }); return down; }
        }
        h.push({ y: preferY, x0: xa, x1: xb, net });
        return preferY;
    }

    function claimV(preferX, y0, y1, net, lo, hi, blocked) {
        const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
        const reuse = v.find((s) => s.net === net && Math.abs(s.x - preferX) < TRACK
            && (spansOverlap(ya, yb, s.y0, s.y1) || Math.abs(s.y0 - yb) < TRACK || Math.abs(s.y1 - ya) < TRACK));
        if (reuse) {
            reuse.y0 = Math.min(reuse.y0, ya);
            reuse.y1 = Math.max(reuse.y1, yb);
            return reuse.x;
        }
        const ok = (x) => x >= lo && x <= hi && !takenV(x, ya, yb, net) && !blocked?.(x, ya, yb);
        if (ok(preferX)) {
            v.push({ x: preferX, y0: ya, y1: yb, net });
            return preferX;
        }
        for (let k = 1; k < 48; k++) {
            const left = preferX - k * TRACK;
            const right = preferX + k * TRACK;
            if (ok(left)) { v.push({ x: left, y0: ya, y1: yb, net }); return left; }
            if (ok(right)) { v.push({ x: right, y0: ya, y1: yb, net }); return right; }
        }
        v.push({ x: preferX, y0: ya, y1: yb, net });
        return preferX;
    }

    return { claimH, claimV, h, v };
}

export function destNet(dest) {
    if (!dest?.pos) return 'unknown';
    return `${dest.pos.x.toFixed(2)},${dest.pos.y.toFixed(2)}`;
}

export function srcNet(from) {
    return `${from.x.toFixed(2)},${from.y.toFixed(2)}:src`;
}

function skipSet(boxes, ...keep) {
    const s = new Set();
    if (!boxes) return s;
    for (const b of keep) if (b) s.add(b);
    return s;
}

/** Inflate past in-slot grab radius so a stroke cannot kiss a foreign pin. */
const CLEAR_PAD = 1.0;

function polylineHits(pts, boxes, skip, pad) {
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const hit = boxes.some((box) => {
            if (skip.has(box)) return false;
            if (Math.abs(a.y - b.y) < EPS) return boxHitsH(box, a.y, a.x, b.x, pad);
            if (Math.abs(a.x - b.x) < EPS) return boxHitsV(box, a.x, a.y, b.y, pad);
            return boxHitsH(box, a.y, a.x, b.x, pad) || boxHitsV(box, a.x, a.y, b.y, pad);
        });
        if (hit) return true;
    }
    return false;
}

function detourPts(from, to, ax, net, book, blockedH, blockedV, blockedHRail, dest, hh, simple, vLo, vHi, yLo, yHi, fromObj, around) {
    const preferRail = dest.pos.y >= 16
        ? dest.pos.y + hh + 2.2
        : dest.pos.y - hh - 2.2;
    const leaveColumn = around || fromObj?.type === 'in';
    const preferMargin = leaveColumn
        ? Math.max(1.2, from.x - 2.4)
        : from.x + 1.15;
    const preferFx = simple ? ax : ax - 2.4;
    const railY = book.claimH(preferRail, preferMargin, preferFx, net, yLo, yHi, blockedHRail);
    const marginLo = leaveColumn ? 0.4 : from.x + 0.3;
    const marginHi = leaveColumn ? from.x - 0.6 : Math.min(preferFx - 0.2, from.x + 3);
    const marginX = book.claimV(preferMargin, from.y, railY, srcNet(from), marginLo, marginHi, blockedV);
    const fx = book.claimV(preferFx, railY, to.y, net, vLo, vHi, blockedV);
    book.claimH(from.y, from.x, marginX, srcNet(from), yLo, yHi, blockedH);
    book.claimH(to.y, fx, ax, net, yLo, yHi, blockedH);
    return [
        from,
        { x: marginX, y: from.y },
        { x: marginX, y: railY },
        { x: fx, y: railY },
        { x: fx, y: to.y },
        { x: ax, y: to.y },
        to,
    ];
}

/**
 * Orthogonal polyline from `from` to destHold. `around` leaves the in-column
 * first (copy-grab fan-out). Unrelated nets get distinct tracks. A "direct"
 * path that would scrape a foreign box is promoted to the same detour.
 */
export function routeWire(from, dest, destPort, opts) {
    const {
        around = false,
        book,
        destHold,
        approachX,
        fromObj = null,
        boxes = [],
        yLo = 0.8,
        yHi = 30,
    } = opts;
    const to = destHold(dest, destPort);
    const pad = CLEAR_PAD;
    const skip = skipSet(boxes, dest, fromObj);
    const skipDest = skipSet(boxes, dest);
    const blockedH = (y, x0, x1) => boxes.some((b) => !skip.has(b) && boxHitsH(b, y, x0, x1, pad));
    const blockedV = (x, y0, y1) => boxes.some((b) => !skip.has(b) && boxHitsV(b, x, y0, y1, pad));
    // Long rails cross the in-column again; do not ignore the source pin.
    const blockedHRail = (y, x0, x1) => boxes.some((b) => !skipDest.has(b) && boxHitsH(b, y, x0, x1, pad));

    const simple = dest.type === 'out' || dest.type === 'in' || dest.type === 'value';
    const ax = simple ? to.x - 1.4 : approachX(dest);
    const net = destNet(dest);
    const left = dest.pos.x - (dest.size?.x ?? 2) / 2;
    const hh = (dest.size?.y ?? 2) / 2;
    const vLo = simple ? Math.min(from.x, ax) - 1 : left - 5.2;
    const vHi = simple ? Math.max(from.x, ax) : ax - 0.45;

    if (!book) {
        if (around) {
            const marginX = Math.max(1.2, from.x - 2.4);
            const railY = dest.pos.y >= 16
                ? Math.min(21.8, dest.pos.y + hh + 2.2)
                : Math.max(1.5, dest.pos.y - hh - 2.2);
            const fx = ax - 2.4;
            return [from, { x: marginX, y: from.y }, { x: marginX, y: railY }, { x: fx, y: railY }, { x: fx, y: to.y }, { x: ax, y: to.y }, to];
        }
        if (simple) return [from, { x: ax, y: from.y }, { x: ax, y: to.y }, to];
        const fx = ax - 2.4;
        return [from, { x: fx, y: from.y }, { x: fx, y: to.y }, { x: ax, y: to.y }, to];
    }

    const preferFx = simple ? ax : ax - 2.4;
    const tentative = simple
        ? [from, { x: ax, y: from.y }, { x: ax, y: to.y }, to]
        : [from, { x: preferFx, y: from.y }, { x: preferFx, y: to.y }, { x: ax, y: to.y }, to];

    if (!around && !polylineHits(tentative, boxes, skip, pad)) {
        const fx = book.claimV(preferFx, from.y, to.y, net, vLo, vHi, blockedV);
        const pts = simple
            ? [from, { x: fx, y: from.y }, { x: fx, y: to.y }, to]
            : [from, { x: fx, y: from.y }, { x: fx, y: to.y }, { x: ax, y: to.y }, to];
        book.claimH(from.y, from.x, fx, srcNet(from), yLo, yHi, blockedH);
        book.claimH(to.y, fx, ax, net, yLo, yHi, blockedH);
        return pts;
    }

    return detourPts(from, to, ax, net, book, blockedH, blockedV, blockedHRail, dest, hh, simple, vLo, vHi, yLo, yHi, fromObj, around);
}

export function columnPitch(maxInColumn) {
    return Math.max(8.5, 6.4 + maxInColumn * TRACK);
}

/** Horizontal/vertical pieces of an orthogonal polyline, for tests. */
export function orthoSegments(pts) {
    const h = [], v = [];
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (Math.abs(a.y - b.y) < EPS && Math.abs(a.x - b.x) > EPS) {
            h.push({ y: a.y, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x) });
        } else if (Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) > EPS) {
            v.push({ x: a.x, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) });
        }
    }
    return { h, v };
}

/** True when two unrelated orthogonal routes share a corridor. */
export function wiresShareTrack(aPts, bPts) {
    const A = orthoSegments(aPts);
    const B = orthoSegments(bPts);
    for (const s of A.h) {
        for (const t of B.h) {
            if (Math.abs(s.y - t.y) < TRACK - EPS && spansOverlap(s.x0, s.x1, t.x0, t.x1)) return true;
        }
    }
    for (const s of A.v) {
        for (const t of B.v) {
            if (Math.abs(s.x - t.x) < TRACK - EPS && spansOverlap(s.y0, s.y1, t.y0, t.y1)) return true;
        }
    }
    return false;
}
