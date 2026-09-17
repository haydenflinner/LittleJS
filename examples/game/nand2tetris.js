/**
 * Project 01 chips from nand2tetris, built from NAND only.
 *
 * Each CHIP is both:
 *   - a pure function (evalChip) used when the Place is embedded as a module
 *   - a Place snapshot: NAND / Mux / DMux are transistor machines (gates);
 *     other chips show HDL PARTS as nested modules

 *
 * 16-bit buses are integers 0..65535 (LSB = bit 0) or arrays of 0/1.
 * 1-bit values are 0 or 1 (true/false accepted).
 *
 * Loopers are row-wise: one hand per first-column move. Shared in-port grabs
 * serialize; travel stays parallel. Last arriver at a gate carries onward;
 * idle hands skip ahead to the next column instead of spawning a new looper.
 */

import {
    buildNandGateSnapshot, buildMuxGateSnapshot, buildDmuxGateSnapshot,
} from './gateMachines.js';

export const NAND2TETRIS_LAYOUT_VERSION = 36;
export const NAND2TETRIS_TAG = 'nand2tetris';
export const DEMO_PLACE_NAME = 'Project 01';

export function bit(x) {
    if (x === 0 || x === false || x === '0' || x == null) return 0;
    if (Array.isArray(x)) return x.map(bit);
    return 1;
}

export function toBits(x, width) {
    if (Array.isArray(x)) {
        const out = new Array(width);
        for (let i = 0; i < width; i++) out[i] = bit(x[i] ?? 0);
        return out;
    }
    const n = Number(x) || 0;
    const out = new Array(width);
    for (let i = 0; i < width; i++) out[i] = (n >> i) & 1;
    return out;
}

export function fromBitsInt(bits) {
    let n = 0;
    for (let i = 0; i < bits.length; i++) n |= (bit(bits[i]) << i);
    return n;
}

function sameShape(a, b) {
    return Array.isArray(a) || Array.isArray(b);
}

function restoreBus(bits, asArray) {
    return asArray ? bits.map(bit) : fromBitsInt(bits);
}

function isWide(x) {
    if (Array.isArray(x)) return true;
    const n = Number(x);
    return Number.isFinite(n) && n !== 0 && n !== 1;
}

/** Primitive: NAND. Element-wise on arrays / 16-bit ints; 0/1 stay 1-bit. */
export function nand(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
        const aa = Array.isArray(a) ? a : null;
        const bb = Array.isArray(b) ? b : null;
        const n = aa ? aa.length : bb.length;
        const out = new Array(n);
        for (let i = 0; i < n; i++) out[i] = nand(aa ? aa[i] : a, bb ? bb[i] : b);
        return out;
    }
    if (isWide(a) || isWide(b)) return map16(a, b, (x, y) => nand(x, y));
    return 1 - (bit(a) & bit(b));
}

export function Not(inn) { return nand(inn, inn); }
export function And(a, b) { return Not(nand(a, b)); }
export function Or(a, b) { return nand(Not(a), Not(b)); }
export function Xor(a, b) { return Or(And(a, Not(b)), And(b, Not(a))); }
export function Mux(a, b, sel) { return Or(And(a, Not(sel)), And(b, sel)); }
export function DMux(inn, sel) {
    return { a: And(inn, Not(sel)), b: And(inn, sel) };
}

function map16(a, b, fn) {
    const asArr = sameShape(a, b);
    const aa = toBits(a, 16);
    const bb = b === undefined ? null : toBits(b, 16);
    const out = new Array(16);
    for (let i = 0; i < 16; i++) out[i] = fn(aa[i], bb ? bb[i] : undefined);
    return restoreBus(out, asArr);
}

export function Not16(inn) { return map16(inn, undefined, (x) => Not(x)); }
export function And16(a, b) { return map16(a, b, And); }
export function Or16(a, b) { return map16(a, b, Or); }
export function Mux16(a, b, sel) { return map16(a, b, (ai, bi) => Mux(ai, bi, sel)); }

export function Or8Way(inn) {
    const bits = toBits(inn, 8);
    const o1 = Or(bits[0], bits[1]);
    const o2 = Or(bits[2], bits[3]);
    const o3 = Or(bits[4], bits[5]);
    const o4 = Or(bits[6], bits[7]);
    return Or(Or(o1, o2), Or(o3, o4));
}

function selBits(sel, width) {
    return toBits(sel, width);
}

export function Mux4Way16(a, b, c, d, sel) {
    const s = selBits(sel, 2);
    const out1 = Mux16(a, b, s[0]);
    const out2 = Mux16(c, d, s[0]);
    return Mux16(out1, out2, s[1]);
}

export function Mux8Way16(a, b, c, d, e, f, g, h, sel) {
    const s = selBits(sel, 3);
    const o1 = Mux16(a, b, s[0]);
    const o2 = Mux16(c, d, s[0]);
    const o3 = Mux16(e, f, s[0]);
    const o4 = Mux16(g, h, s[0]);
    const o5 = Mux16(o1, o2, s[1]);
    const o6 = Mux16(o3, o4, s[1]);
    return Mux16(o5, o6, s[2]);
}

export function DMux4Way(inn, sel) {
    const s = selBits(sel, 2);
    const { a: out1, b: out2 } = DMux(inn, s[1]);
    const lo = DMux(out1, s[0]);
    const hi = DMux(out2, s[0]);
    return { a: lo.a, b: lo.b, c: hi.a, d: hi.b };
}

export function DMux8Way(inn, sel) {
    const s = selBits(sel, 3);
    const { a: out1, b: out2 } = DMux(inn, s[2]);
    const lo = DMux4Way(out1, [s[0], s[1]]);
    const hi = DMux4Way(out2, [s[0], s[1]]);
    return { a: lo.a, b: lo.b, c: lo.c, d: lo.d, e: hi.a, f: hi.b, g: hi.c, h: hi.d };
}

/** Chip name → { inPorts, outPorts, demo, eval(inputs) } */
export const CHIP_SPECS = [
    { name: 'Nand', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 1, b: 1 },
        eval: (i) => ({ out: nand(i.a, i.b) }) },
    { name: 'Not', inPorts: ['in'], outPorts: ['out'], demo: { in: 0 },
        eval: (i) => ({ out: Not(i.in) }) },
    { name: 'And', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 1, b: 1 },
        eval: (i) => ({ out: And(i.a, i.b) }) },
    { name: 'Or', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 0, b: 1 },
        eval: (i) => ({ out: Or(i.a, i.b) }) },
    { name: 'Xor', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 1, b: 0 },
        eval: (i) => ({ out: Xor(i.a, i.b) }) },
    { name: 'Mux', inPorts: ['a', 'b', 'sel'], outPorts: ['out'], demo: { a: 0, b: 1, sel: 1 },
        eval: (i) => ({ out: Mux(i.a, i.b, i.sel) }) },
    { name: 'DMux', inPorts: ['in', 'sel'], outPorts: ['a', 'b'], demo: { in: 1, sel: 0 },
        eval: (i) => DMux(i.in, i.sel) },
    { name: 'Not16', inPorts: ['in'], outPorts: ['out'], demo: { in: 0 },
        eval: (i) => ({ out: Not16(i.in) }) },
    { name: 'And16', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 65535, b: 43690 },
        eval: (i) => ({ out: And16(i.a, i.b) }) },
    { name: 'Or16', inPorts: ['a', 'b'], outPorts: ['out'], demo: { a: 0, b: 1 },
        eval: (i) => ({ out: Or16(i.a, i.b) }) },
    { name: 'Mux16', inPorts: ['a', 'b', 'sel'], outPorts: ['out'], demo: { a: 0, b: 65535, sel: 1 },
        eval: (i) => ({ out: Mux16(i.a, i.b, i.sel) }) },
    { name: 'Or8Way', inPorts: ['in'], outPorts: ['out'], demo: { in: 0 },
        eval: (i) => ({ out: Or8Way(i.in) }) },
    { name: 'Mux4Way16', inPorts: ['a', 'b', 'c', 'd', 'sel'], outPorts: ['out'],
        demo: { a: 1, b: 2, c: 4, d: 8, sel: 2 },
        eval: (i) => ({ out: Mux4Way16(i.a, i.b, i.c, i.d, i.sel) }) },
    { name: 'Mux8Way16', inPorts: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'sel'], outPorts: ['out'],
        demo: { a: 1, b: 2, c: 4, d: 8, e: 16, f: 32, g: 64, h: 128, sel: 7 },
        eval: (i) => ({ out: Mux8Way16(i.a, i.b, i.c, i.d, i.e, i.f, i.g, i.h, i.sel) }) },
    { name: 'DMux4Way', inPorts: ['in', 'sel'], outPorts: ['a', 'b', 'c', 'd'],
        demo: { in: 1, sel: 2 },
        eval: (i) => DMux4Way(i.in, i.sel) },
    { name: 'DMux8Way', inPorts: ['in', 'sel'], outPorts: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
        demo: { in: 1, sel: 5 },
        eval: (i) => DMux8Way(i.in, i.sel) },
];

