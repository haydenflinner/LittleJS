/**
 * Combinational Mimas → Eval World Places.
 *
 * Subset: enum Bit, fn with match/calls/tuples/let, no loops/if.
 * A 2-way match on Bit is a mux node. Calls become child modules.
 * nand / mux / dmux Places are transistor machines (gates), not function boxes.
 * Dual-eval still uses the graph; the Place interior is physics.
 * let names a wire; tuple .0/.1 (or let (sum, carry) =) select out-ports.
 * Fan-out is the copy-grab hand (〃), not a second poke of the same marble.
 * Column order and wire tracks follow TALA (barycenter/sift + channel nudge)
 * so unrelated nets do not share a corridor as chips grow.
 * One hand per first-column move; last arriver at a gate carries onward.
 * The pedal cap is the game's MAX_PEDALS, not this CAD.
 */
import { columnPitch, createChannelBook, orderLayers, routeWire } from './talaLayout.js';
import {
    buildNandGateSnapshot, buildMuxGateSnapshot, buildDmuxGateSnapshot,
} from './gateMachines.js';

export const MIMAS_CHIPS_TAG = 'mimas-chips';
export const MIMAS_CHIPS_LAYOUT_VERSION = 11;
export const MIMAS_DEMO_PLACE = 'Mimas chips';

export const DEFAULT_SOURCE = `// Combinational Project 01 + 02 chips in Mimas.
// No loops. match on Bit is a mux; calls are nested Places.
// let names a wire; tuple .0/.1 (or let (sum, carry) =) select out-ports.
enum Bit { Lo, Hi }

fn nand(a: Bit, b: Bit) -> Bit {
    match a {
        Bit::Lo => Bit::Hi,
        Bit::Hi => match b {
            Bit::Lo => Bit::Hi,
            Bit::Hi => Bit::Lo,
        },
    }
}

fn not(in: Bit) -> Bit { nand(in, in) }

fn and(a: Bit, b: Bit) -> Bit { not(nand(a, b)) }

fn or(a: Bit, b: Bit) -> Bit { nand(not(a), not(b)) }

fn xor(a: Bit, b: Bit) -> Bit {
    or(and(a, not(b)), and(not(a), b))
}

fn mux(sel: Bit, a: Bit, b: Bit) -> Bit {
    match sel {
        Bit::Lo => a,
        Bit::Hi => b,
    }
}

fn dmux(in: Bit, sel: Bit) -> (Bit, Bit) {
    match sel {
        Bit::Lo => (in, Bit::Lo),
        Bit::Hi => (Bit::Lo, in),
    }
}

fn mux4(sel0: Bit, sel1: Bit, a: Bit, b: Bit, c: Bit, d: Bit) -> Bit {
    mux(sel1, mux(sel0, a, b), mux(sel0, c, d))
}

fn half_adder(a: Bit, b: Bit) -> (Bit, Bit) {
    (xor(a, b), and(a, b))
}

fn full_adder(a: Bit, b: Bit, c: Bit) -> (Bit, Bit) {
    let (ab_sum, ab_carry) = half_adder(a, b);
    let (sum, c_carry) = half_adder(ab_sum, c);
    (sum, or(ab_carry, c_carry))
}

fn add4(a0: Bit, a1: Bit, a2: Bit, a3: Bit, b0: Bit, b1: Bit, b2: Bit, b3: Bit) -> (Bit, Bit, Bit, Bit) {
    let (s0, c0) = half_adder(a0, b0);
    let (s1, c1) = full_adder(a1, b1, c0);
    let (s2, c2) = full_adder(a2, b2, c1);
    let (s3, c3) = full_adder(a3, b3, c2);
    (s0, s1, s2, s3)
}

fn inc4(a0: Bit, a1: Bit, a2: Bit, a3: Bit) -> (Bit, Bit, Bit, Bit) {
    add4(a0, a1, a2, a3, Bit::Hi, Bit::Lo, Bit::Lo, Bit::Lo)
}

fn alu1(x: Bit, y: Bit, zx: Bit, nx: Bit, zy: Bit, ny: Bit, f: Bit, no: Bit) -> Bit {
    let x0 = mux(zx, x, Bit::Lo);
    let x1 = mux(nx, x0, not(x0));
    let y0 = mux(zy, y, Bit::Lo);
    let y1 = mux(ny, y0, not(y0));
    let (sum, c_out) = full_adder(x1, y1, Bit::Lo);
    let andxy = and(x1, y1);
    let out0 = mux(f, andxy, sum);
    mux(no, out0, not(out0))
}
`;

/** Leaf operators a parent may still inline. nand/mux/dmux Places are gate machines. */
export const PRIMITIVES = {};

export function bit(x) {
    if (x === 0 || x === false || x === '0' || x === 'Lo' || x === 'Bit::Lo' || x == null) return 0;
    return 1;
}

export function nandBit(a, b) { return 1 - (bit(a) & bit(b)); }
/** sel Lo → a, sel Hi → b (match sel { Lo => a, Hi => b }). */
export function muxBit(sel, a, b) { return bit(sel) ? bit(b) : bit(a); }

export function registerMimasChipGlobals(globalObj = globalThis) {
    globalObj.__evalWorldMux = muxBit;
}

// ── Lexer / parser ────────────────────────────────────────────────────────────

class ParseError extends Error {
    constructor(message, pos) {
        super(pos != null ? `${message} at ${pos}` : message);
        this.pos = pos;
    }
}

function tokenize(src) {
    const tokens = [];
    let i = 0;
    const n = src.length;
    const push = (kind, value, start) => tokens.push({ kind, value, start });
    while (i < n) {
        const c = src[i];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
        if (c === '/' && src[i + 1] === '/') {
            while (i < n && src[i] !== '\n') i++;
            continue;
        }
        const start = i;
        if (c === ':' && src[i + 1] === ':') { i += 2; push('::', '::', start); continue; }
        if (c === '=' && src[i + 1] === '>') { i += 2; push('=>', '=>', start); continue; }
        if (c === '-' && src[i + 1] === '>') { i += 2; push('->', '->', start); continue; }
        if ('(){},:;.='.includes(c)) { i++; push(c, c, start); continue; }
        if (/[0-9]/.test(c)) {
            i++;
            while (i < n && /[0-9]/.test(src[i])) i++;
            push('num', src.slice(start, i), start);
            continue;
        }
        if (/[A-Za-z_]/.test(c)) {
            i++;
            while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
            push('id', src.slice(start, i), start);
            continue;
        }
        throw new ParseError(`unexpected ${JSON.stringify(c)}`, start);
    }
    push('eof', '', n);
    return tokens;
}

