/**
 * Shared handwriting stroke segmentation.
 * Used by calibrate.html, bulk-calibrate.html, and evalWorld.js.
 *
 * Strokes are objects with a `pts` array of {x, y} points.
 * Clusters are arrays of strokes.
 */

export const HW_GAP            = 2;    // px gap that starts a new character, at HW_REF_LETTER_H
export const HW_HULL_TOUCH_PX  = 8;     // hull-touch for same-character strokes at ref size
export const HW_HULL_TOUCH_DOT = 22;    // i-dot / accent at ref size
export const HW_WORD_GAP       = 60;    // px gap that starts a new word, at ref size
/** Letter height the px constants were authored against (Calibrate test canvas). */
export const HW_REF_LETTER_H   = 40;
export const HW_DOT_MAX_PX     = 28;

/**
 * Scale factor so 15px/60px gaps mean the same thing on a 600px test canvas
 * and a 1920px game framebuffer. Median stroke height vs {@link HW_REF_LETTER_H}.
 */
export function inkScale(strokes) {
    const heights = [];
    for (const s of strokes || []) {
        if (!s?.pts?.length) continue;
        const b = strokeBBox(s.pts);
        const h = b.y1 - b.y0, w = b.x1 - b.x0;
        if (Math.max(w, h) >= 4) heights.push(Math.max(h, 1));
    }
    if (!heights.length) return 1;
    heights.sort((a, b) => a - b);
    const med = heights[Math.floor(heights.length / 2)];
    return Math.min(12, Math.max(0.35, med / HW_REF_LETTER_H));
}

function hwThresholds(scale) {
    const s = scale > 0 ? scale : 1;
    return {
        gap: HW_GAP * s,
        hull: HW_HULL_TOUCH_PX * s,
        hullDot: HW_HULL_TOUCH_DOT * s,
        wordGap: HW_WORD_GAP * s,
        dotMax: HW_DOT_MAX_PX * s,
    };
}