const CHIP_BY_NAME = Object.fromEntries(CHIP_SPECS.map(s => [s.name, s]));

/**
 * Live Place-scan slides (`nand-scan`) snap on world events (poke, param
 * enter/exit, out, floor). Extra absolute times (seconds from loop start)
 * still work, e.g. `{ DMux: [2.4, 4.5] }`.
 */
export const PLACE_SCAN_MOMENTS = ['begin', 'mid', 'returning'];
export const PLACE_SCAN_EXTRA = {};

export function momentsFromRecordings(recs) {
    let minT = Infinity, maxT = 0;
    for (const r of recs || []) {
        for (const e of r.mouseEvents || []) {
            const t = e.timestamp ?? 0;
            if (t < minT) minT = t;
            if (t > maxT) maxT = t;
        }
        for (const e of r.spawnEvents || []) {
            const t = e.timestamp ?? 0;
            if (t < minT) minT = t;
            if (t > maxT) maxT = t;
        }
    }
    if (!Number.isFinite(minT)) minT = 0.2;
    if (maxT < minT) maxT = minT + 1;
    return {
        begin: minT,
        mid: minT + (maxT - minT) * 0.45,
        returning: maxT + 0.45,
    };
}

export function resolvePlaceScanShots(chipName, recs) {
    const named = momentsFromRecordings(recs);
    const shots = PLACE_SCAN_MOMENTS.map((label) => ({ label, t: named[label] }));
    for (const raw of PLACE_SCAN_EXTRA[chipName] || []) {
        const t = Number(raw);
        if (!Number.isFinite(t)) continue;
        shots.push({ label: `t=${t.toFixed(2)}`, t });
    }
    shots.sort((a, b) => a.t - b.t || a.label.localeCompare(b.label));
    return shots;
}

export function getChipSpec(name) { return CHIP_BY_NAME[name] || null; }

export function evalChip(name, inputs) {
    const spec = CHIP_BY_NAME[name];
    if (!spec) throw new Error(`Unknown chip "${name}"`);
    return spec.eval(inputs || {});
}

export function registerNand2TetrisGlobals(globalObj = globalThis) {
    for (const spec of CHIP_SPECS) {
        if (spec.outPorts.length !== 1) continue;
        globalObj[`__evalWorld${spec.name}`] = (...args) => {
            const inputs = {};
            spec.inPorts.forEach((p, i) => { inputs[p] = args[i]; });
            return spec.eval(inputs)[spec.outPorts[0]];
        };
    }
    globalObj.__evalWorldNand = nand;
    for (let n = 0; n < 8; n++) {
        const i = n;
        globalObj[`__evalWorldBit${i}`] = (x) => Array.isArray(x) ? (x[i] ? 1 : 0) : (Number(x) >> i) & 1;
    }
}

// ── Snapshot builders (no Box2D; JSON the save-load system already understands) ─