function parse(src) {
    const tokens = tokenize(src);
    let i = 0;
    const peek = () => tokens[i];
    const at = (kind, value) => {
        const t = peek();
        if (t.kind !== kind) return false;
        if (value != null && t.value !== value) return false;
        return true;
    };
    const eat = (kind, value) => {
        if (!at(kind, value)) {
            const t = peek();
            throw new ParseError(`expected ${value ?? kind}, got ${t.value || t.kind}`, t.start);
        }
        return tokens[i++];
    };
    const eatId = () => eat('id').value;

    function parseType() {
        if (at('(')) {
            eat('(');
            const parts = [parseType()];
            while (at(',')) { eat(','); parts.push(parseType()); }
            eat(')');
            return { kind: 'tuple', parts };
        }
        return { kind: 'named', name: eatId() };
    }

    function parsePath() {
        const first = eatId();
        if (at('::')) {
            eat('::');
            return { kind: 'variant', type: first, name: eatId() };
        }
        return { kind: 'ident', name: first };
    }

    function parsePat() {
        if (at('(')) {
            eat('(');
            const parts = [parsePat()];
            while (at(',')) { eat(','); parts.push(parsePat()); }
            eat(')');
            return { kind: 'tuple', parts };
        }
        if (at('id', '_')) { eat('id'); return { kind: 'wild' }; }
        const p = parsePath();
        if (p.kind === 'variant') return p;
        return p;
    }

    function parseAtom() {
        if (at('(')) {
            eat('(');
            const first = parseExpr();
            if (at(',')) {
                const parts = [first];
                while (at(',')) { eat(','); parts.push(parseExpr()); }
                eat(')');
                return { kind: 'tuple', parts };
            }
            eat(')');
            return first;
        }
        if (at('num')) {
            return { kind: 'const', value: Number(eat('num').value) };
        }
        if (at('id')) {
            const p = parsePath();
            if (p.kind === 'ident' && at('(')) {
                eat('(');
                const args = [];
                if (!at(')')) {
                    args.push(parseExpr());
                    while (at(',')) { eat(','); args.push(parseExpr()); }
                }
                eat(')');
                return { kind: 'call', name: p.name, args };
            }
            return p;
        }
        throw new ParseError('expected expression', peek().start);
    }

    function parsePostfix() {
        let e = parseAtom();
        while (at('.')) {
            eat('.');
            if (at('num')) e = { kind: 'field', src: e, index: Number(eat('num').value) };
            else e = { kind: 'field', src: e, index: eatId() };
        }
        return e;
    }

    function parseExpr() {
        if (at('id', 'match')) {
            eat('id');
            const scrut = parseExpr();
            eat('{');
            const arms = [];
            while (!at('}')) {
                const pat = parsePat();
                eat('=>');
                const body = parseExpr();
                arms.push({ pat, body });
                if (at(',')) eat(',');
                else break;
            }
            eat('}');
            return { kind: 'match', scrut, arms };
        }
        return parsePostfix();
    }

    function parseLetTarget() {
        if (at('(')) {
            eat('(');
            const names = [];
            for (;;) {
                if (at('id', '_') || (at('id') && peek().value.startsWith('_'))) {
                    names.push(eatId());
                } else {
                    names.push(eatId());
                }
                if (!at(',')) break;
                eat(',');
            }
            eat(')');
            return { kind: 'tuple', names };
        }
        return { kind: 'ident', name: eatId() };
    }

    function parseBlock() {
        const lets = [];
        while (at('id', 'let')) {
            eat('id');
            const target = parseLetTarget();
            eat('=', '=');
            const value = parseExpr();
            eat(';');
            lets.push({ target, value });
        }
        const expr = parseExpr();
        if (at(';')) eat(';');
        return lets.length ? { kind: 'block', lets, expr } : expr;
    }

    const enums = [];
    const fns = [];
    while (!at('eof')) {
        if (at('id', 'enum')) {
            eat('id');
            const name = eatId();
            eat('{');
            const variants = [];
            while (!at('}')) {
                variants.push(eatId());
                if (at(',')) eat(',');
                else break;
            }
            eat('}');
            enums.push({ name, variants });
            continue;
        }
        if (at('id', 'fn')) {
            eat('id');
            const name = eatId();
            eat('(');
            const params = [];
            if (!at(')')) {
                for (;;) {
                    const pname = eatId();
                    eat(':', ':');
                    const type = parseType();
                    params.push({ name: pname, type });
                    if (!at(',')) break;
                    eat(',');
                }
            }
            eat(')');
            eat('->');
            const ret = parseType();
            eat('{');
            const body = parseBlock();
            eat('}');
            fns.push({ name, params, ret, body });
            continue;
        }
        throw new ParseError(`expected enum or fn, got ${peek().value}`, peek().start);
    }
    return { enums, fns };
}

// ── Lower ─────────────────────────────────────────────────────────────────────

let _nid = 0;
function nid() { return `n${_nid++}`; }

function isLo(p) {
    return p.kind === 'variant' && p.name === 'Lo';
}
function isHi(p) {
    return p.kind === 'variant' && p.name === 'Hi';
}

function outPortsFromType(name, ret) {
    const named = {
        half_adder: ['sum', 'carry'],
        full_adder: ['sum', 'carry'],
        add4: ['out0', 'out1', 'out2', 'out3'],
        inc4: ['out0', 'out1', 'out2', 'out3'],
    };
    if (named[name]) return named[name];
    if (ret?.kind === 'tuple') {
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        return ret.parts.map((_, i) => names[i] || `o${i}`);
    }
    return ['out'];
}

