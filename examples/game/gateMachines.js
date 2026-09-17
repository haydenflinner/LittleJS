/**
 * Physics dispatch machines: transistors (gates) instead of function boxes.
 *
 * Each transistor dumps into wall-funnel pockets so tokens rest where a hand
 * already knows to grab. Empty pokes no-op. Lava lives only on discard floors
 * that loopers never cross.
 *
 * NAND: series gates. Poke 1 into out, drop 0 through a then b; it
 * overwrites iff both controls are 1. Keep-right pockets chain a → b → out.
 * Mux: two gates sharing a keep-left side. One is inverted so sel=1 keeps b
 * without a Not. Both keep pockets are always poked to out.
 * DMux: one gate routes `in` into left/right pockets; both outs are preloaded
 * with 0 so a silent pocket still leaves a bit.
 */
const SETTLE = 1.55;
const LOOPER_HUES = [
    0.00, 0.35, 0.62, 0.12, 0.50, 0.82, 0.22, 0.72,
];

function snap(type, pos, size, extra = {}) {
    return {
        type,
        pos: { x: pos.x, y: pos.y },
        size: { x: size.x, y: size.y },
        angle: 0,
        velocity: { x: 0, y: 0 },
        angularVelocity: 0,
        ghost: false,
        anchored: false,
        cantBePoked: false,
        ...extra,
    };
}

function inPort(name, pos, inValue) {
    const extra = { paramName: name, pinned: true };
    if (inValue !== undefined) extra.inValue = inValue;
    return snap('in', pos, { x: 1.4, y: 1.4 }, extra);
}

function outPort(name, pos) {
    return snap('out', pos, { x: 1.4, y: 1.4 }, { paramName: name, pinned: true });
}

function gateSnap(pos, invert = false) {
    return snap('gate', pos, { x: 2.4, y: 1.8 }, {
        pinned: true,
        invert: !!invert,
        chute: true,
        modeSign: 1,
        inQueues: { dir: null },
    });
}

function valueSnap(pos, value) {
    return snap('value', pos, { x: 0.7, y: 0.5 }, {
        value,
        pinned: true,
        homePosition: { x: pos.x, y: pos.y },
        homeAngle: 0,
    });
}

function listSnap(pos) {
    return snap('list', pos, { x: 1.8, y: 1.8 }, { items: [], pinned: true });
}

function lineExtra(p1, p2) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    return {
        angle: -Math.atan2(dy, dx),
        worldP1: { x: p1.x, y: p1.y },
        worldP2: { x: p2.x, y: p2.y },
    };
}

function lavaSnap(p1, p2) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.max(0.1, Math.hypot(dx, dy));
    return snap('drawn-lava',
        { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
        { x: len, y: 0.3 },
        lineExtra(p1, p2),
    );
}

function wallSnap(p1, p2) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.max(0.1, Math.hypot(dx, dy));
    return snap('drawn-wall',
        { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
        { x: len, y: 0.3 },
        { ...lineExtra(p1, p2), isDragThroughWall: true },
    );
}

/**
 * Left/right wall pockets under a gate. `keep` is 'left', 'right', or 'both'.
 * Discard floors get lava; keep floors get a list the loopers grab from.
 */
function transistorBins(gate, keep = 'both') {
    const cx = gate.pos.x, cy = gate.pos.y;
    const floorY = cy - 3.35;
    const peakY = cy - 0.92;
    const leftX = cx - 3.15;
    const rightX = cx + 3.15;
    const walls = [];
    const add = (a, b) => walls.push(wallSnap(a, b));
    add({ x: cx, y: peakY }, { x: leftX + 0.2, y: floorY + 0.1 });
    add({ x: cx, y: peakY }, { x: rightX - 0.2, y: floorY + 0.1 });
    add({ x: leftX - 1.15, y: floorY }, { x: leftX + 1.05, y: floorY });
    add({ x: leftX - 1.15, y: floorY }, { x: leftX - 1.15, y: floorY + 1.65 });
    add({ x: rightX - 1.05, y: floorY }, { x: rightX + 1.15, y: floorY });
    add({ x: rightX + 1.15, y: floorY }, { x: rightX + 1.15, y: floorY + 1.65 });
    const leftList = keep === 'right' ? null : listSnap({ x: leftX - 0.05, y: floorY + 0.95 });
    const rightList = keep === 'left' ? null : listSnap({ x: rightX + 0.05, y: floorY + 0.95 });
    const lava = [];
    if (keep === 'left') lava.push(lavaSnap({ x: rightX - 0.8, y: floorY + 0.08 }, { x: rightX + 0.8, y: floorY + 0.08 }));
    if (keep === 'right') lava.push(lavaSnap({ x: leftX - 0.8, y: floorY + 0.08 }, { x: leftX + 0.8, y: floorY + 0.08 }));
    return {
        extras: [...walls, ...lava, leftList, rightList].filter(Boolean),
        leftList,
        rightList,
    };
}

