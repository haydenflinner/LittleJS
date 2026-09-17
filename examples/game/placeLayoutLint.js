/**
 * Port-clearance lint for Place CAD. Humans leave a visible gap between
 * one piece's out and the next's in; this is that check as numbers.
 *
 * Snapshot objects (nand2tetris) or live objects with `_portLayout()`.
 * Do not thicken collision boxes to pass this — move the pieces.
 * No LittleJS import so Node unit tests can run it.
 */

/** Matches evalWorld.REPLAY_GRAB_RADIUS. Two grabs plus slack. */
export const GRAB_RADIUS = 0.7;
export const PORT_CLEAR_MIN = GRAB_RADIUS * 2 + 0.2;
const SLOT_R = 0.26;
const IN_EDGE = SLOT_R * 1.6;
const OUT_EDGE = IN_EDGE + 0.5;

function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function objId(o, i) {
    if (o.__lintId != null) return o.__lintId;
    const x = o.pos?.x ?? o.x;
    const y = o.pos?.y ?? o.y;
    return `${o.type || o.kind}:${o.label || o.paramName || ''}:${x}:${y}:${i}`;
}

function slotSpacing(count, sizeY) {
    return Math.min(0.88, ((sizeY ?? 1.4) - 0.25) / Math.max(1, count));
}

/** Ports for a snapshot object (no Box2D). */
export function portsFromSnapshot(o, i = 0) {
    const id = objId(o, i);
    const label = o.label || o.paramName || o.moduleDef?.name || o.type;
    const pos = o.pos || { x: o.x, y: o.y };
    const size = o.size || { x: o.w ?? 1.4, y: o.h ?? 1.4 };
    if (o.type === 'in') {
        return [{ id, obj: o, label, side: 'in', name: o.paramName || 'in', x: pos.x, y: pos.y }];
    }
    if (o.type === 'out') {
        return [{ id, obj: o, label, side: 'out', name: o.paramName || 'out', x: pos.x, y: pos.y }];
    }
    const hw = size.x / 2;
    const inX = IN_EDGE;
    const outX = OUT_EDGE;
    if (o.type === 'function' && Array.isArray(o.params)) {
        const n = o.params.length;
        const sp = slotSpacing(n, size.y);
        const ins = o.params.map((name, k) => ({
            id, obj: o, label, side: 'in', name,
            x: pos.x - hw + inX,
            y: pos.y + ((n - 1) / 2 - k) * sp,
        }));
        return [...ins, {
            id, obj: o, label, side: 'out', name: 'out',
            x: pos.x + hw - outX, y: pos.y,
        }];
    }
    if (o.type === 'gate') {
        const hw = size.x / 2;
        return [{
            id, obj: o, label: o.invert ? 'gate~' : 'gate', side: 'in', name: 'dir',
            x: pos.x - hw - 0.04, y: pos.y,
        }];
    }
    if (o.type === 'module' && o.moduleDef) {
        const insN = o.moduleDef.inPorts || [];
        const outsN = o.moduleDef.outPorts || [];
        const n = Math.max(insN.length, outsN.length, 1);
        const sp = slotSpacing(n, size.y);
        const ins = insN.map((name, k) => ({
            id, obj: o, label, side: 'in', name,
            x: pos.x - hw + inX,
            y: pos.y + ((insN.length - 1) / 2 - k) * sp,
        }));
        const outs = outsN.map((name, k) => ({
            id, obj: o, label, side: 'out', name,
            x: pos.x + hw - outX,
            y: pos.y + ((outsN.length - 1) / 2 - k) * sp,
        }));
        return [...ins, ...outs];
    }
    return [];
}

/** Ports for a live Logical* object. */
export function portsFromLive(o, i = 0) {
    if (typeof o._portLayout === 'function') {
        const id = objId(o, i);
        const label = o.label || o.paramName || o.moduleDef?.name || o.type;
        const { inSlots = [], outSlots = [] } = o._portLayout();
        return [
            ...inSlots.map((s) => ({
                id, obj: o, label, side: 'in', name: s.name,
                x: s.pos.x, y: s.pos.y,
            })),
            ...outSlots.map((s) => ({
                id, obj: o, label, side: 'out', name: s.name,
                x: s.pos.x, y: s.pos.y,
            })),
        ];
    }
    return portsFromSnapshot(o, i);
}

export function collectPorts(objects, live = false) {
    const fn = live ? portsFromLive : portsFromSnapshot;
    return objects.flatMap((o, i) => fn(o, i));
}