function lowerFn(fn) {
    _nid = 0;
    const nodes = [];
    const add = (node) => {
        nodes.push(node);
        return node.id;
    };
    const env = {};
    for (const p of fn.params) {
        env[p.name] = add({ id: nid(), kind: 'in', name: p.name });
    }

    function lower(expr) {
        if (expr.kind === 'ident') {
            if (!(expr.name in env)) throw new Error(`unbound ${expr.name} in ${fn.name}`);
            return env[expr.name];
        }
        if (expr.kind === 'variant') {
            if (expr.name === 'Lo') return add({ id: nid(), kind: 'const', value: 0 });
            if (expr.name === 'Hi') return add({ id: nid(), kind: 'const', value: 1 });
            throw new Error(`unknown variant ${expr.type}::${expr.name}`);
        }
        if (expr.kind === 'const') {
            return add({ id: nid(), kind: 'const', value: expr.value });
        }
        if (expr.kind === 'call') {
            const args = expr.args.map(lower);
            return add({ id: nid(), kind: 'call', name: expr.name, args });
        }
        if (expr.kind === 'tuple') {
            return add({ id: nid(), kind: 'tuple', elems: expr.parts.map(lower) });
        }
        if (expr.kind === 'field') {
            return add({ id: nid(), kind: 'field', src: lower(expr.src), index: expr.index });
        }
        if (expr.kind === 'block') {
            for (const l of expr.lets) {
                const id = lower(l.value);
                if (l.target.kind === 'ident') {
                    if (!String(l.target.name).startsWith('_')) env[l.target.name] = id;
                } else {
                    l.target.names.forEach((name, i) => {
                        if (!name || String(name).startsWith('_')) return;
                        env[name] = add({ id: nid(), kind: 'field', src: id, index: i });
                    });
                }
            }
            return lower(expr.expr);
        }
        if (expr.kind === 'match') return lowerMatch(expr);
        throw new Error(`cannot lower ${expr.kind} in ${fn.name}`);
    }

    function muxNode(sel, lo, hi) {
        return add({ id: nid(), kind: 'mux', sel, lo, hi });
    }

    function lowerMatch(m) {
        const arms = m.arms;
        const twoWay = arms.length === 2 && arms.every((a) => isLo(a.pat) || isHi(a.pat));
        if (twoWay) {
            const loArm = arms.find((a) => isLo(a.pat));
            const hiArm = arms.find((a) => isHi(a.pat));
            const sel = lower(m.scrut);
            const lo = lower(loArm.body);
            const hi = lower(hiArm.body);
            const loN = nodes.find((n) => n.id === lo);
            const hiN = nodes.find((n) => n.id === hi);
            if (loN?.kind === 'tuple' && hiN?.kind === 'tuple' && loN.elems.length === hiN.elems.length) {
                const elems = loN.elems.map((le, i) => muxNode(sel, le, hiN.elems[i]));
                return add({ id: nid(), kind: 'tuple', elems });
            }
            return muxNode(sel, lo, hi);
        }

        const tupleScrut = m.scrut.kind === 'tuple' && m.scrut.parts.length === 2;
        if (tupleScrut) {
            const s0 = lower(m.scrut.parts[0]);
            const s1 = lower(m.scrut.parts[1]);
            const wild = arms.find((a) => a.pat.kind === 'wild');
            const hit = arms.find((a) => a.pat.kind === 'tuple' && isHi(a.pat.parts[0]) && isHi(a.pat.parts[1]));
            if (wild && hit && arms.length === 2) {
                const y = lower(wild.body);
                const x = lower(hit.body);
                return muxNode(s0, y, muxNode(s1, y, x));
            }
            if (arms.length === 4 && arms.every((a) => a.pat.kind === 'tuple')) {
                const cell = (p0, p1) => {
                    const arm = arms.find((a) =>
                        (p0 === 'Lo' ? isLo(a.pat.parts[0]) : isHi(a.pat.parts[0]))
                        && (p1 === 'Lo' ? isLo(a.pat.parts[1]) : isHi(a.pat.parts[1])));
                    if (!arm) throw new Error(`incomplete tuple match in ${fn.name}`);
                    return lower(arm.body);
                };
                // (s0, s1) with s0 = first, s1 = second. mux(s0, mux(s1, LL, LH), mux(s1, HL, HH))
                const ll = cell('Lo', 'Lo');
                const lh = cell('Lo', 'Hi');
                const hl = cell('Hi', 'Lo');
                const hh = cell('Hi', 'Hi');
                return muxNode(s0, muxNode(s1, ll, lh), muxNode(s1, hl, hh));
            }
        }
        throw new Error(`unsupported match in ${fn.name}`);
    }

    const result = lower(fn.body);
    return {
        name: fn.name,
        params: fn.params.map((p) => p.name),
        outPorts: outPortsFromType(fn.name, fn.ret),
        nodes,
        result,
    };
}

export function compile(source) {
    const ast = parse(source);
    const graphs = {};
    for (const fn of ast.fns) graphs[fn.name] = lowerFn(fn);
    return { ast, graphs };
}

// ── Eval ──────────────────────────────────────────────────────────────────────

function evalNode(graph, id, env, lib, memo) {
    if (memo.has(id)) return memo.get(id);
    const node = graph.nodes.find((n) => n.id === id);
    let v;
    if (node.kind === 'in') v = bit(env[node.name]);
    else if (node.kind === 'const') v = bit(node.value);
    else if (node.kind === 'field') {
        const src = evalNode(graph, node.src, env, lib, memo);
        v = Array.isArray(src) ? src[node.index] : src;
    } else if (node.kind === 'mux') {
        v = muxBit(
            evalNode(graph, node.sel, env, lib, memo),
            evalNode(graph, node.lo, env, lib, memo),
            evalNode(graph, node.hi, env, lib, memo),
        );
    } else if (node.kind === 'call') {
        const args = node.args.map((a) => evalNode(graph, a, env, lib, memo));
        v = evalCall(node.name, args, lib);
    } else if (node.kind === 'tuple') {
        v = node.elems.map((e) => evalNode(graph, e, env, lib, memo));
    } else throw new Error(`eval ${node.kind}`);
    memo.set(id, v);
    return v;
}

function evalCall(name, args, lib) {
    if (name === 'nand' && args.length === 2) return nandBit(args[0], args[1]);
    if (name === 'mux' && args.length === 3) return muxBit(args[0], args[1], args[2]);
    const g = lib[name];
    if (!g) throw new Error(`unknown fn ${name}`);
    const env = {};
    g.params.forEach((p, i) => { env[p] = args[i]; });
    return evalGraph(g, env, lib);
}