/** Graham-scan convex hull, CCW order. Points must have x, y. */
export function convexHull(pts) {
    if (pts.length < 3) return [...pts];
    const s = [...pts].sort((a, b) => a.x !== b.x ? a.x - b.x : a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lo = [], hi = [];
    for (const p of s) { while (lo.length >= 2 && cross(lo[lo.length-2], lo[lo.length-1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = s.length-1; i >= 0; i--) { const p = s[i]; while (hi.length >= 2 && cross(hi[hi.length-2], hi[hi.length-1], p) <= 0) hi.pop(); hi.push(p); }
    lo.pop(); hi.pop();
    return lo.concat(hi);
}

/** Min distance from point p to convex polygon hull (or line segment / point if degenerate). */
export function ptHullDist(p, hull) {
    if (!hull.length) return Infinity;
    if (hull.length === 1) {
        const dx = p.x - hull[0].x, dy = p.y - hull[0].y;
        return Math.sqrt(dx * dx + dy * dy);
    }
    let minSq = Infinity;
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const dx = b.x - a.x, dy = b.y - a.y, lenSq = dx * dx + dy * dy;
        const t = lenSq ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0;
        const ex = a.x + t * dx - p.x, ey = a.y + t * dy - p.y;
        if (ex * ex + ey * ey < minSq) minSq = ex * ex + ey * ey;
    }
    return Math.sqrt(minSq);
}

/** Axis-aligned bounding box of a stroke's points. */
export function strokeBBox(pts) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    return { x0, x1, y0, y1 };
}

/** True if stroke is a dot or accent mark: small AND roughly square (not an elongated stroke like "1"). */
export function isDotStroke(pts, scale = 1) {
    const b = strokeBBox(pts);
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    const maxDim = Math.max(w, h, 1);
    return maxDim < HW_DOT_MAX_PX * (scale > 0 ? scale : 1) && Math.min(w, h) / maxDim > 0.4;
}

function hullTouchThreshold(sPts, scale) {
    const t = hwThresholds(scale);
    if (isDotStroke(sPts, scale)) return t.hullDot;
    return t.hull;
}

/** True if segments AB and CD properly cross each other (not just touch at endpoints). */
function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
    const d1x = bx-ax, d1y = by-ay, d2x = dx-cx, d2y = dy-cy;
    const denom = d1x*d2y - d1y*d2x;
    if (!denom) return false;
    const t = ((cx-ax)*d2y - (cy-ay)*d2x) / denom;
    const u = ((cx-ax)*d1y - (cy-ay)*d1x) / denom;
    return t > 0 && t < 1 && u > 0 && u < 1;
}

/** True if any segment of stroke s crosses any segment of any stroke in the cluster. */
function strokeCrossesCluster(s, cluster) {
    for (const cs of cluster) {
        for (let a = 0; a < cs.pts.length - 1; a++) {
            const p0 = cs.pts[a], p1 = cs.pts[a+1];
            for (let b = 0; b < s.pts.length - 1; b++) {
                const q0 = s.pts[b], q1 = s.pts[b+1];
                if (segmentsCross(p0.x, p0.y, p1.x, p1.y, q0.x, q0.y, q1.x, q1.y)) return true;
            }
        }
    }
    return false;
}

/**
 * Segment strokes into left-to-right character clusters.
 *
 * Merge rules (in priority order):
 *   1. Gap >= HW_GAP → always new cluster.
 *   2. New stroke physically crosses any existing stroke → same cluster (7-crossbar, t-bar, f-bar).
 *   3. Hull distance ≤ HW_HULL_TOUCH_PX → same cluster.
 *   4. Dot-sized stroke within HW_HULL_TOUCH_DOT of hull → same cluster (i/j dots).
 *   5. Otherwise → new cluster.
 *
 * @param {Array<{pts: Array<{x:number, y:number}>}>} strokes
 * @returns {Array<Array<{pts: Array<{x:number, y:number}>}>>} clusters
 */
/**
 * Like segmentStrokes but also returns a merge log for debugging.
 * merges: [{stroke, reason, hullDist}] — one entry per stroke after the first,
 * describing why it merged with (or split from) the cluster before it.
 */
export function segmentStrokesDebug(strokes) {
    if (!strokes.length) return { clusters: [], merges: [] };
    const scale = inkScale(strokes);
    const t = hwThresholds(scale);
    const sorted = [...strokes].sort((a, b) => {
        let ax = 0, bx = 0;
        for (const p of a.pts) ax += p.x;
        for (const p of b.pts) bx += p.x;
        return ax / a.pts.length - bx / b.pts.length;
    });

    const clusters = [];
    const merges = [];
    let cur = [sorted[0]];
    let bb = strokeBBox(sorted[0].pts);
    let curHull = convexHull(sorted[0].pts);

    for (let i = 1; i < sorted.length; i++) {
        const s = sorted[i];
        const sb = strokeBBox(s.pts);
        const gap = sb.x0 - bb.x1;
        const toRight = gap >= t.gap;

        let reason = null, hullDist = null;
        if (toRight) {
            reason = `GAP ${gap.toFixed(0)}px`;
        } else if (strokeCrossesCluster(s, cur)) {
            reason = 'CROSSED';
        } else {
            const thr = hullTouchThreshold(s.pts, scale);
            let minDist = Infinity;
            for (const p of s.pts) {
                const d = ptHullDist(p, curHull);
                if (d < minDist) minDist = d;
            }
            hullDist = minDist;
            reason = minDist <= thr ? `TOUCH ${minDist.toFixed(1)}px ≤ ${thr.toFixed(1)}px` : `NO-TOUCH ${minDist.toFixed(1)}px > ${thr.toFixed(1)}px`;
        }

        const merged = !toRight && (reason === 'CROSSED' || (hullDist !== null && reason.startsWith('TOUCH')));
        merges.push({ stroke: s, merged, reason });

        if (toRight || !merged) {
            clusters.push(cur);
            cur = [s]; bb = sb; curHull = convexHull(s.pts);
        } else {
            cur.push(s);
            bb = { x0: Math.min(bb.x0, sb.x0), x1: Math.max(bb.x1, sb.x1), y0: Math.min(bb.y0, sb.y0), y1: Math.max(bb.y1, sb.y1) };
            curHull = convexHull(cur.flatMap(s => s.pts));
        }
    }
    clusters.push(cur);
    return { clusters, merges, scale };
}

export function segmentStrokes(strokes) {
    if (!strokes.length) return [];
    const scale = inkScale(strokes);
    const t = hwThresholds(scale);
    const sorted = [...strokes].sort((a, b) => {
        let ax = 0, bx = 0;
        for (const p of a.pts) ax += p.x;
        for (const p of b.pts) bx += p.x;
        return ax / a.pts.length - bx / b.pts.length;
    });

    const clusters = [];
    let cur = [sorted[0]];
    let bb = strokeBBox(sorted[0].pts);
    let curHull = convexHull(sorted[0].pts);

    for (let i = 1; i < sorted.length; i++) {
        const s = sorted[i];
        const sb = strokeBBox(s.pts);
        const gap = sb.x0 - bb.x1;
        const toRight = gap >= t.gap;

        let touches = (!toRight && strokeCrossesCluster(s, cur));
        if (!toRight && !touches) {
            const thr = hullTouchThreshold(s.pts, scale);
            for (const p of s.pts) {
                if (ptHullDist(p, curHull) <= thr) { touches = true; break; }
            }
        }

        if (toRight || !touches) {
            clusters.push(cur);
            cur = [s];
            bb = sb;
            curHull = convexHull(s.pts);
        } else {
            cur.push(s);
            bb = {
                x0: Math.min(bb.x0, sb.x0), x1: Math.max(bb.x1, sb.x1),
                y0: Math.min(bb.y0, sb.y0), y1: Math.max(bb.y1, sb.y1),
            };
            curHull = convexHull(cur.flatMap(s => s.pts));
        }
    }
    clusters.push(cur);
    return clusters;
}

/** Axis-aligned bbox of every point in a character cluster. */
export function clusterBBox(cluster) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of cluster) {
        for (const p of s.pts) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
        }
    }
    return { minX, minY, maxX, maxY };
}