function outInHits(ports, minDist) {
    const hits = [];
    for (const a of ports) {
        if (a.side !== 'out') continue;
        for (const b of ports) {
            if (b.side !== 'in' || a.id === b.id) continue;
            const d = dist(a, b);
            if (d < minDist) {
                hits.push({
                    kind: 'out-in-scrape',
                    d: +d.toFixed(3),
                    min: minDist,
                    from: `${a.label}.${a.name}`,
                    to: `${b.label}.${b.name}`,
                    a: { x: +a.x.toFixed(2), y: +a.y.toFixed(2) },
                    b: { x: +b.x.toFixed(2), y: +b.y.toFixed(2) },
                    note: 'out of one piece is inside grab range of another piece\'s in — move them (do not pad the in-face)',
                });
            }
        }
    }
    return hits;
}

/** Same-label bit-picks in a horizontal row (the Mux8 scrape). */
function bitRowHits(objects) {
    const bits = {};
    for (const o of objects) {
        const lab = o.label;
        if (!lab || !/^bit\d+$/.test(lab)) continue;
        const pos = o.pos || { x: o.x, y: o.y };
        (bits[lab] ||= []).push(pos);
    }
    const hits = [];
    for (const [lab, pts] of Object.entries(bits)) {
        if (pts.length < 2) continue;
        const ys = new Set(pts.map((p) => +p.y.toFixed(1)));
        const xs = new Set(pts.map((p) => +p.x.toFixed(1)));
        if (ys.size === 1 && xs.size > 1) {
            hits.push({
                kind: 'bit-row',
                label: lab,
                n: pts.length,
                y: pts[0].y,
                xs: pts.map((p) => p.x),
                note: `${lab} pieces share a y — stack them vertically so out is not against the next in`,
            });
        }
    }
    return hits;
}

function nearestPort(ports, x, y, side = null) {
    let best = null, bestD = Infinity;
    for (const p of ports) {
        if (side && p.side !== side) continue;
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) { bestD = d; best = p; }
    }
    return best;
}

function splitStrokes(events) {
    const strokes = [];
    let cur = [];
    for (const e of events || []) {
        if (e.isPressed) {
            if (cur.length) strokes.push(cur);
            cur = [e];
        } else {
            cur.push(e);
            if (e.isReleased) {
                strokes.push(cur);
                cur = [];
            }
        }
    }
    if (cur.length) strokes.push(cur);
    return strokes;
}

/**
 * Flag stroke samples that pass through a foreign in-slot's grab.
 * Source (first press) and dest (last point) objects are ignored.
 * Split on press/release — one recording can feed several ports.
 */
export function lintStrokes(objects, recordings, opts = {}) {
    const minDist = opts.minDist ?? PORT_CLEAR_MIN;
    const live = !!opts.live;
    const ports = collectPorts(objects, live);
    const hits = [];
    for (const rec of recordings || []) {
        for (const ev of splitStrokes(rec.mouseEvents)) {
            if (ev.length < 4) continue;
            const first = ev.find((e) => e.isPressed) || ev[0];
            const last = ev[ev.length - 1];
            const src = nearestPort(ports, first.x, first.y);
            const dest = nearestPort(ports, last.x, last.y, 'in') || nearestPort(ports, last.x, last.y);
            const skip = new Set([src?.id, dest?.id].filter(Boolean));
            const step = Math.max(1, Math.floor(ev.length / 40));
            let flagged = false;
            for (let i = 0; i < ev.length && !flagged; i += step) {
                const e = ev[i];
                for (const p of ports) {
                    if (p.side !== 'in' || skip.has(p.id)) continue;
                    const d = Math.hypot(p.x - e.x, p.y - e.y);
                    if (d < minDist) {
                        hits.push({
                            kind: 'stroke-scrape',
                            d: +d.toFixed(3),
                            t: +(e.timestamp ?? 0).toFixed(2),
                            port: `${p.label}.${p.name}`,
                            xy: { x: +e.x.toFixed(2), y: +e.y.toFixed(2) },
                            note: 'stroke passes through a foreign in-slot — go around, do not drag along sibling ports',
                        });
                        flagged = true;
                        break;
                    }
                }
            }
        }
    }
    return hits;
}

export function lintPlaceLayout(objects, recordings = [], opts = {}) {
    const minDist = opts.minDist ?? PORT_CLEAR_MIN;
    const live = !!opts.live;
    const ports = collectPorts(objects, live);
    const hits = [
        ...outInHits(ports, minDist),
        ...bitRowHits(objects),
    ];
    const warnings = (opts.strokes !== false && recordings?.length)
        ? lintStrokes(objects, recordings, { ...opts, minDist })
        : [];
    return {
        ok: hits.length === 0,
        nPorts: ports.length,
        minDist,
        hits,
        warnings,
    };
}

/** Live Eval World: objectRegistry objects + current recordings. */
export function lintLiveWorld(objects, recordings, opts = {}) {
    return lintPlaceLayout(objects, recordings, { ...opts, live: true });
}