function evalGraph(graph, env, lib) {
    const raw = evalNode(graph, graph.result, env, lib, new Map());
    if (graph.outPorts.length === 1) return raw;
    if (Array.isArray(raw)) return raw;
    throw new Error(`${graph.name} expected tuple result`);
}

function packOuts(graph, raw) {
    if (graph.outPorts.length === 1) return { [graph.outPorts[0]]: bit(raw) };
    const arr = Array.isArray(raw) ? raw : [raw];
    const out = {};
    graph.outPorts.forEach((p, i) => { out[p] = bit(arr[i]); });
    return out;
}

let _libCache = null;
let _libSource = null;

export function compiledLibrary(source = DEFAULT_SOURCE) {
    if (_libCache && _libSource === source) return _libCache;
    _libSource = source;
    _libCache = compile(source).graphs;
    return _libCache;
}

export function getMimasFn(name, source = DEFAULT_SOURCE) {
    return compiledLibrary(source)[name] || null;
}

export function evalMimasFn(name, inputs, source = DEFAULT_SOURCE) {
    const g = getMimasFn(name, source);
    if (!g) throw new Error(`Unknown mimas chip "${name}"`);
    const env = { ...inputs };
    const raw = evalGraph(g, env, compiledLibrary(source));
    return packOuts(g, raw);
}

export function mimasFnSpecs(source = DEFAULT_SOURCE) {
    const graphs = compiledLibrary(source);
    return Object.values(graphs).map((g) => ({
        name: g.name,
        inPorts: g.params.slice(),
        outPorts: g.outPorts.slice(),
        demo: demoFor(g),
    }));
}

function demoFor(g) {
    const demo = {};
    g.params.forEach((p, i) => { demo[p] = i === 0 ? 1 : 0; });
    if (g.name === 'nand') { demo.a = 1; demo.b = 1; }
    if (g.name === 'mux') { demo.sel = 1; demo.a = 0; demo.b = 1; }
    if (g.name === 'dmux') { demo.in = 1; demo.sel = 0; }
    if (g.name === 'mux4') { demo.sel0 = 1; demo.sel1 = 0; demo.a = 0; demo.b = 1; demo.c = 0; demo.d = 1; }
    if (g.name === 'xor') { demo.a = 1; demo.b = 0; }
    if (g.name === 'half_adder') { demo.a = 1; demo.b = 1; }
    if (g.name === 'full_adder') { demo.a = 1; demo.b = 1; demo.c = 0; }
    if (g.name === 'add4') { demo.a0 = 1; demo.b0 = 1; }
    if (g.name === 'inc4') { demo.a0 = 1; }
    if (g.name === 'alu1') { demo.x = 1; demo.y = 1; demo.f = 0; }
    return demo;
}

export const MIMAS_TRUTH = {
    nand: [
        { a: 0, b: 0, out: 1 }, { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 }, { a: 1, b: 1, out: 0 },
    ],
    not: [{ in: 0, out: 1 }, { in: 1, out: 0 }],
    and: [
        { a: 0, b: 0, out: 0 }, { a: 0, b: 1, out: 0 },
        { a: 1, b: 0, out: 0 }, { a: 1, b: 1, out: 1 },
    ],
    or: [
        { a: 0, b: 0, out: 0 }, { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 }, { a: 1, b: 1, out: 1 },
    ],
    xor: [
        { a: 0, b: 0, out: 0 }, { a: 0, b: 1, out: 1 },
        { a: 1, b: 0, out: 1 }, { a: 1, b: 1, out: 0 },
    ],
    mux: [
        { sel: 0, a: 0, b: 0, out: 0 }, { sel: 0, a: 0, b: 1, out: 0 },
        { sel: 0, a: 1, b: 0, out: 1 }, { sel: 0, a: 1, b: 1, out: 1 },
        { sel: 1, a: 0, b: 0, out: 0 }, { sel: 1, a: 0, b: 1, out: 1 },
        { sel: 1, a: 1, b: 0, out: 0 }, { sel: 1, a: 1, b: 1, out: 1 },
    ],
    dmux: [
        { in: 0, sel: 0, a: 0, b: 0 }, { in: 0, sel: 1, a: 0, b: 0 },
        { in: 1, sel: 0, a: 1, b: 0 }, { in: 1, sel: 1, a: 0, b: 1 },
    ],
    mux4: [
        { sel0: 0, sel1: 0, a: 1, b: 0, c: 0, d: 0, out: 1 },
        { sel0: 1, sel1: 0, a: 0, b: 1, c: 0, d: 0, out: 1 },
        { sel0: 0, sel1: 1, a: 0, b: 0, c: 1, d: 0, out: 1 },
        { sel0: 1, sel1: 1, a: 0, b: 0, c: 0, d: 1, out: 1 },
    ],
    half_adder: [
        { a: 0, b: 0, sum: 0, carry: 0 }, { a: 0, b: 1, sum: 1, carry: 0 },
        { a: 1, b: 0, sum: 1, carry: 0 }, { a: 1, b: 1, sum: 0, carry: 1 },
    ],
    full_adder: [
        { a: 0, b: 0, c: 0, sum: 0, carry: 0 }, { a: 0, b: 0, c: 1, sum: 1, carry: 0 },
        { a: 0, b: 1, c: 0, sum: 1, carry: 0 }, { a: 0, b: 1, c: 1, sum: 0, carry: 1 },
        { a: 1, b: 0, c: 0, sum: 1, carry: 0 }, { a: 1, b: 0, c: 1, sum: 0, carry: 1 },
        { a: 1, b: 1, c: 0, sum: 0, carry: 1 }, { a: 1, b: 1, c: 1, sum: 1, carry: 1 },
    ],
    add4: [
        { a0: 1, a1: 1, a2: 0, a3: 0, b0: 1, b1: 0, b2: 1, b3: 0, out0: 0, out1: 0, out2: 0, out3: 1 },
        { a0: 1, a1: 0, a2: 0, a3: 0, b0: 1, b1: 0, b2: 0, b3: 0, out0: 0, out1: 1, out2: 0, out3: 0 },
    ],
    inc4: [
        { a0: 1, a1: 1, a2: 1, a3: 0, out0: 0, out1: 0, out2: 0, out3: 1 },
        { a0: 1, a1: 1, a2: 1, a3: 1, out0: 0, out1: 0, out2: 0, out3: 0 },
    ],
    alu1: [
        { x: 1, y: 1, zx: 0, nx: 0, zy: 0, ny: 0, f: 0, no: 0, out: 1 },
        { x: 1, y: 1, zx: 0, nx: 0, zy: 0, ny: 0, f: 1, no: 0, out: 0 },
        { x: 1, y: 0, zx: 0, nx: 1, zy: 0, ny: 0, f: 0, no: 0, out: 0 },
        { x: 1, y: 0, zx: 1, nx: 0, zy: 1, ny: 0, f: 1, no: 1, out: 1 },
    ],
};