function gateDir(gate) {
    return { x: gate.pos.x - gate.size.x / 2 - 0.04, y: gate.pos.y };
}

function listFront(list) {
    const r = Math.min(list.size.x, list.size.y) / 2;
    return { x: list.pos.x - r / 2, y: list.pos.y - r / 2 };
}

function bucket(t = 0.2) { return { events: [], spawns: [], t }; }

function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return Math.max(0.5, d / 12);
}

function stroke(points, t0, tool, travel, hold) {
    const events = [];
    const segs = Math.max(1, points.length - 1);
    const per = travel / segs;
    events.push({
        x: points[0].x, y: points[0].y, dt: 0,
        isPressed: true, isReleased: false, timestamp: t0, mouseHeld: true, tool,
    });
    let t = t0;
    for (let s = 0; s < segs; s++) {
        const a = points[s], b = points[s + 1] || a;
        const steps = Math.max(6, Math.round(per * 60));
        for (let i = 1; i <= steps; i++) {
            const u = i / steps;
            t = t0 + s * per + u * per;
            events.push({
                x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u,
                dt: per / steps, isPressed: false, isReleased: false,
                timestamp: t, mouseHeld: true,
            });
        }
    }
    const holdSteps = Math.max(4, Math.round(hold * 60));
    const last = points[points.length - 1];
    for (let i = 1; i <= holdSteps; i++) {
        t += hold / holdSteps;
        events.push({
            x: last.x, y: last.y, dt: hold / holdSteps,
            isPressed: false, isReleased: false, timestamp: t, mouseHeld: true,
        });
    }
    events.push({
        x: last.x, y: last.y, dt: 0,
        isPressed: false, isReleased: true, timestamp: t + 0.02, mouseHeld: false,
    });
    return events;
}

function appendStroke(b, points, tool, travel, hold, gap = 0.15) {
    const t0 = b.t + gap;
    b.events.push(...stroke(points, t0, tool, travel, hold));
    b.t = t0 + travel + hold + 0.05;
    return t0;
}

function waitOn(b, t) {
    b.t = Math.max(b.t, typeof t === 'number' ? t : (t?.t ?? 0));
}

/** Poke a control bit onto a gate's left dir port, coming from above so we miss catchers. */
function pokeDir(b, src, gate, tool = 'poke') {
    const dir = gateDir(gate);
    const hold = { x: dir.x + 0.35, y: dir.y };
    const viaY = Math.max(src.pos.y, gate.pos.y) + 2.4;
    const pts = [
        src.pos,
        { x: src.pos.x, y: viaY },
        { x: hold.x, y: viaY },
        hold,
    ];
    return appendStroke(b, pts, tool, pathLen(pts), 0.4);
}

/** Drag a value onto the gate body (not the dir port) and release so it is thrust. */
function dropThrough(b, src, gate, tool = 'copy-grab') {
    const top = { x: gate.pos.x + 0.15, y: gate.pos.y + 1.35 };
    const body = { x: gate.pos.x + 0.15, y: gate.pos.y };
    const pts = [
        src.pos,
        { x: src.pos.x, y: top.y },
        top,
        body,
    ];
    return appendStroke(b, pts, tool, pathLen(pts), 0.2);
}

function dragTo(b, from, to, tool, hold = 0.45) {
    const pts = [from, { x: from.x, y: to.y }, { x: to.x - 1.2, y: to.y }, to];
    return appendStroke(b, pts, tool, pathLen(pts), hold);
}