function snap(type, pos, size, extra = {}) {
    // Omit color so deserialize keeps each type's constructor fill
    // (BODY_FUNCTION / BODY_IN / BODY_OUT / BODY_MODULE), not white.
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

function nandOp(pos) {
    return snap('function', pos, { x: 2.5 + PORT_OUT_PAD, y: 1.7 }, {
        params: ['a', 'b'],
        jsFuncName: '__evalWorldNand',
        label: 'nand',
        pinned: true,
        inQueues: { a: null, b: null },
    });
}

function inPort(name, pos, inValue) {
    const extra = { paramName: name };
    if (inValue !== undefined) extra.inValue = inValue;
    return snap('in', pos, { x: 1.4, y: 1.4 }, extra);
}

export function busInValue(chipName, port, v) {
    if (v === undefined) return undefined;
    const w = busWidth(chipName, port);
    return w ? toBits(v, w) : v;
}

function busWidth(chipName, port) {
    if (chipName === 'Or8Way' && port === 'in') return 8;
    const data16 = {
        Not16: ['in'], And16: ['a', 'b'], Or16: ['a', 'b'], Mux16: ['a', 'b'],
        Mux4Way16: ['a', 'b', 'c', 'd'], Mux8Way16: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    };
    return data16[chipName]?.includes(port) ? 16 : 0;
}

function outPort(name, pos) {
    return snap('out', pos, { x: 1.4, y: 1.4 }, { paramName: name });
}

function childModule(spec, levelId, pos) {
    const nSlots = Math.max(spec.inPorts.length, spec.outPorts.length, 1);
    return snap('module', pos, { x: 3.5 + PORT_OUT_PAD, y: Math.max(1.3, nSlots * 0.95 + 0.4) }, {
        moduleDef: {
            name: spec.name,
            levelId,
            inPorts: spec.inPorts.slice(),
            outPorts: spec.outPorts.slice(),
        },
        inQueues: Object.fromEntries(spec.inPorts.map(p => [p, null])),
        outQueues: Object.fromEntries(spec.outPorts.map(p => [p, []])),
        pinned: true,
    });
}

function valueBox(pos, value) {
    return snap('value', pos, { x: 0.7, y: 0.5 }, { value });
}

function bitOp(n, pos) {
    return snap('function', pos, { x: 2.2 + PORT_OUT_PAD, y: 1.4 }, {
        params: ['in'],
        jsFuncName: `__evalWorldBit${n}`,
        label: `bit${n}`,
        pinned: true,
        inQueues: { in: null },
    });
}

function emptySnapshot(objects, extras = {}) {
    return {
        version: 1,
        recordings: extras.recordings ?? null,
        time: extras.time ?? {},
        objects,
        springs: [],
        ...(extras.looperState ? { looperState: extras.looperState } : {}),
    };
}

function portsColumn(names, x, y0, dy, kind, demo) {
    return names.map((name, i) => {
        const pos = { x, y: y0 - i * dy };
        return kind === 'in' ? inPort(name, pos, demo?.[name]) : outPort(name, pos);
    });
}

function named(objs) {
    const m = {};
    for (const o of objs) if (o.paramName) m[o.paramName] = o;
    return m;
}

// Match LogicalFunctionObject / LogicalModuleObject._portLayout
const SLOT_R = 0.26;
const PORT_OUT_PAD = 0.5;
const IN_EDGE_X = SLOT_R * 1.6;
const OUT_EDGE_X = SLOT_R * 1.6 + PORT_OUT_PAD;
/** Vertical pitch for stacked bit-picks: body 1.4 + grab radius so out≠next in. */
const BIT_STACK_DY = 2.2;
const LOOPER_HUES = [
    0.00, 0.35, 0.62, 0.12, 0.50, 0.82, 0.22, 0.72,
    0.07, 0.44, 0.58, 0.18, 0.90, 0.28, 0.48, 0.68,
];

function slotPos(obj, side, name) {
        const hw = obj.size.x / 2;
        if (obj.type === 'function') {
            const n = obj.params.length;
            const spacing = Math.min(0.88, (obj.size.y - 0.25) / Math.max(1, n));
            if (side === 'out') return { x: obj.pos.x + hw - OUT_EDGE_X, y: obj.pos.y };
            const i = obj.params.indexOf(name);
            return { x: obj.pos.x - hw + IN_EDGE_X, y: obj.pos.y + ((n - 1) / 2 - i) * spacing };
        }
        const ports = side === 'in' ? obj.moduleDef.inPorts : obj.moduleDef.outPorts;
        const n = Math.max(obj.moduleDef.inPorts.length, obj.moduleDef.outPorts.length, 1);
        const spacing = Math.min(0.88, (obj.size.y - 0.25) / n);
        const i = ports.indexOf(name);
        const x = side === 'in' ? obj.pos.x - hw + IN_EDGE_X : obj.pos.x + hw - OUT_EDGE_X;
        return { x, y: obj.pos.y + ((ports.length - 1) / 2 - i) * spacing };
}

function leftOf(p) { return { x: p.x - 1.4, y: p.y }; }

function approachX(dest) {
    return (dest.pos?.x ?? 0) - (dest.size?.x ?? 2) / 2 - 1.2;
}

function farApproachX(dest) {
    return approachX(dest) - 2.4;
}

// Mouse-joint lag parks the box ~0.7 left of the cursor. Aim inside the body
// so that still overlaps the module instead of kissing the left lip and falling.
function destHold(dest, destPort) {
    if (!dest) return null;
    if (dest.type === 'out' || dest.type === 'in') return dest.pos;
    const to = slotPos(dest, 'in', destPort);
    return { x: to.x + 0.95, y: to.y };
}

/** Horizontal last mile at the slot's y, from well left of the body. A diagonal
 *  into the left face hits the wrong nearestInPort (usually the middle slot). */
function approachPts(from, dest, destPort, railX) {
    const to = destHold(dest, destPort);
    if (dest.type === 'out' || dest.type === 'in') {
        const ax = to.x - 1.4;
        return [from, { x: ax, y: from.y }, { x: ax, y: to.y }, to];
    }
    const ax = approachX(dest);
    const fx = railX ?? farApproachX(dest);
    // Vertical well left of the body. A vertical at `ax` scrapes sibling in-slots
    // and knocks out values that already seated on this module.
    return [from, { x: fx, y: from.y }, { x: fx, y: to.y }, { x: ax, y: to.y }, to];
}

// Second copy of an in-port: left into the margin, over a high/low rail that
// clears sibling in-ports and first-stage chips, then drop in the gap and
// approach the slot from the left. A +y via on the in-column hits the other
// in-ports; a horizontal at dest height hits the Not in front of the And.
function aroundPts(src, dest, destPort) {
    const from = src.pos;
    const to = destHold(dest, destPort);
    const marginX = Math.max(1.2, from.x - 2.4);
    const hw = (dest.size?.x ?? 3.5) / 2;
    const hh = (dest.size?.y ?? 2) / 2;
    const ax = dest.pos.x - hw - 1.2;
    const fx = ax - 2.4;
    const railY = dest.pos.y >= 16
        ? Math.min(21.8, dest.pos.y + hh + 2.2)
        : Math.max(1.5, dest.pos.y - hh - 2.2);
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

function levelPts(from, to) {
    return [from, { x: from.x, y: to.y }, leftOf(to), to];
}

function distTravel(a, b) {
    return Math.max(0.5, Math.hypot(b.x - a.x, b.y - a.y) / 12);
}

function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return Math.max(0.5, d / 12);
}

function stroke(points, t0, tool, travel, hold) {
    const events = [];
    const segs = points.length - 1;
    const per = travel / segs;
    events.push({
        x: points[0].x, y: points[0].y, dt: 0,
        isPressed: true, isReleased: false, timestamp: t0, mouseHeld: true, tool,
    });
    let t = t0;
    for (let s = 0; s < segs; s++) {
        const a = points[s], b = points[s + 1];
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

function bucket(t = 0.2) { return { events: [], spawns: [], t }; }

function appendStroke(b, points, tool, travel, hold, gap = 0.15) {
    const t0 = b.t + gap;
    b.events.push(...stroke(points, t0, tool, travel, hold));
    b.t = t0 + travel + hold + 0.05;
    return t0;
}

function feed(b, src, dest, destPort, tool = 'poke', via = null) {
    if (!src || !dest) return;
    const from = src.pos;
    const to = destHold(dest, destPort);
    const pts = via === 'around'
        ? aroundPts(src, dest, destPort)
        : via === 'level'
            ? levelPts(from, to)
            : via
                ? [from, via, { x: to.x, y: via.y }, leftOf(to), to]
                : approachPts(from, dest, destPort);
    return appendStroke(b, pts, tool, pathLen(pts), 0.45);
}

function feedLater(recs, loop, src, dest, destPort, t0) {
    if (!src || !dest) return t0;
    const b = bucket(typeof t0 === 'number' ? t0 : after(t0));
    feed(b, src, dest, destPort, 'copy-grab', 'around');
    pushRec(recs, b, loop);
    return b;
}

/** Same in-port, several destinations: sequential pokes (in-port respawns inValue each time). */
function feedCopies(b, src, destPorts) {
    let i = 0;
    for (const [dest, port] of destPorts) {
        if (!dest) continue;
        // Later copies always leave the in-column first. A vertical `level` path
        // at src.x hits sibling in-ports and in-flight feeds.
        feed(b, src, dest, port, i === 0 ? 'poke' : 'copy-grab', i === 0 ? null : 'around');
        i++;
    }
}

/** One recording per wire, parallel — And16's pattern. */
function feedEach(recs, loop, wires) {
    const buckets = [];
    for (const [src, dest, port] of wires) {
        const b = bucket();
        if (src && dest) feed(b, src, dest, port);
        pushRec(recs, b, loop);
        buckets.push(b);
    }
    return buckets;
}

function carry(b, src, srcPort, dest, destPort, gap = 0.7, railX) {
    const from = slotPos(src, 'out', srcPort);
    const to = destHold(dest, destPort);
    // Dwell on the out slot so the poke pops, then drag to the next port.
    // Place outs need a longer hold so the spring-caught value is actually seated.
    const hold = dest.type === 'out' ? 0.85 : 0.45;
    const pts = dest.type === 'out'
        ? [from, from, leftOf(to), to]
        : [from, from, ...approachPts(from, dest, destPort, railX).slice(1)];
    const t0 = appendStroke(b, pts, 'poke', pathLen(pts), hold, gap);
    b.spawns.push({ x: from.x, y: from.y, kind: 'module-out', payload: srcPort, timestamp: t0 });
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
    const used = recs.filter(r => r.mouseEvents.length);
    let need = loop;
    for (const r of used) {
        for (const e of r.mouseEvents) if ((e.timestamp ?? 0) > need) need = e.timestamp;
        for (const e of r.spawns || r.spawnEvents || []) if ((e.timestamp ?? 0) > need) need = e.timestamp;
    }
    need += 0.8;
    for (const r of used) {
        r.loopDuration = need;
        r.sourceDuration = need;
    }
    const pedals = used.map((r, i) => ({
        id: i, state: 'playing', hue: r.trailHue, recordingIndex: i, loopBars: null,
    }));
    pedals.push({ id: used.length, state: 'empty', hue: null, recordingIndex: null, loopBars: null });
    return emptySnapshot(objects, {
        recordings: { currentEvents: [], allRecordings: used, spawnEvents: [] },
        time: { barNumber: 0, currentBarTime: 0, totalTime: 0, barDuration: need },
        looperState: { pedals, nextId: used.length + 1, nextHueIndex: used.length },
    });
}

function pushRec(recs, b, loop) {
    if (!b.events.length) return;
    recs.push(makeRec(b, LOOPER_HUES[recs.length % LOOPER_HUES.length], loop));
}

function carryAfter(recs, loop, t0, src, srcPort, dest, destPort) {
    if (!src || !dest) return t0;
    const b = bucket(t0);
    carry(b, src, srcPort, dest, destPort, 0.15);
    pushRec(recs, b, loop);
    return b.t;
}

function carryRec(recs, loop, t0, src, srcPort, dest, destPort) {
    return carryAfter(recs, loop, t0, src, srcPort, dest, destPort);
}

function after(...times) {
    const t = Math.max(0, ...times.map((x) => (typeof x === 'number' ? x : (x?.t ?? 0))));
    return t + 0.35;
}

function waitOn(b, t) {
    b.t = Math.max(b.t, typeof t === 'number' ? t : (t?.t ?? 0));
}

/** Hand that dropped last — they are at the gate, so they carry the result. */
function lastArriver(...bs) {
    const live = bs.filter(Boolean);
    return live.reduce((a, b) => (a.t >= b.t ? a : b));
}

function destStamp(obj) {
    return `${(obj?.pos?.x ?? 0).toFixed(2)},${(obj?.pos?.y ?? 0).toFixed(2)}`;
}

function grabState() { return { t: 0, n: 0 }; }

function readyT(hands, delay = 0.4) {
    return Math.max(0, ...hands.filter(Boolean).map((h) => h.t)) + delay;
}

/** Shared in-port: serialize the grab, then this hand travels on its own. */
function grabIn(h, src, dest, destPort, grab, destBusy) {
    waitOn(h, grab.t);
    if (destBusy && dest) waitOn(h, destBusy[destStamp(dest)] ?? 0);
    const first = grab.n === 0;
    const tGrab = feed(h, src, dest, destPort, first ? 'poke' : 'copy-grab', first ? null : 'around');
    grab.n += 1;
    grab.t = (typeof tGrab === 'number' ? tGrab : h.t) + 0.55;
    if (destBusy && dest) destBusy[destStamp(dest)] = h.t + 0.25;
    return tGrab;
}

function feedSeat(h, src, dest, destPort, destBusy, tool = 'poke', via = null) {
    if (dest) waitOn(h, destBusy[destStamp(dest)] ?? 0);
    const t = feed(h, src, dest, destPort, tool, via);
    if (dest) destBusy[destStamp(dest)] = h.t + 0.25;
    return t;
}

function seatAt(h, src, srcPort, dest, destPort, destBusy, extraWait = 0, gap = 0.15, railX) {
    if (!h || !src || !dest) return;
    if (extraWait) waitOn(h, extraWait);
    waitOn(h, destBusy[destStamp(dest)] ?? 0);
    carry(h, src, srcPort, dest, destPort, gap, railX);
    destBusy[destStamp(dest)] = h.t + 0.25;
}

function otherHand(hands, win) {
    return hands.find((h) => h && h !== win) || win;
}

function flushHands(recs, loop, hands) {
    hands.forEach((h) => pushRec(recs, h, loop));
}

function later(t, dt = 1) {
    const base = typeof t === 'number' ? t : (t?.t ?? 0);
    return base + dt;
}

function bucketAfter(...times) {
    return bucket(after(...times));
}

/** Inner Place geometry: HDL PARTS laid out left→right, with looper hands on every wire. */
export function buildChipSnapshot(chipName, ids, demo) {
    const spec = CHIP_BY_NAME[chipName];
    if (!spec) return emptySnapshot([]);
    const d = demo || spec.demo;
    const nPorts = Math.max(spec.inPorts.length, spec.outPorts.length, 1);
    const columnDy = (n) => (n >= 8 ? 1.7 : n > 4 ? 2.2 : 2.6);
    const columnY0 = (n, dy) => (n >= 8 ? 21 : 16.5 + (n - 1) * dy / 2);
    const inDy = columnDy(spec.inPorts.length);
    const outDy = columnDy(spec.outPorts.length);
    const inY0 = columnY0(spec.inPorts.length, inDy);
    const outY0 = columnY0(spec.outPorts.length, outDy);
    const outX = nPorts > 5 ? 37 : 34;
    const inObjs = portsColumn(spec.inPorts, 5.5, inY0, inDy, 'in', d);
    for (const o of inObjs) {
        const v = busInValue(chipName, o.paramName, d?.[o.paramName]);
        if (v !== undefined) o.inValue = v;
    }
    const outObjs = portsColumn(spec.outPorts, outX, outY0, outDy, 'out');
    const ins = named(inObjs);
    const outs = named(outObjs);
    const parts = [];
    const recs = [];
    const LOOP = nPorts > 6 ? 14 : 8;
    const ref = (name) => CHIP_BY_NAME[name];
    const addChild = (name, pos) => {
        const s = ref(name);
        if (!s || !ids[name]) return null;
        const obj = childModule(s, ids[name], pos);
        parts.push(obj);
        return obj;
    };
    const slotOffsetY = (inPorts, slotName) => {
        const n = Math.max(inPorts.length, 1);
        const sizeY = Math.max(1.3, n * 0.95 + 0.4);
        const spacing = Math.min(0.88, (sizeY - 0.25) / n);
        const i = Math.max(0, inPorts.indexOf(slotName));
        return ((inPorts.length - 1) / 2 - i) * spacing;
    };
    /** Place a child so `slotName` sits on `slotY` — same trick as Mux16's 1:1 in-column. */
    const addChildAlign = (name, x, slotName, slotY) => {
        const s = ref(name);
        if (!s) return null;
        return addChild(name, { x, y: slotY - slotOffsetY(s.inPorts, slotName) });
    };

    switch (chipName) {
        case 'Nand':
            return buildNandGateSnapshot(d);
        case 'Mux':
            return buildMuxGateSnapshot(d, { inOrder: ['a', 'b', 'sel'] });
        case 'DMux':
            return buildDmuxGateSnapshot(d);
        case 'Not': {
            const n1 = addChild('Nand', { x: 20, y: 16.5 });
            // One `in`, two nand pins: poke a copy onto `a`, ditto another copy onto `b`.
            const destBusy = {};
            const grab = grabState();
            const ba = bucket(), bb = bucket();
            grabIn(ba, ins.in, n1, 'a', grab, destBusy);
            grabIn(bb, ins.in, n1, 'b', grab, destBusy);
            const win = lastArriver(ba, bb);
            seatAt(win, n1, 'out', outs.out, 'out', destBusy, readyT([ba, bb]));
            flushHands(recs, LOOP, [ba, bb]);
            break;
        }
        case 'And': {
            const n1 = addChild('Nand', { x: 16, y: 16.5 });
            const nt = addChild('Not', { x: 24, y: 16.5 });
            const destBusy = {};
            const ba = bucket(), bb = bucket();
            feedSeat(ba, ins.a, n1, 'a', destBusy);
            feedSeat(bb, ins.b, n1, 'b', destBusy);
            const win = lastArriver(ba, bb);
            seatAt(win, n1, 'out', nt, 'in', destBusy, readyT([ba, bb]));
            seatAt(win, nt, 'out', outs.out, 'out', destBusy, win.t + 0.4);
            flushHands(recs, LOOP, [ba, bb]);
            break;
        }
        case 'Or': {
            const nA = addChild('Not', { x: 14, y: 18.5 });
            const nB = addChild('Not', { x: 14, y: 14.5 });
            const n1 = addChild('Nand', { x: 24, y: 16.5 });
            const destBusy = {};
            const ba = bucket(), bb = bucket();
            feedSeat(ba, ins.a, nA, 'in', destBusy);
            feedSeat(bb, ins.b, nB, 'in', destBusy);
            seatAt(ba, nA, 'out', n1, 'a', destBusy, ba.t + 0.4);
            seatAt(bb, nB, 'out', n1, 'b', destBusy, bb.t + 0.4);
            const win = lastArriver(ba, bb);
            seatAt(win, n1, 'out', outs.out, 'out', destBusy, readyT([ba, bb]));
            flushHands(recs, LOOP, [ba, bb]);
            break;
        }
        case 'Xor': {
            const nA = addChild('Not', { x: 14, y: 19 });
            const nB = addChild('Not', { x: 14, y: 14 });
            const andA = addChild('And', { x: 22, y: 19 });
            const andB = addChild('And', { x: 22, y: 14 });
            const or1 = addChild('Or', { x: 30, y: 16.5 });
            const destBusy = {};
            const aGrab = grabState(), bGrab = grabState();
            const ha = bucket(), hb = bucket(), ha2 = bucket(), hb2 = bucket();
            grabIn(ha, ins.a, nA, 'in', aGrab, destBusy);
            grabIn(hb, ins.b, nB, 'in', bGrab, destBusy);
            grabIn(ha2, ins.a, andA, 'a', aGrab, destBusy);
            grabIn(hb2, ins.b, andB, 'a', bGrab, destBusy);
            seatAt(hb, nB, 'out', andA, 'b', destBusy, hb.t + 0.4);
            seatAt(ha, nA, 'out', andB, 'b', destBusy, ha.t + 0.4);
            const wAndA = lastArriver(ha2, hb);
            const wAndB = lastArriver(hb2, ha);
            seatAt(wAndA, andA, 'out', or1, 'a', destBusy, readyT([ha2, hb]));
            seatAt(wAndB, andB, 'out', or1, 'b', destBusy, readyT([hb2, ha]));
            const wOr = lastArriver(wAndA, wAndB);
            seatAt(wOr, or1, 'out', outs.out, 'out', destBusy, readyT([wAndA, wAndB]));
            flushHands(recs, LOOP, [ha, hb, ha2, hb2]);
            break;
        }
        case 'Not16':
        case 'And16':
        case 'Or16':
        case 'Mux16': {
            const inner = { Not16: 'Not', And16: 'And', Or16: 'Or', Mux16: 'Mux' }[chipName];
            const child = addChild(inner, { x: 20, y: 16.5 });
            if (child) {
                const destBusy = {};
                const feeds = spec.inPorts.map((p) => {
                    const b = bucket();
                    feedSeat(b, ins[p], child, p, destBusy);
                    return b;
                });
                const win = lastArriver(...feeds);
                seatAt(win, child, 'out', outs.out, 'out', destBusy, readyT(feeds));
                flushHands(recs, LOOP, feeds);
            }
            break;
        }
        case 'Or8Way': {
            const bits = [];
            for (let i = 0; i < 8; i++) {
                const b = bitOp(i, { x: 12, y: 21 - i * 1.8 });
                parts.push(b);
                bits.push(b);
            }
            const orA = [0, 1, 2, 3].map((k) => addChildAlign('Or', 20, 'a', bits[k * 2].pos.y));
            const orB = [0, 1].map((k) => addChild('Or', { x: 27, y: (orA[k * 2].pos.y + orA[k * 2 + 1].pos.y) / 2 }));
            const orC = addChild('Or', { x: 33, y: 16.5 });
            // Row-wise: one hand per first-column bit. Grab of `in` is serialized;
            // travel and later carries stay on that hand. Last arriver at an Or
            // carries the merge; the other hand is free to skip ahead.
            const destBusy = {};
            const grab = grabState();
            const hands = bits.map(() => bucket(0.2));
            for (let i = 0; i < 8; i++) grabIn(hands[i], ins.in, bits[i], 'in', grab, destBusy);
            for (let i = 0; i < 8; i++) {
                seatAt(hands[i], bits[i], 'out', orA[i >> 1], i % 2 === 0 ? 'a' : 'b', destBusy, hands[i].t + 0.4);
            }
            const orAHands = [0, 1, 2, 3].map((k) => lastArriver(hands[k * 2], hands[k * 2 + 1]));
            for (let k = 0; k < 4; k++) {
                seatAt(orAHands[k], orA[k], 'out', orB[k >> 1], k % 2 === 0 ? 'a' : 'b', destBusy, readyT([hands[k * 2], hands[k * 2 + 1]]));
            }
            const orBHands = [0, 1].map((k) => lastArriver(orAHands[k * 2], orAHands[k * 2 + 1]));
            for (let k = 0; k < 2; k++) {
                seatAt(orBHands[k], orB[k], 'out', orC, k === 0 ? 'a' : 'b', destBusy, readyT([orAHands[k * 2], orAHands[k * 2 + 1]]));
            }
            const win = lastArriver(orBHands[0], orBHands[1]);
            seatAt(win, orC, 'out', outs.out, 'out', destBusy, readyT(orBHands));
            flushHands(recs, 14, hands);
            break;
        }
        case 'Mux4Way16': {
            const mAB = addChildAlign('Mux16', 18, 'a', ins.a.pos.y);
            const mCD = addChildAlign('Mux16', 18, 'a', ins.c.pos.y);
            const mOut = addChildAlign('Mux16', 30, 'a', (mAB?.pos.y + mCD?.pos.y) / 2);
            // Vertical column under the in-ports — not a horizontal row.
            // Horizontal packing put each bit0.out against the next bit0.in;
            // a poke-off-out then shoved the box into the sibling in.
            const b0ab = bitOp(0, { x: 10.5, y: 8.4 });
            const b0cd = bitOp(0, { x: 10.5, y: 8.4 - BIT_STACK_DY });
            const b1 = bitOp(1, { x: 24, y: 4.0 });
            parts.push(b0ab, b0cd, b1);
            const destBusy = {};
            const ha = bucket(), hb = bucket(), hc = bucket(), hd = bucket();
            feedSeat(ha, ins.a, mAB, 'a', destBusy);
            feedSeat(hb, ins.b, mAB, 'b', destBusy);
            feedSeat(hc, ins.c, mCD, 'a', destBusy);
            feedSeat(hd, ins.d, mCD, 'b', destBusy);
            const selGrab = grabState();
            const s0 = bucket(), s1 = bucket(), s2 = bucket();
            grabIn(s0, ins.sel, b0ab, 'in', selGrab, destBusy);
            grabIn(s1, ins.sel, b0cd, 'in', selGrab, destBusy);
            grabIn(s2, ins.sel, b1, 'in', selGrab, destBusy);
            const b0Rail = b0ab.pos.x + (b0ab.size.x / 2) + 0.4;
            seatAt(s0, b0ab, 'out', mAB, 'sel', destBusy, s0.t + 0.4, 0.15, b0Rail);
            seatAt(s1, b0cd, 'out', mCD, 'sel', destBusy, s1.t + 0.4, 0.15, b0Rail);
            const wAB = lastArriver(ha, hb, s0);
            const wCD = lastArriver(hc, hd, s1);
            seatAt(wAB, mAB, 'out', mOut, 'a', destBusy, readyT([ha, hb, s0]));
            seatAt(wCD, mCD, 'out', mOut, 'b', destBusy, readyT([hc, hd, s1]));
            seatAt(s2, b1, 'out', mOut, 'sel', destBusy, s2.t + 0.4);
            const wOut = lastArriver(wAB, wCD, s2);
            seatAt(wOut, mOut, 'out', outs.out, 'out', destBusy, readyT([wAB, wCD, s2]));
            flushHands(recs, 12, [ha, hb, hc, hd, s0, s1, s2]);
            break;
        }
        case 'Mux8Way16': {
            const pairs = [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']];
            const leaf = [21.2, 16.4, 11.6, 6.8].map((y) => addChild('Mux16', { x: 18, y }));
            const mid0 = addChild('Mux16', { x: 28, y: (leaf[0].pos.y + leaf[1].pos.y) / 2 });
            const mid1 = addChild('Mux16', { x: 28, y: (leaf[2].pos.y + leaf[3].pos.y) / 2 });
            const root = addChild('Mux16', { x: 34, y: 16 });
            // One vertical column. A horizontal row of bit0s put each out
            // against the next in; joint lag then parked the carry on the neighbor.
            const b0x = 9.5;
            const b0s = [0, 1, 2, 3].map((i) => {
                const b = bitOp(0, { x: b0x, y: 9.0 - i * BIT_STACK_DY });
                parts.push(b);
                return b;
            });
            const b1a = bitOp(1, { x: 24, y: 5.2 });
            const b1b = bitOp(1, { x: 24, y: 5.2 - BIT_STACK_DY });
            const b2 = bitOp(2, { x: 32, y: 3.0 });
            parts.push(b1a, b1b, b2);
            const destBusy = {};
            const dataHands = pairs.flatMap(([p, q], i) => {
                const ha = bucket(), hb = bucket();
                feedSeat(ha, ins[p], leaf[i], 'a', destBusy);
                feedSeat(hb, ins[q], leaf[i], 'b', destBusy);
                return [ha, hb];
            });
            const selGrab = grabState();
            const b0Hands = b0s.map((b0) => {
                const h = bucket();
                grabIn(h, ins.sel, b0, 'in', selGrab, destBusy);
                return h;
            });
            const hb1a = bucket(), hb1b = bucket(), hb2 = bucket();
            grabIn(hb1a, ins.sel, b1a, 'in', selGrab, destBusy);
            grabIn(hb1b, ins.sel, b1b, 'in', selGrab, destBusy);
            grabIn(hb2, ins.sel, b2, 'in', selGrab, destBusy);
            const b0Rail = b0x + (b0s[0].size.x / 2) + 0.4;
            b0Hands.forEach((h, i) => seatAt(h, b0s[i], 'out', leaf[i], 'sel', destBusy, h.t + 0.4, 0.15, b0Rail));
            const wLeaf = [0, 1, 2, 3].map((i) => lastArriver(dataHands[i * 2], dataHands[i * 2 + 1], b0Hands[i]));
            seatAt(wLeaf[0], leaf[0], 'out', mid0, 'a', destBusy, readyT([dataHands[0], dataHands[1], b0Hands[0]]));
            seatAt(wLeaf[1], leaf[1], 'out', mid0, 'b', destBusy, readyT([dataHands[2], dataHands[3], b0Hands[1]]));
            seatAt(hb1a, b1a, 'out', mid0, 'sel', destBusy, hb1a.t + 0.4);
            seatAt(wLeaf[2], leaf[2], 'out', mid1, 'a', destBusy, readyT([dataHands[4], dataHands[5], b0Hands[2]]));
            seatAt(wLeaf[3], leaf[3], 'out', mid1, 'b', destBusy, readyT([dataHands[6], dataHands[7], b0Hands[3]]));
            seatAt(hb1b, b1b, 'out', mid1, 'sel', destBusy, hb1b.t + 0.4);
            const wMid0 = lastArriver(wLeaf[0], wLeaf[1], hb1a);
            const wMid1 = lastArriver(wLeaf[2], wLeaf[3], hb1b);
            seatAt(wMid0, mid0, 'out', root, 'a', destBusy, readyT([wLeaf[0], wLeaf[1], hb1a]));
            seatAt(wMid1, mid1, 'out', root, 'b', destBusy, readyT([wLeaf[2], wLeaf[3], hb1b]));
            seatAt(hb2, b2, 'out', root, 'sel', destBusy, hb2.t + 0.4);
            const wRoot = lastArriver(wMid0, wMid1, hb2);
            seatAt(wRoot, root, 'out', outs.out, 'out', destBusy, readyT([wMid0, wMid1, hb2]));
            flushHands(recs, 14, [...dataHands, ...b0Hands, hb1a, hb1b, hb2]);
            break;
        }
        case 'DMux4Way': {
            const top = addChildAlign('DMux', 18, 'in', ins.in.pos.y);
            const lo = addChildAlign('DMux', 28, 'in', outs.a.pos.y);
            const hi = addChildAlign('DMux', 28, 'in', outs.c.pos.y);
            const b1 = bitOp(1, { x: 10.5, y: 8.4 });
            const b0lo = bitOp(0, { x: 10.5, y: 8.4 - BIT_STACK_DY });
            const b0hi = bitOp(0, { x: 10.5, y: 8.4 - 2 * BIT_STACK_DY });
            parts.push(b1, b0lo, b0hi);
            const destBusy = {};
            const inGrab = grabState(), selGrab = grabState();
            const hIn = bucket(), s1 = bucket(), s0lo = bucket(), s0hi = bucket();
            grabIn(hIn, ins.in, top, 'in', inGrab, destBusy);
            grabIn(s1, ins.sel, b1, 'in', selGrab, destBusy);
            grabIn(s0lo, ins.sel, b0lo, 'in', selGrab, destBusy);
            grabIn(s0hi, ins.sel, b0hi, 'in', selGrab, destBusy);
            seatAt(s1, b1, 'out', top, 'sel', destBusy, s1.t + 0.4);
            const wTop = lastArriver(hIn, s1);
            const idleTop = otherHand([hIn, s1], wTop);
            seatAt(wTop, top, 'a', lo, 'in', destBusy, readyT([hIn, s1]));
            seatAt(idleTop, top, 'b', hi, 'in', destBusy, readyT([hIn, s1]));
            seatAt(s0lo, b0lo, 'out', lo, 'sel', destBusy, s0lo.t + 0.4);
            seatAt(s0hi, b0hi, 'out', hi, 'sel', destBusy, s0hi.t + 0.4);
            const wLo = lastArriver(wTop, s0lo);
            const idleLo = otherHand([wTop, s0lo], wLo);
            seatAt(wLo, lo, 'a', outs.a, 'out', destBusy, readyT([wTop, s0lo]));
            seatAt(idleLo, lo, 'b', outs.b, 'out', destBusy, readyT([wTop, s0lo]));
            const wHi = lastArriver(idleTop, s0hi);
            const idleHi = otherHand([idleTop, s0hi], wHi);
            seatAt(wHi, hi, 'a', outs.c, 'out', destBusy, readyT([idleTop, s0hi]));
            seatAt(idleHi, hi, 'b', outs.d, 'out', destBusy, readyT([idleTop, s0hi]));
            flushHands(recs, 12, [hIn, s1, s0lo, s0hi]);
            break;
        }
        case 'DMux8Way': {
            const top = addChildAlign('DMux', 16, 'in', ins.in.pos.y);
            const lo = addChildAlign('DMux4Way', 28, 'in', outs.a.pos.y);
            const hi = addChildAlign('DMux4Way', 28, 'in', outs.e.pos.y);
            const b2 = bitOp(2, { x: 10.5, y: 8.5 });
            parts.push(b2);
            const destBusy = {};
            const inGrab = grabState(), selGrab = grabState();
            const hIn = bucket(), s2 = bucket(), sLo = bucket(), sHi = bucket();
            grabIn(hIn, ins.in, top, 'in', inGrab, destBusy);
            grabIn(s2, ins.sel, b2, 'in', selGrab, destBusy);
            grabIn(sLo, ins.sel, lo, 'sel', selGrab, destBusy);
            grabIn(sHi, ins.sel, hi, 'sel', selGrab, destBusy);
            seatAt(s2, b2, 'out', top, 'sel', destBusy, s2.t + 0.4);
            const wTop = lastArriver(hIn, s2);
            const idleTop = otherHand([hIn, s2], wTop);
            seatAt(wTop, top, 'a', lo, 'in', destBusy, readyT([hIn, s2]));
            seatAt(idleTop, top, 'b', hi, 'in', destBusy, readyT([hIn, s2]));
            const wLo = lastArriver(wTop, sLo);
            const idleLo = otherHand([wTop, sLo], wLo);
            const loPorts = ['a', 'b', 'c', 'd'];
            const loOuts = [outs.a, outs.b, outs.c, outs.d];
            loPorts.forEach((p, i) => {
                const h = i % 2 === 0 ? wLo : idleLo;
                seatAt(h, lo, p, loOuts[i], 'out', destBusy, i < 2 ? readyT([wTop, sLo]) : h.t + 0.4);
            });
            const wHi = lastArriver(idleTop, sHi);
            const idleHi = otherHand([idleTop, sHi], wHi);
            const hiPorts = ['a', 'b', 'c', 'd'];
            const hiOuts = [outs.e, outs.f, outs.g, outs.h];
            hiPorts.forEach((p, i) => {
                const h = i % 2 === 0 ? wHi : idleHi;
                seatAt(h, hi, p, hiOuts[i], 'out', destBusy, i < 2 ? readyT([idleTop, sHi]) : h.t + 0.4);
            });
            flushHands(recs, 14, [hIn, s2, sLo, sHi]);
            break;
        }
        case 'Mux4Way16': {
            const mAB = addChildAlign('Mux16', 18, 'a', ins.a.pos.y);
            const mCD = addChildAlign('Mux16', 18, 'a', ins.c.pos.y);
            const mOut = addChildAlign('Mux16', 30, 'a', (mAB?.pos.y + mCD?.pos.y) / 2);
            // Vertical column under the in-ports — not a horizontal row.
            // Horizontal packing put each bit0.out against the next bit0.in;
            // a poke-off-out then shoved the box into the sibling in.
            const b0ab = bitOp(0, { x: 10.5, y: 8.4 });
            const b0cd = bitOp(0, { x: 10.5, y: 8.4 - BIT_STACK_DY });
            const b1 = bitOp(1, { x: 24, y: 4.0 });
            parts.push(b0ab, b0cd, b1);
            const feeds = feedEach(recs, 12, [
                [ins.a, mAB, 'a'], [ins.b, mAB, 'b'],
                [ins.c, mCD, 'a'], [ins.d, mCD, 'b'],
            ]);
            const bs = bucketAfter(...feeds);
            feedCopies(bs, ins.sel, [[b0ab, 'in'], [b0cd, 'in'], [b1, 'in']]);
            pushRec(recs, bs, 12);
            const mid = bucketAfter(bs);
            const b0Rail = b0ab.pos.x + (b0ab.size.x / 2) + 0.4;
            if (mAB) carry(mid, b0ab, 'out', mAB, 'sel', 0.7, b0Rail);
            if (mCD) carry(mid, b0cd, 'out', mCD, 'sel', 1.3, b0Rail);
            const join = bucketAfter(mid);
            if (mAB && mOut) carry(join, mAB, 'out', mOut, 'a');
            if (mCD && mOut) carry(join, mCD, 'out', mOut, 'b', 1.3);
            if (mOut) carry(join, b1, 'out', mOut, 'sel', 1.3);
            const bo = bucketAfter(join);
            if (mOut) carry(bo, mOut, 'out', outs.out);
            [mid, join, bo].forEach(b => pushRec(recs, b, 12));
            break;
        }
        case 'Mux8Way16': {
            const pairs = [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']];
            const leaf = [21.2, 16.4, 11.6, 6.8].map((y) => addChild('Mux16', { x: 18, y }));
            const mid0 = addChild('Mux16', { x: 28, y: (leaf[0].pos.y + leaf[1].pos.y) / 2 });
            const mid1 = addChild('Mux16', { x: 28, y: (leaf[2].pos.y + leaf[3].pos.y) / 2 });
            const root = addChild('Mux16', { x: 34, y: 16 });
            // One vertical column. A horizontal row of bit0s put each out
            // against the next in; joint lag then parked the carry on the neighbor.
            const b0x = 9.5;
            const b0s = [0, 1, 2, 3].map((i) => {
                const b = bitOp(0, { x: b0x, y: 9.0 - i * BIT_STACK_DY });
                parts.push(b);
                return b;
            });
            const b1a = bitOp(1, { x: 24, y: 5.2 });
            const b1b = bitOp(1, { x: 24, y: 5.2 - BIT_STACK_DY });
            const b2 = bitOp(2, { x: 32, y: 3.0 });
            parts.push(b1a, b1b, b2);
            const dataFeeds = feedEach(recs, 14, pairs.flatMap(([p, q], i) => [
                [ins[p], leaf[i], 'a'], [ins[q], leaf[i], 'b'],
            ]));
            const bs = bucketAfter(...dataFeeds);
            feedCopies(bs, ins.sel, [
                ...b0s.map((b0) => [b0, 'in']),
                [b1a, 'in'], [b1b, 'in'], [b2, 'in'],
            ]);
            pushRec(recs, bs, 14);
            const toSel = bucketAfter(...dataFeeds, bs);
            const b0Rail = b0x + (b0s[0].size.x / 2) + 0.4;
            leaf.forEach((m, i) => {
                if (!m) return;
                carry(toSel, b0s[i], 'out', m, 'sel', i === 0 ? 0.7 : 1.3, b0Rail);
            });
            pushRec(recs, toSel, 14);
            const j0 = bucketAfter(toSel);
            if (mid0 && leaf[0] && leaf[1]) {
                carry(j0, leaf[0], 'out', mid0, 'a');
                carry(j0, leaf[1], 'out', mid0, 'b', 1.3);
                carry(j0, b1a, 'out', mid0, 'sel', 1.3);
            }
            const j1 = bucketAfter(toSel);
            if (mid1 && leaf[2] && leaf[3]) {
                carry(j1, leaf[2], 'out', mid1, 'a');
                carry(j1, leaf[3], 'out', mid1, 'b', 1.3);
                carry(j1, b1b, 'out', mid1, 'sel', 1.3);
            }
            const top = bucketAfter(j0, j1);
            if (root && mid0 && mid1) {
                carry(top, mid0, 'out', root, 'a');
                carry(top, mid1, 'out', root, 'b', 1.3);
                carry(top, b2, 'out', root, 'sel', 1.3);
            }
            const bo = bucketAfter(top);
            if (root) carry(bo, root, 'out', outs.out);
            [j0, j1, top, bo].forEach(b => pushRec(recs, b, 14));
            break;
        }
        case 'DMux4Way': {
            const top = addChildAlign('DMux', 18, 'in', ins.in.pos.y);
            const lo = addChildAlign('DMux', 28, 'in', outs.a.pos.y);
            const hi = addChildAlign('DMux', 28, 'in', outs.c.pos.y);
            const b1 = bitOp(1, { x: 10.5, y: 8.4 });
            const b0lo = bitOp(0, { x: 10.5, y: 8.4 - BIT_STACK_DY });
            const b0hi = bitOp(0, { x: 10.5, y: 8.4 - 2 * BIT_STACK_DY });
            parts.push(b1, b0lo, b0hi);
            const [bi] = feedEach(recs, 12, [[ins.in, top, 'in']]);
            const bs = bucketAfter(bi);
            feedCopies(bs, ins.sel, [[b1, 'in'], [b0lo, 'in'], [b0hi, 'in']]);
            pushRec(recs, bs, 12);
            const mid = bucketAfter(bi, bs);
            if (top) carry(mid, b1, 'out', top, 'sel');
            pushRec(recs, mid, 12);
            const tLoIn = carryAfter(recs, 12, after(mid), top, 'a', lo, 'in');
            const tHiIn = carryAfter(recs, 12, after(mid), top, 'b', hi, 'in');
            const tLoSel = carryAfter(recs, 12, after(tLoIn), b0lo, 'out', lo, 'sel');
            const tHiSel = carryAfter(recs, 12, after(tHiIn), b0hi, 'out', hi, 'sel');
            const loOut = bucketAfter(tLoIn, tLoSel);
            if (lo) {
                carry(loOut, lo, 'a', outs.a);
                carry(loOut, lo, 'b', outs.b);
            }
            const hiOut = bucketAfter(tHiIn, tHiSel);
            if (hi) {
                carry(hiOut, hi, 'a', outs.c);
                carry(hiOut, hi, 'b', outs.d);
            }
            [loOut, hiOut].forEach(b => pushRec(recs, b, 12));
            break;
        }
        case 'DMux8Way': {
            const top = addChildAlign('DMux', 16, 'in', ins.in.pos.y);
            const lo = addChildAlign('DMux4Way', 28, 'in', outs.a.pos.y);
            const hi = addChildAlign('DMux4Way', 28, 'in', outs.e.pos.y);
            const b2 = bitOp(2, { x: 10.5, y: 8.5 });
            parts.push(b2);
            const [bi] = feedEach(recs, 14, [[ins.in, top, 'in']]);
            const bs = bucketAfter(bi);
            feedCopies(bs, ins.sel, [[b2, 'in'], [lo, 'sel'], [hi, 'sel']]);
            pushRec(recs, bs, 14);
            const mid = bucketAfter(bi, bs);
            if (top) carry(mid, b2, 'out', top, 'sel');
            pushRec(recs, mid, 14);
            const tLoIn = carryAfter(recs, 14, after(mid), top, 'a', lo, 'in');
            const tHiIn = carryAfter(recs, 14, after(mid), top, 'b', hi, 'in');
            const loOut = bucketAfter(tLoIn);
            if (lo) {
                carry(loOut, lo, 'a', outs.a);
                carry(loOut, lo, 'b', outs.b);
                carry(loOut, lo, 'c', outs.c);
                carry(loOut, lo, 'd', outs.d);
            }
            const hiOut = bucketAfter(tHiIn);
            if (hi) {
                carry(hiOut, hi, 'a', outs.e);
                carry(hiOut, hi, 'b', outs.f);
                carry(hiOut, hi, 'c', outs.g);
                carry(hiOut, hi, 'd', outs.h);
            }
            [loOut, hiOut].forEach(b => pushRec(recs, b, 14));
            break;
        }
        default:
            parts.push(nandOp({ x: 20, y: 16.5 }));
    }

    const loop = recs[0]?.loopDuration || LOOP;
    return snapshotWithLoopers([...inObjs, ...parts, ...outObjs], recs, loop);
}

export function buildDemoSnapshot(ids) {
    const objects = [];
    CHIP_SPECS.forEach((spec, i) => {
        const col = i % 4;
        const row = Math.floor(i / 4);
        const x = 7 + col * 10;
        const y = 24 - row * 7;
        if (!ids[spec.name]) return;
        objects.push(childModule(spec, ids[spec.name], { x, y }));
        spec.inPorts.forEach((p, pi) => {
            const v = spec.demo[p];
            if (v === undefined) return;
            objects.push(valueBox({ x: x - 2.2, y: y + 1.4 - pi * 0.85 }, v));
        });
    });
    return emptySnapshot(objects);
}

function chipInterface(spec) {
    const demo = {};
    for (const [k, v] of Object.entries(spec.demo || {})) {
        demo[k] = v == null ? '' : String(v);
    }
    return {
        inPorts: spec.inPorts.slice(),
        outPorts: spec.outPorts.slice(),
        demo,
        chip: spec.name,
    };
}

/**
 * Ensure every Project 01 chip (and the demo Place) exists on `world`.
 * Given places tagged nand2tetris are refreshed when the layout version bumps.
 * @returns {{ ids: Record<string,string>, changed: boolean }}
 */
export function ensureNand2TetrisPlaces(world, newLevelId) {
    if (!world || !Array.isArray(world.levels)) return { ids: {}, changed: false };
    const now = Date.now();
    let changed = false;
    const byName = new Map(world.levels.map(l => [l.name, l]));
    const ids = {};

    for (const spec of CHIP_SPECS) {
        let level = byName.get(spec.name);
        if (!level) {
            level = {
                id: newLevelId(),
                name: spec.name,
                snapshot: emptySnapshot([]),
                interface: chipInterface(spec),
                createdAt: now,
                updatedAt: now,
                thumbnail: null,
                tag: NAND2TETRIS_TAG,
                nandLayoutVersion: 0,
            };
            world.levels.push(level);
            byName.set(spec.name, level);
            changed = true;
        }
        ids[spec.name] = level.id;
    }

    for (const spec of CHIP_SPECS) {
        const level = byName.get(spec.name);
        if (!level) continue;
        if (level.tag && level.tag !== NAND2TETRIS_TAG) continue;
        const needs = level.nandLayoutVersion !== NAND2TETRIS_LAYOUT_VERSION || !level.interface?.chip;
        if (!needs) {
            ids[spec.name] = level.id;
            continue;
        }
        level.snapshot = buildChipSnapshot(spec.name, ids, spec.demo);
        level.interface = chipInterface(spec);
        level.tag = NAND2TETRIS_TAG;
        level.nandLayoutVersion = NAND2TETRIS_LAYOUT_VERSION;
        level.updatedAt = now;
        changed = true;
    }

    let demo = byName.get(DEMO_PLACE_NAME);
    if (!demo) {
        demo = {
            id: newLevelId(),
            name: DEMO_PLACE_NAME,
            snapshot: emptySnapshot([]),
            interface: null,
            createdAt: now,
            updatedAt: now,
            thumbnail: null,
            tag: NAND2TETRIS_TAG,
            nandLayoutVersion: 0,
        };
        world.levels.push(demo);
        byName.set(DEMO_PLACE_NAME, demo);
        changed = true;
    }
    ids[DEMO_PLACE_NAME] = demo.id;
    if (!demo.tag || demo.tag === NAND2TETRIS_TAG) {
        if (demo.nandLayoutVersion !== NAND2TETRIS_LAYOUT_VERSION) {
            demo.snapshot = buildDemoSnapshot(ids);
            demo.interface = null;
            demo.tag = NAND2TETRIS_TAG;
            demo.nandLayoutVersion = NAND2TETRIS_LAYOUT_VERSION;
            demo.updatedAt = now;
            changed = true;
        }
    }

    return { ids, changed };
}

/** Rewrite one chip Place from the current layout (clears dirty autosave leftovers). */
export function rebuildChipPlace(world, chipName) {
    if (!world || !Array.isArray(world.levels)) return false;
    const spec = CHIP_BY_NAME[chipName];
    const level = world.levels.find((l) => l.name === chipName);
    if (!spec || !level) return false;
    const ids = {};
    for (const s of CHIP_SPECS) {
        const l = world.levels.find((x) => x.name === s.name);
        if (l) ids[s.name] = l.id;
    }
    level.snapshot = buildChipSnapshot(chipName, ids, spec.demo);
    level.interface = chipInterface(spec);
    level.tag = NAND2TETRIS_TAG;
    level.nandLayoutVersion = NAND2TETRIS_LAYOUT_VERSION;
    return true;
}

/** Truth-table rows used by tests and slides. */
export const CHIP_TRUTH = {
    Nand: [
        { a: 0, b: 0, out: 1 },
        { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 },
        { a: 1, b: 1, out: 0 },
    ],
    Not: [
        { in: 0, out: 1 },
        { in: 1, out: 0 },
    ],
    And: [
        { a: 0, b: 0, out: 0 },
        { a: 0, b: 1, out: 0 },
        { a: 1, b: 0, out: 0 },
        { a: 1, b: 1, out: 1 },
    ],
    Or: [
        { a: 0, b: 0, out: 0 },
        { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 },
        { a: 1, b: 1, out: 1 },
    ],
    Xor: [
        { a: 0, b: 0, out: 0 },
        { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 },
        { a: 1, b: 1, out: 0 },
    ],
    Mux: [
        { a: 0, b: 0, sel: 0, out: 0 },
        { a: 0, b: 1, sel: 0, out: 0 },
        { a: 1, b: 0, sel: 0, out: 1 },
        { a: 1, b: 1, sel: 0, out: 1 },
        { a: 0, b: 0, sel: 1, out: 0 },
        { a: 0, b: 1, sel: 1, out: 1 },
        { a: 1, b: 0, sel: 1, out: 0 },
        { a: 1, b: 1, sel: 1, out: 1 },
    ],
    DMux: [
        { in: 0, sel: 0, a: 0, b: 0 },
        { in: 0, sel: 1, a: 0, b: 0 },
        { in: 1, sel: 0, a: 1, b: 0 },
        { in: 1, sel: 1, a: 0, b: 1 },
    ],
};

/** Input rows for live Place vs evalChip: full CHIP_TRUTH, else demo plus a few contrasts. */
export function chipPlaceInputRows(name) {
    const spec = CHIP_BY_NAME[name];
    if (!spec) return [];
    const truth = CHIP_TRUTH[name];
    if (truth) {
        return truth.map((row) => {
            const inputs = {};
            for (const p of spec.inPorts) inputs[p] = row[p];
            return inputs;
        });
    }
    const extra = {
        Not16: [{ in: 0 }, { in: 65535 }],
        And16: [{ a: 65535, b: 43690 }],
        Or16: [{ a: 0, b: 1 }],
        Mux16: [{ a: 0, b: 65535, sel: 0 }, { a: 0, b: 65535, sel: 1 }],
        Or8Way: [{ in: 0 }, { in: 1 }, { in: 128 }],
        Mux4Way16: [
            { a: 1, b: 2, c: 4, d: 8, sel: 0 },
            { a: 1, b: 2, c: 4, d: 8, sel: 2 },
        ],
        Mux8Way16: [
            { a: 1, b: 2, c: 4, d: 8, e: 16, f: 32, g: 64, h: 128, sel: 0 },
            { a: 1, b: 2, c: 4, d: 8, e: 16, f: 32, g: 64, h: 128, sel: 7 },
        ],
        DMux4Way: [{ in: 1, sel: 0 }, { in: 1, sel: 2 }, { in: 1, sel: 3 }],
        DMux8Way: [{ in: 1, sel: 0 }, { in: 1, sel: 5 }, { in: 1, sel: 7 }],
    };
    return extra[name] || [spec.demo];
}

/** Compare a live Place out (maybe a bit array) to evalChip (maybe an int). */
export function placeValueEquals(got, want) {
    if (got === undefined || got === null) return false;
    if (Array.isArray(got) || Array.isArray(want)) {
        const ga = Array.isArray(got) ? got : toBits(got, Array.isArray(want) ? want.length : 16);
        const wa = Array.isArray(want) ? want : toBits(want, ga.length);
        if (ga.length !== wa.length) return fromBitsInt(ga) === fromBitsInt(wa);
        return ga.every((x, i) => bit(x) === bit(wa[i]));
    }
    return Number(got) === Number(want);
}