// ── Place CAD ─────────────────────────────────────────────────────────────────

const SLOT_R = 0.26;
const PORT_OUT_PAD = 0.5;
const IN_EDGE_X = SLOT_R * 1.6;
const OUT_EDGE_X = SLOT_R * 1.6 + PORT_OUT_PAD;
const LOOPER_HUES = [
    0.00, 0.35, 0.62, 0.12, 0.50, 0.82, 0.22, 0.72,
    0.07, 0.44, 0.58, 0.18, 0.90, 0.28, 0.48, 0.68,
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

function opBox(prim, pos) {
    const n = prim.params.length;
    return snap('function', pos, { x: 2.5 + PORT_OUT_PAD, y: Math.max(1.7, n * 0.85 + 0.35) }, {
        params: prim.params.slice(),
        jsFuncName: prim.jsFuncName,
        label: prim.label,
        pinned: true,
        inQueues: Object.fromEntries(prim.params.map((p) => [p, null])),
    });
}

function inPort(name, pos, inValue) {
    const extra = { paramName: name, pinned: true };
    if (inValue !== undefined) extra.inValue = inValue;
    return snap('in', pos, { x: 1.4, y: 1.4 }, extra);
}

function outPort(name, pos) {
    return snap('out', pos, { x: 1.4, y: 1.4 }, { paramName: name, pinned: true });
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
        inQueues: Object.fromEntries(spec.inPorts.map((p) => [p, null])),
        outQueues: Object.fromEntries(spec.outPorts.map((p) => [p, []])),
        pinned: true,
    });
}