/**
 * Group left-to-right character clusters into words.
 * A space is a horizontal px gap of at least HW_WORD_GAP between neighbouring
 * character boxes — same idea as justidraw, not a % of letter size.
 *
 * @param {Array<Array<{pts: Array<{x:number, y:number}>}>>} clusters
 * @returns {Array<Array<Array<{pts: Array<{x:number, y:number}>}>>>} words
 */
export function segmentWords(clusters) {
    if (!clusters.length) return [];
    if (clusters.length === 1) return [clusters];
    const scale = inkScale(clusters.flat());
    const wordGap = hwThresholds(scale).wordGap;
    const boxes = clusters.map(clusterBBox);
    const words = [];
    let word = [clusters[0]];
    for (let i = 1; i < clusters.length; i++) {
        if (boxes[i].minX - boxes[i - 1].maxX >= wordGap) {
            words.push(word);
            word = [];
        }
        word.push(clusters[i]);
    }
    words.push(word);
    return words;
}

/**
 * Screen-space guide: vertical line just past the rightmost character cluster.
 * Starting a stroke to the right of `x` is a new letter (`gap >= HW_GAP * scale`).
 */
export function letterSplitGuide(strokes) {
    if (!strokes?.length) return null;
    const clusters = segmentStrokes(strokes);
    if (!clusters.length) return null;
    const box = clusterBBox(clusters[clusters.length - 1]);
    const gap = hwThresholds(inkScale(strokes)).gap;
    return { x: box.maxX + gap, y0: box.minY, y1: box.maxY, gap, box };
}

/** Drop hull vertices that are closer than `minEdgePx` or nearly collinear. */
function collapseHull(hull, minEdgePx = 10, collinearEps = 0.12) {
    if (hull.length <= 3) return hull;
    const collapsed = [hull[0]];
    for (let i = 1; i < hull.length; i++) {
        const prev = collapsed[collapsed.length - 1];
        const p = hull[i];
        const dx = p.x - prev.x, dy = p.y - prev.y;
        if (dx * dx + dy * dy < minEdgePx * minEdgePx) continue;
        collapsed.push(p);
    }
    if (collapsed.length > 1) {
        const a = collapsed[0], b = collapsed[collapsed.length - 1];
        const dx = a.x - b.x, dy = a.y - b.y;
        if (dx * dx + dy * dy < minEdgePx * minEdgePx) collapsed.pop();
    }
    const out = [];
    const n = collapsed.length;
    for (let i = 0; i < n; i++) {
        const prev = collapsed[(i + n - 1) % n];
        const cur = collapsed[i];
        const next = collapsed[(i + 1) % n];
        const v1x = cur.x - prev.x, v1y = cur.y - prev.y;
        const v2x = next.x - cur.x, v2y = next.y - cur.y;
        const len1 = Math.hypot(v1x, v1y) || 1;
        const len2 = Math.hypot(v2x, v2y) || 1;
        const cross = (v1x / len1) * (v2y / len2) - (v1y / len1) * (v2x / len2);
        if (Math.abs(cross) >= collinearEps) out.push(cur);
    }
    return out.length ? out : collapsed;
}

function strokesClosed(strokes, closePx = 28) {
    if (!strokes.length) return false;
    const firstPts = strokes[0].pts;
    const lastPts = strokes[strokes.length - 1].pts;
    if (!firstPts.length || !lastPts.length) return false;
    const a = firstPts[0], b = lastPts[lastPts.length - 1];
    const dx = a.x - b.x, dy = a.y - b.y;
    return dx * dx + dy * dy <= closePx * closePx;
}

/**
 * True when ink is a closed triangle (1–3 strokes, 3-gon hull).
 * Used to spawn a prism without writing `prism.
 */
export function looksLikeTriangle(strokes) {
    if (!strokes?.length || strokes.length > 3) return false;
    const pts = [];
    for (const s of strokes) {
        for (const p of s.pts) pts.push(p);
    }
    if (pts.length < 3) return false;
    const scale = inkScale(strokes);
    if (!strokesClosed(strokes, 28 * scale)) return false;
    const hull = collapseHull(convexHull(pts), 10 * scale);
    if (hull.length !== 3) return false;
    const [a, b, c] = hull;
    const area = Math.abs((a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y)) / 2);
    return area > 80 * scale * scale;
}