/** Arc above the transistors so a carry never gets a second gate shove. */
function dragOver(b, from, to, tool, hold = 0.45, ceiling) {
    const top = ceiling ?? Math.max(from.y, to.y) + 2.8;
    const pts = [from, { x: from.x, y: top }, { x: to.x, y: top }, to];
    return appendStroke(b, pts, tool, pathLen(pts), hold);
}

function makeRec(b, hue, loop) {
    const pressTools = {};
    for (const e of b.events) {
        if (e.isPressed && e.tool) pressTools[String(e.timestamp)] = e.tool;
    }
    return {
        mouseEvents: b.events,
        spawnEvents: b.spawns,
        loopDuration: loop,
        sourceDuration: loop,
        startTotalTime: 0,
        trailHue: hue,
        pressTools,
    };
}

function snapshotWithLoopers(objects, recs, loop) {
    const used = recs.filter((r) => r.mouseEvents.length);
    let need = loop;
    for (const r of used) {
        for (const e of r.mouseEvents) if ((e.timestamp ?? 0) > need) need = e.timestamp;
        for (const e of r.spawns || r.spawnEvents || []) if ((e.timestamp ?? 0) > need) need = e.timestamp;
    }
    need += 1.6;
    for (const r of used) {
        r.loopDuration = need;
        r.sourceDuration = need;
    }
    const pedals = used.map((r, i) => ({
        id: i, state: 'playing', hue: r.trailHue, recordingIndex: i, loopBars: null,
    }));
    pedals.push({ id: used.length, state: 'empty', hue: null, recordingIndex: null, loopBars: null });
    return {
        version: 1,
        recordings: { currentEvents: [], allRecordings: used, spawnEvents: [] },
        time: { barNumber: 0, currentBarTime: 0, totalTime: 0, barDuration: need },
        objects,
        springs: [],
        looperState: { pedals, nextId: used.length + 1, nextHueIndex: used.length },
    };
}

function pushRec(recs, b, loop) {
    if (!b.events.length) return;
    recs.push(makeRec(b, LOOPER_HUES[recs.length % LOOPER_HUES.length], loop));
}

function portsColumn(names, x, y0, dy, demo) {
    return names.map((name, i) => inPort(name, { x, y: y0 - i * dy }, demo?.[name]));
}

function named(objs) {
    const m = {};
    for (const o of objs) if (o.paramName) m[o.paramName] = o;
    return m;
}

/**
 * NAND = series NMOS to dump 0 onto a default-1 out.
 * Latch a then b, poke 1 into out, drop 0 through gateA, wait for the keep
 * pocket, drop that onto gateB, then poke B's keep pocket onto out.
 */
export function buildNandGateSnapshot(demo = {}) {
    const inNames = ['a', 'b'];
    const inObjs = portsColumn(inNames, 5.5, 14.4, 2.8, demo);
    const ins = named(inObjs);
    const gateA = gateSnap({ x: 16.8, y: 12.4 });
    const gateB = gateSnap({ x: 27.2, y: 12.4 });
    const binsA = transistorBins(gateA, 'right');
    const binsB = transistorBins(gateB, 'right');
    const out = outPort('out', { x: 36.2, y: 12.4 });
    const one = valueSnap({ x: 8.0, y: 16.2 }, 1);
    const zero = valueSnap({ x: 9.6, y: 16.2 }, 0);
    const objects = [...inObjs, gateA, gateB, out, one, zero, ...binsA.extras, ...binsB.extras];
    const recs = [];
    const LOOP = 8;
    const roof = 16.8;

    const ha = bucket(0.2);
    const hb = bucket(0.25);
    pokeDir(ha, ins.a, gateA, 'poke');
    pokeDir(hb, ins.b, gateB, 'poke');
    const latched = Math.max(ha.t, hb.t);

    const h1 = bucket(latched + 0.15);
    dragOver(h1, one.pos, out.pos, 'copy-grab', 0.7, roof);

    const h0 = bucket(Math.max(h1.t, latched) + 0.2);
    dropThrough(h0, zero, gateA, 'copy-grab');
    h0.t += SETTLE;
    dropThrough(h0, { pos: listFront(binsA.rightList) }, gateB, 'poke');
    h0.t += SETTLE;
    dragOver(h0, listFront(binsB.rightList), out.pos, 'poke', 0.7, roof);

    pushRec(recs, ha, LOOP);
    pushRec(recs, hb, LOOP);
    pushRec(recs, h1, LOOP);
    pushRec(recs, h0, LOOP);
    return snapshotWithLoopers(objects, recs, LOOP);
}