function valueBox(pos, value) {
    return snap('value', pos, { x: 0.7, y: 0.5 }, { value, pinned: true });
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

function slotPos(obj, side, name) {
    const hw = obj.size.x / 2;
    if (obj.type === 'function') {
        const n = obj.params.length;
        const spacing = Math.min(0.88, (obj.size.y - 0.25) / Math.max(1, n));
        if (side === 'out') return { x: obj.pos.x + hw - OUT_EDGE_X, y: obj.pos.y };
        const i = obj.params.indexOf(name);
        return { x: obj.pos.x - hw + IN_EDGE_X, y: obj.pos.y + ((n - 1) / 2 - i) * spacing };
    }
    if (obj.type === 'in' || obj.type === 'out' || obj.type === 'value') return { ...obj.pos };
    const ports = side === 'in' ? obj.moduleDef.inPorts : obj.moduleDef.outPorts;
    const n = Math.max(obj.moduleDef.inPorts.length, obj.moduleDef.outPorts.length, 1);
    const spacing = Math.min(0.88, (obj.size.y - 0.25) / n);
    const i = ports.indexOf(name);
    const x = side === 'in' ? obj.pos.x - hw + IN_EDGE_X : obj.pos.x + hw - OUT_EDGE_X;
    return { x, y: obj.pos.y + ((ports.length - 1) / 2 - i) * spacing };
}

function destHold(dest, destPort) {
    if (!dest) return null;
    if (dest.type === 'out' || dest.type === 'in' || dest.type === 'value') return dest.pos;
    const to = slotPos(dest, 'in', destPort);
    return { x: to.x + 0.95, y: to.y };
}

function approachX(dest) {
    return (dest.pos?.x ?? 0) - (dest.size?.x ?? 2) / 2 - 1.2;
}

function wirePts(from, dest, destPort, via, book, boxes, fromObj) {
    return routeWire(from, dest, destPort, {
        around: via === 'around',
        book,
        destHold,
        approachX,
        boxes,
        fromObj,
    });
}

function leftOf(p) { return { x: p.x - 1.4, y: p.y }; }

function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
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

function feed(b, src, dest, destPort, via = null, tool = 'poke', book = null, boxes = []) {
    if (!src || !dest) return;
    const pts = wirePts(src.pos, dest, destPort, via, book, boxes, src);
    return appendStroke(b, pts, tool, pathLen(pts), 0.45);
}

function carry(b, src, srcPort, dest, destPort, gap = 0.7, tool = 'poke', spawn = true, book = null, boxes = []) {
    const from = slotPos(src, 'out', srcPort);
    const hold = dest.type === 'out' ? 0.85 : 0.45;
    const routed = wirePts(from, dest, destPort, null, book, boxes, src);
    // Dwell on the out slot so the poke pops, then drag the orthogonal route.
    const pts = [from, ...routed];
    const t0 = appendStroke(b, pts, tool, pathLen(pts), hold, gap);
    if (spawn) b.spawns.push({ x: from.x, y: from.y, kind: 'module-out', payload: srcPort, timestamp: t0 });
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

function pushRec(recs, b, loop) {
    if (!b.events.length) return;
    recs.push(makeRec(b, LOOPER_HUES[recs.length % LOOPER_HUES.length], loop));
}

function snapshotWithLoopers(objects, recs, loop) {
    const used = recs.filter((r) => r.mouseEvents.length);
    let need = loop;
    for (const r of used) {
        for (const e of r.mouseEvents) if ((e.timestamp ?? 0) > need) need = e.timestamp;
        for (const e of r.spawnEvents || []) if ((e.timestamp ?? 0) > need) need = e.timestamp;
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

function fnSpec(g) {
    return { name: g.name, inPorts: g.params.slice(), outPorts: g.outPorts.slice() };
}

function layoutRanks(graph) {
    const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
    const rank = {};
    const preds = (n) => {
        if (n.kind === 'mux') return [n.sel, n.lo, n.hi];
        if (n.kind === 'call') return n.args;
        if (n.kind === 'tuple') return n.elems;
        if (n.kind === 'field') return [n.src];
        return [];
    };
    const visit = (id) => {
        if (rank[id] != null) return rank[id];
        const n = byId[id];
        if (!n || n.kind === 'in' || n.kind === 'const') {
            rank[id] = 0;
            return 0;
        }
        if (n.kind === 'field') {
            rank[id] = visit(n.src);
            return rank[id];
        }
        rank[id] = 1 + Math.max(0, ...preds(n).map(visit));
        return rank[id];
    };
    for (const n of graph.nodes) visit(n.id);
    return rank;
}

function portsOfPart(n, graphs) {
    if (n.kind === 'mux') return { inPorts: ['sel', 'a', 'b'], outPorts: ['out'], primitive: null, callName: 'mux' };
    if (n.kind === 'call') {
        if (PRIMITIVES[n.name]) {
            return { inPorts: PRIMITIVES[n.name].params.slice(), outPorts: ['out'], primitive: n.name, callName: n.name };
        }
        const g = graphs[n.name];
        return { inPorts: g.params.slice(), outPorts: g.outPorts.slice(), primitive: null, callName: n.name };
    }
    return null;
}

function bindInputs(n, graphs) {
    if (n.kind === 'mux') return [['sel', n.sel], ['a', n.lo], ['b', n.hi]];
    if (n.kind === 'call') {
        const params = PRIMITIVES[n.name]?.params || graphs[n.name].params;
        return n.args.map((id, i) => [params[i], id]);
    }
    return [];
}

export function buildFnSnapshot(name, ids, demo, source = DEFAULT_SOURCE) {
    const graphs = compiledLibrary(source);
    const graph = graphs[name];
    if (!graph) return emptySnapshot([]);
    const d = demo || demoFor(graph);

    if (name === 'nand') return buildNandGateSnapshot(d);
    if (name === 'mux') return buildMuxGateSnapshot(d, { inOrder: ['sel', 'a', 'b'] });
    if (name === 'dmux') return buildDmuxGateSnapshot(d);

    if (PRIMITIVES[name]) {
        return buildPrimitiveSnapshot(graph, PRIMITIVES[name], d);
    }

    const ranks = layoutRanks(graph);
    const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
    const partsByNode = {};
    const objects = [];
    const constBoxes = {};

    const nIn = graph.params.length;
    const inDy = nIn > 4 ? 2.2 : 2.6;
    const inY0 = 16.5 + (nIn - 1) * inDy / 2;
    const ins = {};
    graph.params.forEach((p, i) => {
        const obj = inPort(p, { x: 5.5, y: inY0 - i * inDy }, d[p]);
        objects.push(obj);
        ins[p] = obj;
        const node = graph.nodes.find((n) => n.kind === 'in' && n.name === p);
        if (node) partsByNode[node.id] = { obj, outPort: null, kind: 'in' };
    });

    const machineNodes = graph.nodes.filter((n) => n.kind === 'mux' || n.kind === 'call');
    const maxRank = Math.max(0, ...machineNodes.map((n) => ranks[n.id] || 0));
    const byRank = {};
    for (const n of machineNodes) {
        (byRank[ranks[n.id]] ||= []).push(n);
    }

    function producerId(id) {
        let n = byId[id];
        while (n?.kind === 'field') {
            id = n.src;
            n = byId[id];
        }
        return id;
    }

    const inIds = graph.params
        .map((p) => graph.nodes.find((n) => n.kind === 'in' && n.name === p)?.id)
        .filter(Boolean);
    const rankLayers = [inIds];
    for (let r = 1; r <= maxRank; r++) rankLayers.push((byRank[r] || []).map((n) => n.id));
    const layoutEdges = [];
    for (const n of machineNodes) {
        for (const [, srcId] of bindInputs(n, graphs)) {
            layoutEdges.push({ from: producerId(srcId), to: n.id });
        }
    }
    const ordered = orderLayers(rankLayers, layoutEdges);
    for (let r = 1; r <= maxRank; r++) {
        byRank[r] = (ordered[r] || []).map((id) => byId[id]).filter(Boolean);
    }

    const maxCol = Math.max(1, ...Object.values(byRank).map((c) => c.length));
    const colDx = columnPitch(maxCol);

    for (let r = 1; r <= maxRank; r++) {
        const col = byRank[r] || [];
        const x = 5.5 + r * colDx;
        const dy = 3.6;
        const y0 = 16.5 + (col.length - 1) * dy / 2;
        col.forEach((n, i) => {
            const pos = { x, y: y0 - i * dy };
            const ports = portsOfPart(n, graphs);
            const callName = ports.callName || n.name;
            let obj;
            if (ports.primitive) obj = opBox(PRIMITIVES[ports.primitive], pos);
            else obj = childModule(fnSpec(graphs[callName]), ids[callName], pos);
            objects.push(obj);
            partsByNode[n.id] = { obj, outPort: ports.outPorts[0], kind: 'part', inPorts: ports.inPorts };
        });
    }

    // Constants: one box per const node, parked left of first consumer.
    for (const n of graph.nodes.filter((x) => x.kind === 'const')) {
        const users = machineNodes.filter((m) => bindInputs(m, graphs).some(([, id]) => id === n.id));
        const u = users[0];
        const host = u ? partsByNode[u.id].obj : { pos: { x: 12, y: 10 }, size: { x: 3, y: 2 } };
        const pos = { x: host.pos.x - host.size.x / 2 - 1.6, y: host.pos.y + 1.6 };
        const obj = valueBox(pos, n.value);
        objects.push(obj);
        constBoxes[n.id] = obj;
        partsByNode[n.id] = { obj, outPort: null, kind: 'const' };
    }

    const resultNode = byId[graph.result];
    const nOut = graph.outPorts.length;
    const outDy = nOut > 1 ? 2.6 : 2.6;
    const outX = 5.5 + (maxRank + 1) * colDx;
    const outY0 = 16.5 + (nOut - 1) * outDy / 2;
    const outs = {};
    graph.outPorts.forEach((p, i) => {
        const obj = outPort(p, { x: outX, y: outY0 - i * outDy });
        objects.push(obj);
        outs[p] = obj;
    });

    const recs = [];
    const LOOP = 8;
    const inUseIndex = Object.fromEntries(graph.params.map((p) => [p, 0]));
    const book = createChannelBook();

    function sourceRef(id) {
        const n = byId[id];
        if (n.kind === 'in') return { obj: ins[n.name], port: null, kind: 'in', name: n.name };
        if (n.kind === 'const') return { obj: constBoxes[id], port: null, kind: 'const' };
        if (n.kind === 'field') {
            const inner = sourceRef(n.src);
            const srcNode = byId[n.src];
            let ports = inner.port ? [inner.port] : ['out'];
            if (srcNode?.kind === 'call' && graphs[srcNode.name]) ports = graphs[srcNode.name].outPorts;
            return { ...inner, port: ports[n.index] ?? inner.port ?? 'out', kind: inner.kind === 'in' ? 'in' : 'part' };
        }
        const part = partsByNode[id];
        return { obj: part.obj, port: part.outPort || 'out', kind: 'part' };
    }

    function readyId(id) {
        let n = byId[id];
        while (n?.kind === 'field') {
            id = n.src;
            n = byId[id];
        }
        return id;
    }

    // Wires into machines, then into outs, scheduled by rank.
    const edges = [];
    for (const n of machineNodes) {
        for (const [port, srcId] of bindInputs(n, graphs)) {
            edges.push({ srcId, dest: partsByNode[n.id].obj, destPort: port, destRank: ranks[n.id], destNode: n });
        }
    }
    if (resultNode.kind === 'tuple') {
        resultNode.elems.forEach((id, i) => {
            edges.push({ srcId: id, dest: outs[graph.outPorts[i]], destPort: graph.outPorts[i], destRank: maxRank + 1 });
        });
    } else if (resultNode.kind === 'call' && graph.outPorts.length > 1) {
        graph.outPorts.forEach((p) => {
            edges.push({
                srcId: graph.result, dest: outs[p], destPort: p, destRank: maxRank + 1, srcPortOverride: p,
            });
        });
    } else {
        edges.push({ srcId: graph.result, dest: outs[graph.outPorts[0]], destPort: graph.outPorts[0], destRank: maxRank + 1 });
    }

    edges.sort((a, b) => a.destRank - b.destRank);

    // Row-wise: one hand per in/const move (first column). They travel in
    // parallel after the shared grab. Last arriver at a gate carries its
    // result; idle hands skip ahead to later columns instead of a new looper.
    const incoming = new Map();
    const outgoing = new Map();
    for (const e of edges) {
        if (e.destNode) {
            const list = incoming.get(e.destNode.id) || [];
            list.push(e);
            incoming.set(e.destNode.id, list);
        }
        const prod = readyId(e.srcId);
        const prodNode = byId[prod];
        if (prodNode && (prodNode.kind === 'call' || prodNode.kind === 'mux')) {
            const list = outgoing.get(prod) || [];
            list.push(e);
            outgoing.set(prod, list);
        }
    }

    const readyAt = {};
    for (const n of graph.nodes) {
        if (n.kind === 'in' || n.kind === 'const') readyAt[n.id] = 0.2;
    }
    const inBusy = {};
    const constBusy = {};
    const outBusy = {};
    const constUse = {};
    const outUse = {};
    const destBusy = {};
    const arrivedAt = {};
    const arrivedHand = {};
    const allHands = [];
    const arrivers = new Map();

    function allocHand(t0 = 0.2) {
        const h = bucket(t0);
        allHands.push(h);
        return h;
    }

    function outKey(src) {
        if (src.kind !== 'part' || !src.obj) return null;
        return `${src.obj.pos.x},${src.obj.pos.y}:${src.port || 'out'}`;
    }

    function destKey(dest) {
        return `${dest.pos.x.toFixed(2)},${dest.pos.y.toFixed(2)}`;
    }

    function applyFeed(b, e) {
        const src = sourceRef(e.srcId);
        if (e.srcPortOverride) src.port = e.srcPortOverride;
        let tStart = (readyAt[readyId(e.srcId)] ?? 0.2) + 0.15;
        if (src.kind === 'in') tStart = Math.max(tStart, inBusy[src.name] ?? 0);
        else if (src.kind === 'const') tStart = Math.max(tStart, constBusy[e.srcId] ?? 0);
        else if (src.kind === 'part') tStart = Math.max(tStart, outBusy[outKey(src)] ?? 0);
        tStart = Math.max(tStart, destBusy[destKey(e.dest)] ?? 0);
        tStart = Math.max(tStart, b.t + 0.15);
        b.t = tStart - 0.15;
        if (src.kind === 'in') {
            const k = inUseIndex[src.name]++;
            // First take pokes the in-port (spawns inValue). Later takes ditto
            // with copy-grab so they do not steal the first marble.
            const tGrab = feed(b, src.obj, e.dest, e.destPort, k === 0 ? null : 'around', k === 0 ? 'poke' : 'copy-grab', book, objects);
            inBusy[src.name] = tGrab + 0.55;
        } else if (src.kind === 'const') {
            const k = constUse[e.srcId] || 0;
            constUse[e.srcId] = k + 1;
            const tGrab = feed(b, src.obj, e.dest, e.destPort, k === 0 ? null : 'around', 'copy-grab', book, objects);
            constBusy[e.srcId] = tGrab + 0.55;
        } else {
            const ok = outKey(src);
            const k = ok ? (outUse[ok] || 0) : 0;
            if (ok) outUse[ok] = k + 1;
            // First consumer pops the out; later consumers copy-grab that value
            // instead of popping an empty queue.
            carry(b, src.obj, src.port, e.dest, e.destPort, 0.15, k === 0 ? 'poke' : 'copy-grab', k === 0, book, objects);
            if (ok) outBusy[ok] = b.t + 0.25;
        }
        destBusy[destKey(e.dest)] = b.t + 0.25;
        arrivedAt[`${destKey(e.dest)}:${e.destPort}`] = b.t;
        return b;
    }

    // Row-wise: one hand per in/const move (first column). They travel in
    // parallel after the shared grab. Last arriver at a gate carries its
    // result; the other hands skip ahead instead of a new idle looper.
    for (const n of machineNodes) {
        const fromLeaf = (incoming.get(n.id) || []).filter((e) => {
            const k = sourceRef(e.srcId).kind;
            return k === 'in' || k === 'const';
        });
        const list = [];
        for (const e of fromLeaf) {
            const h = allocHand(0.2);
            applyFeed(h, e);
            list.push(h);
        }
        arrivers.set(n.id, list);
    }

    for (let r = 1; r <= maxRank; r++) {
        for (const n of byRank[r] || []) {
            const list = arrivers.get(n.id) || [];
            for (const e of (incoming.get(n.id) || []).filter((x) => sourceRef(x.srcId).kind === 'part')) {
                const k = `${destKey(e.dest)}:${e.destPort}`;
                if (arrivedHand[k]) list.push(arrivedHand[k]);
            }
            if (!list.length) continue;
            const win = list.reduce((a, b) => (a.t >= b.t ? a : b));
            readyAt[n.id] = win.t + 0.4;
            const idle = list.filter((h) => h !== win);
            const outWires = outgoing.get(n.id) || [];
            outWires.forEach((e, i) => {
                const h = i === 0 ? win : (idle[i - 1] || win);
                applyFeed(h, e);
                arrivedHand[`${destKey(e.dest)}:${e.destPort}`] = h;
            });
        }
    }

    allHands.forEach((h) => pushRec(recs, h, LOOP));

    return snapshotWithLoopers(objects, recs, LOOP);
}

function buildPrimitiveSnapshot(graph, prim, demo) {
    const n = graph.params.length;
    const inDy = 2.6;
    const inY0 = 16.5 + (n - 1) * inDy / 2;
    const inObjs = graph.params.map((p, i) => inPort(p, { x: 5.5, y: inY0 - i * inDy }, demo[p]));
    const op = opBox(prim, { x: 16, y: 16.5 });
    const out = outPort(graph.outPorts[0], { x: 28, y: 16.5 });
    const recs = [];
    const LOOP = 8;
    const book = createChannelBook();
    const boxes = [...inObjs, op, out];
    const hands = graph.params.map(() => bucket(0.2));
    let destT = 0;
    graph.params.forEach((p, i) => {
        hands[i].t = Math.max(hands[i].t, destT);
        feed(hands[i], inObjs[i], op, prim.params[i], i === 0 ? null : 'around', 'poke', book, boxes);
        destT = hands[i].t + 0.25;
    });
    const win = hands.reduce((a, b) => (a.t >= b.t ? a : b));
    win.t = Math.max(win.t, destT + 0.4);
    carry(win, op, 'out', out, graph.outPorts[0], 0.15, 'poke', true, book, boxes);
    hands.forEach((h) => pushRec(recs, h, LOOP));
    return snapshotWithLoopers([...inObjs, op, out], recs, LOOP);
}

function chipInterface(g, demo) {
    const d = demo || demoFor(g);
    const shown = {};
    for (const [k, v] of Object.entries(d)) shown[k] = v == null ? '' : String(v);
    return {
        inPorts: g.params.slice(),
        outPorts: g.outPorts.slice(),
        demo: shown,
        chip: g.name,
        lang: 'mimas',
    };
}

function buildDemoSnapshot(ids, graphs) {
    const objects = [];
    Object.values(graphs).forEach((g, i) => {
        if (!ids[g.name]) return;
        const col = i % 4;
        const row = Math.floor(i / 4);
        const x = 7 + col * 10;
        const y = 24 - row * 7;
        objects.push(childModule(fnSpec(g), ids[g.name], { x, y }));
        const d = demoFor(g);
        g.params.forEach((p, pi) => {
            if (d[p] === undefined) return;
            objects.push(valueBox({ x: x - 2.2, y: y + 1.4 - pi * 0.85 }, d[p]));
        });
    });
    return emptySnapshot(objects);
}

/**
 * Install compiled Mimas chip Places on `world`.
 * @returns {{ ids: Record<string,string>, changed: boolean }}
 */
export function ensureMimasChipPlaces(world, newLevelId, source = DEFAULT_SOURCE) {
    if (!world || !Array.isArray(world.levels)) return { ids: {}, changed: false };
    const graphs = compiledLibrary(source);
    const now = Date.now();
    let changed = false;
    const byName = new Map(world.levels.map((l) => [l.name, l]));
    const ids = {};

    for (const g of Object.values(graphs)) {
        let level = byName.get(g.name);
        if (!level) {
            level = {
                id: newLevelId(),
                name: g.name,
                snapshot: emptySnapshot([]),
                interface: chipInterface(g),
                createdAt: now,
                updatedAt: now,
                thumbnail: null,
                tag: MIMAS_CHIPS_TAG,
                mimasLayoutVersion: 0,
            };
            world.levels.push(level);
            byName.set(g.name, level);
            changed = true;
        }
        ids[g.name] = level.id;
    }

    for (const g of Object.values(graphs)) {
        const level = byName.get(g.name);
        if (!level) continue;
        if (level.tag && level.tag !== MIMAS_CHIPS_TAG) continue;
        const needs = level.mimasLayoutVersion !== MIMAS_CHIPS_LAYOUT_VERSION || level.interface?.lang !== 'mimas';
        if (!needs) continue;
        level.snapshot = buildFnSnapshot(g.name, ids, demoFor(g), source);
        level.interface = chipInterface(g);
        level.tag = MIMAS_CHIPS_TAG;
        level.mimasLayoutVersion = MIMAS_CHIPS_LAYOUT_VERSION;
        level.updatedAt = now;
        changed = true;
    }

    let demo = byName.get(MIMAS_DEMO_PLACE);
    if (!demo) {
        demo = {
            id: newLevelId(),
            name: MIMAS_DEMO_PLACE,
            snapshot: emptySnapshot([]),
            interface: null,
            createdAt: now,
            updatedAt: now,
            thumbnail: null,
            tag: MIMAS_CHIPS_TAG,
            mimasLayoutVersion: 0,
        };
        world.levels.push(demo);
        byName.set(MIMAS_DEMO_PLACE, demo);
        changed = true;
    }
    ids[MIMAS_DEMO_PLACE] = demo.id;
    if (!demo.tag || demo.tag === MIMAS_CHIPS_TAG) {
        if (demo.mimasLayoutVersion !== MIMAS_CHIPS_LAYOUT_VERSION) {
            demo.snapshot = buildDemoSnapshot(ids, graphs);
            demo.interface = null;
            demo.tag = MIMAS_CHIPS_TAG;
            demo.mimasLayoutVersion = MIMAS_CHIPS_LAYOUT_VERSION;
            demo.updatedAt = now;
            changed = true;
        }
    }
    return { ids, changed };
}

export function parseMimasChips(source) { return parse(source); }
export function lowerMimasFn(fn) { return lowerFn(fn); }
