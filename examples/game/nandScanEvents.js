/**
 * Place-scan event coalescing / ranking. No DOM — unit-tested from node.
 * Snap kinds: overview, poke-started, entered-param, exited-param,
 * out-ready, out-popped, out-received, floor, extra.
 */

export const EVENT_RANK = {
    overview: 0,
    floor: 1,
    'out-received': 1,
    'poke-started': 2,
    'entered-param': 3,
    extra: 3,
    'exited-param': 4,
    'out-popped': 5,
    'out-ready': 6,
};

export const MAX_EVENTS_PER_PLACE = 40;

export function coalesceEvents(events, dist = 2, dt = 0.12) {
    const out = [];
    for (const e of events || []) {
        const prev = out[out.length - 1];
        if (prev && prev.kind === e.kind
            && Math.hypot((e.x ?? 0) - (prev.x ?? 0), (e.y ?? 0) - (prev.y ?? 0)) < dist
            && (e.t ?? 0) - (prev.t ?? 0) < dt) continue;
        out.push(e);
    }
    return out;
}

/** Keep the most important events, preserving original time order. */
export function capEvents(events, max = MAX_EVENTS_PER_PLACE) {
    if (!max || !events || events.length <= max) return events || [];
    const scored = events.map((e, i) => ({ i, rank: EVENT_RANK[e.kind] ?? 5 }));
    scored.sort((a, b) => a.rank - b.rank || a.i - b.i);
    const keep = new Set();
    for (const s of scored) {
        if (keep.size >= max) break;
        keep.add(s.i);
    }
    return events.filter((_, i) => keep.has(i));
}