/**
 * Mux: sel latches a normal gate (keeps a on left when sel=0) and an inverted
 * gate (keeps b on left when sel=1). Both keep pockets are always poked to out.
 */
export function buildMuxGateSnapshot(demo = {}, portNames = {}) {
    const selN = portNames.sel || 'sel';
    const aN = portNames.a || 'a';
    const bN = portNames.b || 'b';
    const outN = portNames.out || 'out';
    // HDL is a,b,sel; Mimas is sel,a,b. Honor the given in-order if provided.
    const inOrder = portNames.inOrder || [selN, aN, bN];
    const inObjs = portsColumn(inOrder, 5.5, 15.2, 2.6, demo);
    const ins = named(inObjs);
    const gateA = gateSnap({ x: 16.8, y: 12.4 }, false);
    const gateB = gateSnap({ x: 27.2, y: 12.4 }, true);
    const binsA = transistorBins(gateA, 'left');
    const binsB = transistorBins(gateB, 'left');
    const out = outPort(outN, { x: 36.2, y: 12.4 });
    const objects = [...inObjs, gateA, gateB, out, ...binsA.extras, ...binsB.extras];
    const recs = [];
    const LOOP = 8;
    const roof = 16.8;

    const hs = bucket(0.2);
    pokeDir(hs, ins[selN], gateA, 'poke');
    pokeDir(hs, ins[selN], gateB, 'copy-grab');

    const ha = bucket();
    waitOn(ha, hs.t + 0.15);
    dropThrough(ha, ins[aN], gateA, 'poke');

    const hb = bucket();
    waitOn(hb, hs.t + 0.2);
    dropThrough(hb, ins[bN], gateB, 'poke');

    const joinT = Math.max(ha.t, hb.t) + SETTLE;
    const hcA = bucket(joinT);
    dragOver(hcA, listFront(binsA.leftList), out.pos, 'poke', 0.7, roof);
    const hcB = bucket(joinT + 0.35);
    dragOver(hcB, listFront(binsB.leftList), out.pos, 'poke', 0.7, roof);

    pushRec(recs, hs, LOOP);
    pushRec(recs, ha, LOOP);
    pushRec(recs, hb, LOOP);
    pushRec(recs, hcA, LOOP);
    pushRec(recs, hcB, LOOP);
    return snapshotWithLoopers(objects, recs, LOOP);
}

/**
 * DMux: preload both outs with 0, then route `in` left (a) or right (b).
 * Both pockets are keep-sides; empty pokes leave the preloaded 0 in place.
 */
export function buildDmuxGateSnapshot(demo = {}) {
    const inObjs = portsColumn(['in', 'sel'], 5.5, 15.0, 3.2, demo);
    const ins = named(inObjs);
    const gate = gateSnap({ x: 20.2, y: 12.4 });
    const bins = transistorBins(gate, 'both');
    const outA = outPort('a', { x: 34.2, y: 14.2 });
    const outB = outPort('b', { x: 34.2, y: 10.2 });
    const zero = valueSnap({ x: 8.0, y: 16.2 }, 0);
    const objects = [...inObjs, gate, outA, outB, zero, ...bins.extras];
    const recs = [];
    const LOOP = 8;
    const roof = 16.8;

    const hz = bucket(0.2);
    dragOver(hz, zero.pos, outA.pos, 'copy-grab', 0.55, roof);
    dragOver(hz, zero.pos, outB.pos, 'copy-grab', 0.55, roof);

    const hs = bucket(0.25);
    pokeDir(hs, ins.sel, gate, 'poke');

    const hin = bucket();
    waitOn(hin, Math.max(hs.t, hz.t) + 0.15);
    dropThrough(hin, ins.in, gate, 'poke');
    hin.t += SETTLE;
    dragOver(hin, listFront(bins.leftList), outA.pos, 'poke', 0.7, roof);
    dragOver(hin, listFront(bins.rightList), outB.pos, 'poke', 0.7, roof);

    pushRec(recs, hz, LOOP);
    pushRec(recs, hs, LOOP);
    pushRec(recs, hin, LOOP);
    return snapshotWithLoopers(objects, recs, LOOP);
}
