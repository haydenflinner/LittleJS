/**
 * Logical objects - Box2dObject subclasses with .type that dispatch to collisionSystem on beginContact.
 * Used by Eval World scene (scene 11).
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { collisionSystem } from './collisionSystem.js';
import { onMagnetEndContact } from './magnetism.js';
const { vec2, drawText, drawRect, drawPoly, rgb, hsl, drawCircle, drawLine } = LJS;

/** Duration (seconds) that a value box pulses after the playhead triggers it. */
const PLAYHEAD_TRIGGER_PULSE_DURATION = 0.28;
/** Bright color blended in during pulse (warm highlight). */
const PLAYHEAD_PULSE_COLOR = rgb(0.3, 1, 0.95);

/** Grey for empty parameter slots. */
const SLOT_EMPTY_COLOR = rgb(0.15, 0.18, 0.28);

/** Dark outline color for all object labels — keeps text readable over any glow or background. */
const TEXT_OUTLINE = rgb(0, 0, 0, 0.88);

/** Max chars to show in a slot; longer values get truncated. */
const SLOT_VALUE_MAX_LEN = 6;

/** Port circle radius used by `_portLayout`. */
export const PORT_SLOT_R = 0.26;
/**
 * Extra body past `out` so a grab on out cannot overlap a neighbor's in.
 * Do not pad the in-face the same way — incoming pokes then hit the wall
 * before the slot and the value falls (seen on Mux4 sel→bit0).
 */
export const PORT_OUT_PAD = 0.5;
export function portInEdgeInset(slotR = PORT_SLOT_R) {
    return slotR * 1.6;
}
export function portOutEdgeInset(slotR = PORT_SLOT_R) {
    return slotR * 1.6 + PORT_OUT_PAD;
}
export function portedBodyWidth(inner = 2.5) {
    return inner + PORT_OUT_PAD;
}

function slotDisplayValue(v) {
    // ∅ (empty value) as param is distinct from param not specified
    if (v === undefined || v === null) return '∅';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length <= SLOT_VALUE_MAX_LEN ? s : s.slice(0, SLOT_VALUE_MAX_LEN - 1) + '…';
}

/**
 * Shared port-slot renderer used by LogicalFunctionObject and LogicalModuleObject.
 * Draws a circle for each slot with fill/border based on state, plus value and name labels.
 */
function _renderPortSlots(slots, queues, singleSlot, isIn, highlightPortName, handleR, ts, slotR, editingPorts) {
    for (const { name, pos } of slots) {
        const hl = highlightPortName === name;
        const val = singleSlot ? queues[name] : (queues[name]?.[0] ?? null);
        const hasValue = val !== null && val !== undefined;
        let fill, border;
        if (editingPorts) {
            fill = hsl(0.12, 1, 0.12);
            border = hsl(0.15, 1, 0.65, 0.95);
        } else if (hl) {
            fill = hsl(0.38, 1, 0.10);
            border = NEON_GREEN;
        } else if (hasValue) {
            fill = hsl(0.54, 1, 0.10);
            border = NEON_CYAN;
        } else {
            fill = SLOT_EMPTY_COLOR;
            border = isIn ? hsl(0.38, 0.6, 0.35) : hsl(0.87, 0.6, 0.35);
        }
        drawCircle(pos, handleR, fill, 0.04, border, false);
        if (!editingPorts && hasValue) drawText(slotDisplayValue(val), pos, ts, NEON_WHITE, ts * 0.1, TEXT_OUTLINE, 'center');
        const labelCol = isIn ? hsl(0.38, 0.8, 0.6) : hsl(0.87, 0.8, 0.65);
        const labelXOffset = isIn ? slotR * 2.2 : -slotR * 2.2;
        const labelAlign   = isIn ? 'left' : 'right';
        drawText(name, vec2(pos.x + labelXOffset, pos.y), ts * 0.72, labelCol, ts * 0.07, TEXT_OUTLINE, labelAlign);
    }
}

const density = 1;
const friction = 0.5;
const restitution = 0.2;

/** Circle diameter from size vec2 (inscribed so circle fits inside box). Used for consistent value collisions. */
function circleDiameterFromSize(size) {
    return Math.min(size.x, size.y);
}

let nextValueId = 1;

// Neon color palette
const NEON_CYAN   = hsl(0.54, 1, 0.62);
const NEON_GREEN  = hsl(0.38, 1, 0.58);
const NEON_PURPLE = hsl(0.75, 1, 0.68);
const NEON_AMBER  = hsl(0.12, 1, 0.65);
const NEON_PINK   = hsl(0.87, 1, 0.65);
const NEON_BLUE   = hsl(0.60, 1, 0.62);
const NEON_WHITE  = hsl(0.55, 0.3, 0.92);

// Body fill colors — dark but visible against the dark navy background
const BODY_VALUE    = hsl(0.60, 0.5, 0.16);   // blue-tinted dark
const BODY_FUNCTION = hsl(0.75, 0.5, 0.16);   // purple-tinted dark
const BODY_EVAL     = hsl(0.12, 0.5, 0.15);   // amber-tinted dark
const BODY_MAGNET   = hsl(0.47, 0.5, 0.16);   // teal-tinted dark
const BODY_PRISM    = hsl(0.73, 0.5, 0.14);   // violet-tinted dark
const BODY_GATE     = hsl(0.48, 0.55, 0.14);  // teal transistor
const BODY_COPY     = hsl(0.60, 0.5, 0.16);
const BODY_IN       = hsl(0.38, 0.5, 0.16);   // green-tinted dark
const BODY_OUT      = hsl(0.87, 0.5, 0.16);   // pink-tinted dark
const BODY_LIST     = hsl(0.60, 0.5, 0.16);
const BODY_MODULE   = hsl(0.62, 0.4, 0.15);

/**
 * Draw a neon glow ring around a world-space circle on the 2D overlay canvas.
 * @param {Vector2} pos - world position
 * @param {number} worldRadius - radius in world units
 * @param {string} glowColor - CSS color string
 * @param {number} [lineW=2] - canvas line width in px
 * @param {number} [blur=16] - shadow blur in px
 */
function drawGlowRing(pos, worldRadius, glowColor, lineW = 2, blur = 16) {
    const ctx = LJS.mainContext;
    if (!ctx) return;
    const sp = LJS.worldToScreen(pos);
    const sr = worldRadius * LJS.cameraScale;
    ctx.save();
    ctx.shadowBlur   = blur;
    ctx.shadowColor  = glowColor;
    ctx.strokeStyle  = glowColor;
    ctx.lineWidth    = lineW;
    ctx.globalAlpha  = 0.85;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, Math.max(1, sr), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
}

/**
 * Draw a neon filled circle (used for port dots and slots).
 */
function drawGlowDot(pos, worldRadius, fillColor, glowColor) {
    const ctx = LJS.mainContext;
    if (!ctx) return;
    const sp = LJS.worldToScreen(pos);
    const sr = worldRadius * LJS.cameraScale;
    ctx.save();
    ctx.shadowBlur  = 10;
    ctx.shadowColor = glowColor;
    ctx.fillStyle   = fillColor;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, Math.max(1, sr), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

/**
 * Value object - a physical box that carries a logical value. Collides with function/stack/wall.
 */
export class LogicalValueObject extends LJS.Box2dObject {
    constructor(pos, size, value) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        super(pos, size, 0, 0, BODY_VALUE.copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'value';
        this.value = value;
        this.toStringCached = String(value);
        this.ghost = false;
        this.valueId = nextValueId++;
        /** Home position (world vec2). When set, object can respawn here at next bar after being destroyed (e.g. by lava). */
        this.homePosition = undefined;
        /** Home angle in radians. Optional; used when respawning at home. */
        this.homeAngle = undefined;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    /** Mark current position (and angle) as this value's home. Used by the home tool. */
    setHome() {
        if (this.pos) this.homePosition = vec2(this.pos.x, this.pos.y);
        this.homeAngle = typeof this.body?.GetAngle === 'function' ? this.body.GetAngle() : 0;
    }

    render() {
        const isGhost = !!this._copyToolDeferSolidPhysics;
        const GHOST_ALPHA = 0.35;

        // Color pulse when playhead triggers
        let savedColor = null;
        if (this.playheadTriggerTime != null) {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
            const speed = Math.max(0.01, this.playheadTriggerGameSpeed ?? 1);
            const duration = PLAYHEAD_TRIGGER_PULSE_DURATION / speed;
            const elapsed = now - this.playheadTriggerTime;
            if (elapsed >= duration) {
                this.playheadTriggerTime = null;
            } else {
                const t = elapsed / duration;
                const pulseFactor = 1 - t * t;
                savedColor = this.color.copy();
                this.color.set(
                    savedColor.r * (1 - pulseFactor) + PLAYHEAD_PULSE_COLOR.r * pulseFactor,
                    savedColor.g * (1 - pulseFactor) + PLAYHEAD_PULSE_COLOR.g * pulseFactor,
                    savedColor.b * (1 - pulseFactor) + PLAYHEAD_PULSE_COLOR.b * pulseFactor,
                    1
                );
            }
        }
        const savedAlpha = this.color.a;
        if (isGhost) this.color.a = savedAlpha * GHOST_ALPHA;
        super.render();
        this.color.a = savedAlpha;
        if (savedColor) this.color.setFrom(savedColor);

        // Neon glow ring
        if (!isGhost) {
            const r = circleDiameterFromSize(this.size) / 2;
            const isPulsing = this.playheadTriggerTime != null;
            const glowCol = isPulsing ? 'rgba(80,255,220,0.95)' : 'rgba(0,220,255,0.75)';
            drawGlowRing(this.pos, r, glowCol, 1.5, isPulsing ? 22 : 14);
        }

        // Value text
        const text = (this.value === undefined || this.value === null) ? '∅' : String(this.value);
        const textSize = Math.min(this.size.x, this.size.y) * 0.5;
        drawText(text, this.pos, textSize, isGhost ? hsl(0.55, 0.3, 0.7, GHOST_ALPHA) : NEON_WHITE, textSize * 0.1, TEXT_OUTLINE, 'center');

        // Home indicator — small amber corner dot
        if (this.homePosition != null && !isGhost) {
            const corner = vec2(this.pos.x + this.size.x / 2 - 0.12, this.pos.y + this.size.y / 2 - 0.12);
            drawRect(corner, vec2(0.2, 0.2), NEON_AMBER, 0);
        }
    }

    beginContact(other) {
        if (this._copyToolDeferSolidPhysics) {
            this._copyToolContactCount = (this._copyToolContactCount | 0) + 1;
            this._copyToolSeparateAccum = 0;
        }
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact(other) {
        if (this._copyToolDeferSolidPhysics) {
            this._copyToolContactCount = Math.max(0, (this._copyToolContactCount | 0) - 1);
        }
        if (!this._activeCopyContacts || typeof this._activeCopyContacts.delete !== 'function') return;
        this._activeCopyContacts.delete(other);
    }

    /** Debug overlay "--- object info ---" shows this; include logical value. */
    toString() {
        const base = super.toString ? super.toString() : '';
        const display = (this.value === undefined || this.value === null) ? '∅' : (typeof this.value === 'string' ? `"${this.value}"` : String(this.value));
        return (base ? base + '\n' : '') + 'value = ' + display;
    }
}

/**
 * Base class for all port-bearing objects (operators and places).
 *
 * LogicalFunctionObject (built-in operators with code-based eval) and LogicalModuleObject
 * (user-created places with recording-based eval) share the same port protocol.
 * Eventually the distinction between these may collapse: a "given place" shipped with the
 * software could simply be a module whose eval strategy is a jsFuncName rather than a
 * physics recording — at which point this base class covers both cases fully.
 */
/** Optional listener for Place-scan (and similar): entered/exited param, out ready/popped. */
let _portEventSink = null;
export function setPortEventSink(fn) {
    _portEventSink = typeof fn === 'function' ? fn : null;
}

function _portObjName(obj) {
    return obj.label || obj.moduleDef?.name || obj.paramName || obj.type || '?';
}

function _portSlotPos(obj, side, port) {
    try {
        const layout = typeof obj._portLayout === 'function' ? obj._portLayout() : null;
        const slots = side === 'out' ? layout?.outSlots : layout?.inSlots;
        const slot = slots?.find((s) => s.name === port);
        if (slot?.pos) return { x: slot.pos.x, y: slot.pos.y };
    } catch (_) {}
    return { x: obj.pos?.x ?? 0, y: obj.pos?.y ?? 0 };
}

function _emitPortEvent(kind, obj, port, value) {
    if (!_portEventSink) return;
    const side = kind.startsWith('out') ? 'out' : 'in';
    const pos = _portSlotPos(obj, side, port);
    const name = _portObjName(obj);
    const at = `${Math.round(pos.x)},${Math.round(pos.y)}`;
    const fmt = (v) => {
        if (v === undefined || v === null) return '∅';
        if (Array.isArray(v)) return v.length > 8 ? `[${v.length}]` : `[${v.join('')}]`;
        return String(v);
    };
    const labels = {
        'entered-param': `${name}.${port} ← ${fmt(value)}  @${at}`,
        'exited-param': `${name}.${port} empty  @${at}`,
        'out-ready': `${name}.${port} ready  @${at}`,
        'out-popped': `${name}.${port} popped  @${at}`,
    };
    _portEventSink({ kind, x: pos.x, y: pos.y, port, value, name, label: labels[kind] || `${name}.${port}` });
}

export class LogicalPortedObject extends LJS.Box2dObject {
    constructor(pos, size, bodyColor, renderOrder = 0) {
        super(pos, size, 0, 0, bodyColor, LJS.box2d.bodyTypeDynamic, renderOrder);
        this.inQueues  = {};
        this.outQueues = {};
        this._highlightPort  = null;
        this._highlightValue = null;
        this.ghost = false;
        this.pinned = false;
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
    }

    pushIn(portName, value) {
        if (!(portName in this.inQueues)) return false;
        if (this.inQueues[portName] !== null) return false;
        this.inQueues[portName] = value;
        _emitPortEvent('entered-param', this, portName, value);
        return true;
    }

    clearIn(portName) {
        if (!(portName in this.inQueues)) return;
        const prev = this.inQueues[portName];
        this.inQueues[portName] = null;
        if (prev !== null && prev !== undefined) {
            _emitPortEvent('exited-param', this, portName, prev);
        }
    }

    popOut(portName) {
        const q = this.outQueues[portName];
        const v = (q && q.length) ? q.shift() : undefined;
        if (v !== undefined) _emitPortEvent('out-popped', this, portName, v);
        return v;
    }

    pushOut(portName, value) {
        if (this.outQueues[portName] === undefined) return;
        this.outQueues[portName].push(value);
        _emitPortEvent('out-ready', this, portName, value);
    }

    getPortAtPos(worldPos) {
        const { inSlots, outSlots, slotR } = this._portLayout();
        const hit2 = (slotR * 2.0) ** 2;
        let best = null, bestD2 = hit2;
        for (const { name, pos } of inSlots) {
            const d2 = (worldPos.x - pos.x) ** 2 + (worldPos.y - pos.y) ** 2;
            if (d2 < bestD2) { bestD2 = d2; best = { kind: 'in', name }; }
        }
        for (const { name, pos } of outSlots) {
            const d2 = (worldPos.x - pos.x) ** 2 + (worldPos.y - pos.y) ** 2;
            if (d2 < bestD2) { bestD2 = d2; best = { kind: 'out', name }; }
        }
        return best;
    }

    nearestInPort(worldPos) {
        const { inSlots } = this._portLayout();
        if (!inSlots.length) return null;
        // destHold parks ~0.95 inside the slot. Neighbor slots are 0.88 apart, so a
        // hit on the left face at the wrong Y must not steal the middle pin.
        // Match by Y-band (half slot spacing) so gravity sag of ~0.3 still seats
        // the aimed pin; Euclidean nearest would pick the neighbor below.
        if (inSlots.length === 1) {
            const pos = inSlots[0].pos;
            const d2 = (worldPos.x - pos.x) ** 2 + (worldPos.y - pos.y) ** 2;
            return d2 < 1.15 * 1.15 ? inSlots[0].name : null;
        }
        const spacing = Math.abs(inSlots[0].pos.y - inSlots[1].pos.y) || 0.88;
        const half = spacing * 0.5;
        let best = null, bestDy = half;
        for (const { name, pos } of inSlots) {
            const dx = worldPos.x - pos.x;
            const dy = Math.abs(worldPos.y - pos.y);
            if (dx < -1.2 || dx > 1.6) continue;
            if (dy < bestDy) { bestDy = dy; best = name; }
        }
        return best;
    }

    render() {
        super.render();
        const ctx = LJS.mainContext;
        if (ctx) {
            const sp = LJS.worldToScreen(this.pos);
            const sw = this.size.x * LJS.cameraScale;
            const sh = this.size.y * LJS.cameraScale;
            ctx.save();
            ctx.shadowBlur  = 18;
            ctx.shadowColor = 'rgba(0,200,255,0.7)';
            ctx.strokeStyle = 'rgba(0,200,255,0.75)';
            ctx.lineWidth   = 2;
            ctx.strokeRect(sp.x - sw / 2, sp.y - sh / 2, sw, sh);
            ctx.restore();
        }
    }

    beginContact(other) {
        if (other?.type === 'value') {
            const portName = this.nearestInPort(other.pos || this.pos);
            if (portName) this._highlightPort = { kind: 'in', name: portName };
            this._highlightValue = other;
        }
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact(other) {
        if (other === this._highlightValue) {
            this._highlightPort  = null;
            this._highlightValue = null;
        }
    }
}

/**
 * Built-in operator — a LogicalPortedObject that auto-evaluates via JS/Fennel when all
 * input ports are filled, then holds the result in its output port until clicked.
 */
export class LogicalFunctionObject extends LogicalPortedObject {
    constructor(pos, size, params, jsFuncName, label) {
        const paramNames = Array.isArray(params) ? params.map(String)
            : Array.from({ length: typeof params === 'number' ? params : 2 }, (_, i) => String.fromCharCode(97 + i));
        if (!size) size = vec2(portedBodyWidth(2.5), Math.max(1.2, paramNames.length * 0.85 + 0.35));
        else size = typeof size === 'number' ? vec2(size) : size;
        super(pos, size, BODY_FUNCTION.copy());
        this.type = 'function';
        this.params = paramNames;
        this.inQueues  = Object.fromEntries(paramNames.map(p => [p, null]));
        this.outQueues = { out: [] };
        this.jsFuncName = jsFuncName || '';
        this.fennelFuncName = null;
        this.label = label != null ? String(label) : (jsFuncName || '?');
        // A box fixture, not an inscribed circle: _portLayout() below positions ports against
        // this.size's half-width/height, so the collision boundary needs to match that box
        // exactly or contact can register far from where a port is actually drawn (worst on
        // wide multi-param boxes, where an inscribed circle falls well short of the corners).
        this.addBox(size, vec2(), 0, density, friction, restitution);
        this.setFixedRotation(true); // ports/border render axis-aligned; keep the box matching
    }

    _portLayout() {
        const hw = this.size.x / 2;
        const slotR = PORT_SLOT_R;
        const inX = portInEdgeInset(slotR);
        const outX = portOutEdgeInset(slotR);
        const spacing = Math.min(0.88, (this.size.y - 0.25) / Math.max(1, this.params.length));
        const inSlots = this.params.map((name, i) => {
            // i=0 at the top (higher y) so in-port columns and nested modules don't cross
            const y = this.pos.y + ((this.params.length - 1) / 2 - i) * spacing;
            return { name, pos: vec2(this.pos.x - hw + inX, y) };
        });
        return { inSlots, outSlots: [{ name: 'out', pos: vec2(this.pos.x + hw - outX, this.pos.y) }], slotR };
    }

    render() {
        super.render(); // body fill + cyan border
        const { inSlots, outSlots, slotR } = this._portLayout();
        const ts = slotR * 0.82;
        const lbl = Math.min(this.size.x * 0.22, this.size.y * 0.28);
        drawText(this.label, this.pos, lbl, NEON_PURPLE, lbl * 0.1, TEXT_OUTLINE, 'center');
        _renderPortSlots(inSlots,  this.inQueues,  true,  true,  this._highlightPort?.name ?? null, slotR * 1.7, ts, slotR, false);
        _renderPortSlots(outSlots, this.outQueues, false, false, null, slotR * 1.7, ts, slotR, false);
    }
}

const BODY_PYRET_VALUE = hsl(0.08, 0.5, 0.16);  // orange-tinted dark — visually distinct from plain values
const BODY_PYRET_CODE  = hsl(0.70, 0.5, 0.15);  // indigo-tinted dark
const NEON_ORANGE = hsl(0.08, 1, 0.62);

/**
 * A physical reference into the one shared, persistent Pyret program (see pyretEnv.js) — not
 * a decoded JS value. `pyretVarName` is the bound variable; `displayText` is a cached printed
 * snapshot for the label (a table prints as a small text grid, a scalar as its own text).
 * `.value` aliases `pyretVarName` so the existing port-absorb machinery (which stores whatever
 * `pushIn`/`pushOut` are handed, keyed generically off `.value`) works unmodified — a
 * PyretCodeObject's input queue ends up holding the variable-name string it needs, for free.
 */
export class PyretValueObject extends LJS.Box2dObject {
    constructor(pos, size, pyretVarName, displayText) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1.4));
        super(pos, size, 0, 0, BODY_PYRET_VALUE.copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'pyret-value';
        this.pyretVarName = pyretVarName;
        this.displayText = displayText || '';
        this.ghost = false;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    get value() { return this.pyretVarName; }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(255,150,0,0.75)', 1.5, 14);
        const textSize = Math.min(this.size.x, this.size.y) * 0.32;
        // Multi-line display (tables print as one row per line) — draw each line stacked.
        const lines = (this.displayText || '∅').split('\n').slice(0, 4);
        const lineH = textSize * 1.15;
        const startY = this.pos.y - (lines.length - 1) * lineH / 2;
        lines.forEach((line, i) => {
            const shown = line.length > 14 ? line.slice(0, 13) + '…' : line;
            drawText(shown, vec2(this.pos.x, startY + i * lineH), textSize, NEON_ORANGE, textSize * 0.1, TEXT_OUTLINE, 'center');
        });
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }
    endContact() {}

    toString() {
        const base = super.toString ? super.toString() : '';
        return (base ? base + '\n' : '') + `pyret ${this.pyretVarName} =\n${this.displayText}`;
    }
}

/**
 * Configured with a Google Sheet link (spreadsheet ID / sheet name / header-row flag). Poking
 * it (double-click, see game.js) defines a table variable in the shared Pyret program and
 * spawns a PyretValueObject bound to it. v1 stub: always defines a fixed sample table
 * (matching Pyret's own docs' `my-table` example) regardless of config — see
 * evalWorld.js's grabFromTableFactory for the TODO(real gdrive-sheets) swap-in point.
 */
export class TableFactoryObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1.8));
        super(pos, size, 0, 0, hsl(0.32, 0.5, 0.16).copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'table-factory';
        this.sheetId = '';
        this.sheetName = '';
        this.hasHeaderRow = true;
        this.ghost = false;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(120,255,140,0.75)', 1.5, 14);
        const textSize = Math.min(this.size.x, this.size.y) * 0.35;
        drawText('📊', this.pos, textSize * 1.4, NEON_WHITE, 0);
        const label = this.sheetId ? this.sheetId.slice(0, 8) + '…' : '(unconfigured)';
        drawText(label, vec2(this.pos.x, this.pos.y + textSize), textSize * 0.4, hsl(0.32, 0.8, 0.7), textSize * 0.05, TEXT_OUTLINE, 'center');
    }

    beginContact() {} // not port-bearing; grabbing happens via double-click, not physical contact
    endContact() {}
}

/**
 * Drop a PyretValueObject through this to run configured Pyret source against it. One named
 * input port (paramName is the local name codeSource refers to, e.g. "my-table"); evaluation
 * appends `${paramName} = ${incomingVarName}` plus codeSource as new definitions in the shared
 * Pyret program (see collisionSystem.js's _evalPyretCodeAndSpawnResult) and queues the result
 * on the 'out' port, popped the same way a LogicalFunctionObject's result already is.
 */
export class PyretCodeObject extends LogicalPortedObject {
    constructor(pos, size, paramName, codeSource) {
        if (!size) size = vec2(portedBodyWidth(2.6), 1.6);
        else size = typeof size === 'number' ? vec2(size) : size;
        super(pos, size, BODY_PYRET_CODE.copy());
        this.type = 'pyret-code';
        this.paramName = paramName || 'my-table';
        this.codeSource = codeSource || 'sieve my-table using age:\n  age >= 16\nend';
        this.inQueues = { [this.paramName]: null };
        this.outQueues = { out: [] };
        // See LogicalFunctionObject's constructor: box fixture (not inscribed circle) so the
        // collision boundary matches _portLayout()'s box-half-width-based port placement.
        this.addBox(size, vec2(), 0, density, friction, restitution);
        this.setFixedRotation(true);
    }

    _portLayout() {
        const hw = this.size.x / 2;
        const slotR = PORT_SLOT_R;
        const inX = portInEdgeInset(slotR);
        const outX = portOutEdgeInset(slotR);
        return {
            inSlots: [{ name: this.paramName, pos: vec2(this.pos.x - hw + inX, this.pos.y) }],
            outSlots: [{ name: 'out', pos: vec2(this.pos.x + hw - outX, this.pos.y) }],
            slotR,
        };
    }

    render() {
        super.render();
        const { inSlots, outSlots, slotR } = this._portLayout();
        const ts = slotR * 0.82;
        const lbl = Math.min(this.size.x * 0.16, this.size.y * 0.22);
        drawText('λ', this.pos, lbl * 1.6, hsl(0.70, 1, 0.68), lbl * 0.1, TEXT_OUTLINE, 'center');
        _renderPortSlots(inSlots,  this.inQueues,  true,  true,  this._highlightPort?.name ?? null, slotR * 1.7, ts, slotR, false);
        _renderPortSlots(outSlots, this.outQueues, false, false, null, slotR * 1.7, ts, slotR, false);
    }
}

/**
 * Eval object - when a fully-applied function collides with this, the function is evaluated and this becomes the result value.
 */
export class LogicalEvalObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        super(pos, size, 0, 0, BODY_EVAL.copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'eval';
        this.value = undefined;
        this.toStringCached = '?';
        this.ghost = false;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(255,190,0,0.8)', 1.5, 14);
        const textSize = Math.min(this.size.x, this.size.y) * 0.5;
        const text = this.type === 'eval' ? 'eval' : String(this.value);
        drawText(text, this.pos, textSize, NEON_AMBER, textSize * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/**
 * Magnet object - attracts (positive strength) or repels (negative strength) nearby physics objects.
 */
export class LogicalMagnetObject extends LJS.Box2dObject {
    constructor(pos, size, magneticStrength, magneticRadius = 12) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        super(pos, size, 0, 0, BODY_MAGNET.copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'magnet';
        this.magneticStrength = magneticStrength;
        this.magneticRadius = magneticRadius;
        this.ghost = false;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        const isNorth = this.magneticStrength > 0;
        const glowCol = isNorth ? 'rgba(0,255,120,0.85)' : 'rgba(255,60,120,0.85)';
        drawGlowRing(this.pos, r, glowCol, 1.5, 16);
        const textSize = Math.min(this.size.x, this.size.y) * 0.45;
        const label = isNorth ? 'N' : 'S';
        drawText(label, this.pos, textSize, isNorth ? NEON_GREEN : NEON_PINK, textSize * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact(other) {
        const w = collisionSystem.getGameContext();
        if (w?.gameWorld && other) onMagnetEndContact(w.gameWorld, this, other);
    }
}

/**
 * Image object - a physical box that displays a user-uploaded image.
 */
export class LogicalImageObject extends LJS.Box2dObject {
    constructor(pos, size, image) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        super(pos, size, 0, 0, BODY_VALUE.copy(), LJS.box2d.bodyTypeDynamic);
        this.type = 'image';
        /** @type {HTMLImageElement|null} */
        this.image = image || null;
        this.ghost = false;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    render() {
        const img = this.image;
        if (!img || !img.complete || !img.naturalWidth) {
            super.render();
            return;
        }
        const ctx = LJS.mainContext;
        if (!ctx) return;
        const pos = LJS.worldToScreen(this.pos);
        const size = this.size.scale(LJS.cameraScale);
        const angle = this.angle - LJS.cameraAngle;
        ctx.save();
        ctx.translate(pos.x + 0.5, pos.y + 0.5);
        ctx.rotate(angle);
        ctx.drawImage(img, -size.x / 2, -size.y / 2, size.x, size.y);
        ctx.restore();
        // Glow border
        drawGlowRing(this.pos, Math.min(this.size.x, this.size.y) / 2, 'rgba(0,180,255,0.6)', 1.5, 10);
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/** Rotate a point 90° clockwise: (x, y) → (y, -x). */
function rotate90CW(p) {
    return vec2(p.y, -p.x);
}

/** Triangle points in local space. */
function prismTrianglePoints(halfWidth, halfHeight) {
    const raw = [
        vec2(halfWidth, -halfHeight),
        vec2(halfWidth, halfHeight),
        vec2(-halfWidth, 0),
    ];
    return raw.map(rotate90CW);
}

/**
 * Prism object - a triangle that boosts passing value objects.
 */
export class LogicalPrismObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        const halfWidth = size.x / 2;
        const halfHeight = size.y / 2;
        super(pos, size, 0, 0, BODY_PRISM.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'prism';
        this.ghost = false;
        this.pinned = true;
        const points = prismTrianglePoints(halfWidth, halfHeight);
        this.addPoly(points, 0, friction, restitution);
        this.setSensor(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
        this.setSensor(this.pinned);
    }

    render() {
        const halfWidth = this.size.x / 2;
        const halfHeight = this.size.y / 2;
        const points = prismTrianglePoints(halfWidth, halfHeight);
        drawPoly(points, BODY_PRISM, 0.05, NEON_PURPLE, this.pos, this.angle);

        // Neon edge on the prism using canvas
        const ctx = LJS.mainContext;
        if (ctx) {
            const sp = LJS.worldToScreen(this.pos);
            const sc = LJS.cameraScale;
            const angle = this.angle - LJS.cameraAngle;
            const worldPts = points.map(p => {
                const rx = p.x * Math.cos(this.angle) - p.y * Math.sin(this.angle);
                const ry = p.x * Math.sin(this.angle) + p.y * Math.cos(this.angle);
                return LJS.worldToScreen(vec2(this.pos.x + rx, this.pos.y + ry));
            });
            ctx.save();
            ctx.shadowBlur  = 14;
            ctx.shadowColor = 'rgba(160,80,255,0.9)';
            ctx.strokeStyle = 'rgba(190,110,255,0.85)';
            ctx.lineWidth   = 2;
            ctx.beginPath();
            ctx.moveTo(worldPts[worldPts.length - 1].x, worldPts[worldPts.length - 1].y);
            for (const p of worldPts) ctx.lineTo(p.x, p.y);
            ctx.closePath();
            ctx.stroke();
            ctx.restore();
        }
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/**
 * Gate / transistor — a prism whose left/right boost is latched from a control port,
 * not from the falling value. Values that hit the left `dir` port set push-left (falsy)
 * or push-right (truthy). Values that fall through the body get that stored thrust.
 * Default mode is push-right so a left-side catcher stays empty until 0 arrives.
 */
export class LogicalGateObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(2.4, 1.8));
        super(pos, size, 0, 0, BODY_GATE.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'gate';
        this.ghost = false;
        this.pinned = true;
        this.invert = false;
        this.chute = false;
        this.modeSign = 1;
        this.modeValue = undefined;
        this.inQueues = { dir: null };
        this._highlightPort = null;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
        this.setSensor(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
        this.setFixedRotation(true);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
        this.setSensor(true);
    }

    latchDir(value) {
        this.modeValue = value;
        this.inQueues.dir = value;
        // Truthy → right, falsy → left. invert swaps that (PMOS vs NMOS) so two
        // gates can share a keep-side without a Not on sel.
        const right = this.invert ? !value : !!value;
        this.modeSign = right ? 1 : -1;
    }

    _portLayout() {
        const hw = this.size.x / 2;
        const slotR = 0.28;
        return {
            inSlots: [{ name: 'dir', pos: vec2(this.pos.x - hw - slotR * 0.15, this.pos.y) }],
            outSlots: [],
            slotR,
        };
    }

    isControlHit(worldPos) {
        if (!worldPos) return false;
        const { inSlots, slotR } = this._portLayout();
        const dir = inSlots[0].pos;
        const dx = worldPos.x - dir.x;
        const dy = worldPos.y - dir.y;
        const r = slotR * 2.4;
        return dx * dx + dy * dy < r * r;
    }

    render() {
        super.render();
        const ctx = LJS.mainContext;
        if (ctx) {
            const sp = LJS.worldToScreen(this.pos);
            const sw = this.size.x * LJS.cameraScale;
            const sh = this.size.y * LJS.cameraScale;
            ctx.save();
            ctx.shadowBlur  = 16;
            ctx.shadowColor = 'rgba(40,220,180,0.75)';
            ctx.strokeStyle = 'rgba(60,230,190,0.85)';
            ctx.lineWidth   = 2;
            ctx.strokeRect(sp.x - sw / 2, sp.y - sh / 2, sw, sh);
            ctx.restore();
        }
        const arrow = this.modeSign < 0 ? '←' : '→';
        const mark = this.invert ? `~${arrow}` : arrow;
        const lbl = Math.min(this.size.x, this.size.y) * 0.55;
        drawText(mark, this.pos, lbl, this.invert ? NEON_PURPLE : NEON_CYAN, lbl * 0.08, TEXT_OUTLINE, 'center');
        const { inSlots, slotR } = this._portLayout();
        const ts = slotR * 0.82;
        _renderPortSlots(inSlots, this.inQueues, true, true, this._highlightPort?.name ?? null, slotR * 1.7, ts, slotR, false);
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/**
 * Copy object - a sensor that emits a cloned value.
 */
export class LogicalCopyObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1));
        super(pos, size, 0, 0, BODY_COPY.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'copy';
        this.ghost = false;
        this.pinned = true;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
        this.setSensor(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
        this.setSensor(this.pinned);
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(40,160,255,0.8)', 1.5, 14);
        const textSize = Math.min(this.size.x, this.size.y) * 0.7;
        drawText('"', this.pos, textSize, NEON_BLUE, textSize * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/**
 * In object - receives values from outside the level.
 */
export class LogicalInObject extends LJS.Box2dObject {
    constructor(pos, size, label) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1.2, 1.2));
        super(pos, size, 0, 0, BODY_IN.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'in';
        this.ghost = false;
        this.pinned = true;
        this.paramName = label != null ? String(label) : '';
        // Empty until a caller / demo plugs a value. Poking an unset in-port grabs nothing.
        this.inValue = undefined;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
        this.setSensor(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
        this.setSensor(this.pinned);
    }

    /** Rename this port. This object's name *is* the interface entry it represents — no separate declaration to sync. */
    setParamName(newName) {
        const trimmed = (newName ?? '').trim();
        if (trimmed) this.paramName = trimmed;
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(0,255,140,0.85)', 1.5, 16);
        const textSize = Math.min(this.size.x, this.size.y) * 0.5;
        const label = this.paramName ? `in ${this.paramName}` : 'in';
        drawText(label, this.pos, textSize, NEON_GREEN, textSize * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {}
    endContact() {}
}

/**
 * Out object - sends values out of the level.
 */
export class LogicalOutObject extends LJS.Box2dObject {
    constructor(pos, size, label) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1.2, 1.2));
        super(pos, size, 0, 0, BODY_OUT.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'out';
        this.ghost = false;
        this.pinned = true;
        this.paramName = label != null ? String(label) : '';
        this.lastOutValue = undefined;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
        this.setSensor(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
        this.setSensor(this.pinned);
    }

    /** Rename this port. This object's name *is* the interface entry it represents — no separate declaration to sync. */
    setParamName(newName) {
        const trimmed = (newName ?? '').trim();
        if (trimmed) this.paramName = trimmed;
    }

    render() {
        super.render();
        const r = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, r, 'rgba(255,60,200,0.85)', 1.5, 16);
        const textSize = Math.min(this.size.x, this.size.y) * 0.5;
        const label = this.paramName ? `out ${this.paramName}` : 'out';
        drawText(label, this.pos, textSize, NEON_PINK, textSize * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact() {}
}

/**
 * List object — a moveable, elliptical deque.
 */
export class LogicalListObject extends LJS.Box2dObject {
    constructor(pos, size) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(1.5, 1));
        super(pos, size, 0, 0, BODY_LIST.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'list';
        this.items = [];
        this.ghost = false;
        this.pinned = false;
        this._highlightEnd = null;
        this._highlightValue = null;
        this.addCircle(circleDiameterFromSize(size), vec2(), density, friction, restitution);
    }

    pushFront(v) { this.items.unshift(v); }
    pushBack(v)  { this.items.push(v); }
    popFront()   { return this.items.length ? this.items.shift() : undefined; }
    popBack()    { return this.items.length ? this.items.pop()   : undefined; }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
    }

    _slots() {
        const r = circleDiameterFromSize(this.size) / 2;
        const lx = r / 2, ly = r / 2;
        return {
            front: vec2(this.pos.x - lx, this.pos.y - ly),
            back:  vec2(this.pos.x + lx, this.pos.y - ly),
            r: r / 3,
        };
    }

    getSlotAtPos(worldPos) {
        const { front, back, r } = this._slots();
        const hit = r * 1.4;
        const dfx = worldPos.x - front.x, dfy = worldPos.y - front.y;
        if (dfx * dfx + dfy * dfy < hit * hit) return 'front';
        const dbx = worldPos.x - back.x, dby = worldPos.y - back.y;
        if (dbx * dbx + dby * dby < hit * hit) return 'back';
        return null;
    }

    render() {
        super.render();

        const { front, back, r } = this._slots();
        const ts = r * 0.9;
        const n = this.items.length;
        const fhl = this._highlightEnd === 'front';
        const bhl = this._highlightEnd === 'back';

        // Main glow ring
        const mainR = circleDiameterFromSize(this.size) / 2;
        drawGlowRing(this.pos, mainR, 'rgba(40,160,255,0.7)', 1.5, 12);

        const labelY = this.pos.y + r;
        const nLabelSize = Math.min(this.size.x, this.size.y) * 0.35;
        drawText(String(n), vec2(this.pos.x, labelY), nLabelSize, NEON_BLUE, nLabelSize * 0.1, TEXT_OUTLINE, 'center');

        // Front slot
        const fFill = fhl ? hsl(0.38, 1, 0.12) : (n > 0 ? hsl(0.54, 1, 0.10) : SLOT_EMPTY_COLOR);
        const fBorder = fhl ? NEON_GREEN : (n > 0 ? NEON_CYAN : hsl(0.55, 0.4, 0.3));
        drawCircle(front, r * 2, fFill, 0.04, fBorder, false);
        if (n > 0) drawText(slotDisplayValue(this.items[0]), front, ts, NEON_CYAN, ts * 0.1, TEXT_OUTLINE, 'center');

        // Back slot
        const bFill = bhl ? hsl(0.38, 1, 0.12) : (n >= 2 ? hsl(0.54, 1, 0.10) : SLOT_EMPTY_COLOR);
        const bBorder = bhl ? NEON_GREEN : (n >= 2 ? NEON_CYAN : hsl(0.55, 0.4, 0.3));
        drawCircle(back, r * 2, bFill, 0.04, bBorder, false);
        if (n >= 2) drawText(slotDisplayValue(this.items[n - 1]), back, ts, NEON_CYAN, ts * 0.1, TEXT_OUTLINE, 'center');
    }

    beginContact(other) {
        if (other?.type === 'value') {
            const isLeft = (other.pos?.x ?? 0) < (this.pos?.x ?? 0);
            this._highlightEnd = isLeft ? 'front' : 'back';
            this._highlightValue = other;
        }
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }

    endContact(other) {
        if (other === this._highlightValue) {
            this._highlightEnd = null;
            this._highlightValue = null;
        }
    }

    toString() {
        const preview = this.items.slice(0, 3).map(String).join(', ');
        return `list[${this.items.length}]${this.items.length ? ': [' + preview + (this.items.length > 3 ? ', …' : '') + ']' : ''}`;
    }
}

/**
 * User-created place — a LogicalPortedObject whose evaluation is a physics recording.
 * Appearance editing (port positions, local strokes) lives here as it is place-specific.
 */
export class LogicalModuleObject extends LogicalPortedObject {
    constructor(pos, size, moduleDef) {
        const def = {
            name: moduleDef?.name || '?',
            levelId: moduleDef?.levelId ?? null,
            inPorts:  Array.isArray(moduleDef?.inPorts)  ? moduleDef.inPorts.slice()  : ['in'],
            outPorts: Array.isArray(moduleDef?.outPorts) ? moduleDef.outPorts.slice() : ['out'],
            innerSnapshot: moduleDef?.innerSnapshot ?? null,
            demo:          moduleDef?.demo ? { ...moduleDef.demo } : {},
        };
        const nSlots = Math.max(def.inPorts.length, def.outPorts.length);
        if (!size) size = vec2(portedBodyWidth(3.5), Math.max(1.3, nSlots * 0.95 + 0.4));
        else size = typeof size === 'number' ? vec2(size) : size;
        super(pos, size, BODY_MODULE.copy(), 0);
        this.type = 'module';
        this.moduleDef = def;
        this.inQueues  = Object.fromEntries(def.inPorts.map(p  => [p, null]));
        this.outQueues = Object.fromEntries(def.outPorts.map(p => [p, []]));
        this.portPositions = {};
        this.localStrokes  = [];
        this._appearanceEditMode = null;
        // See LogicalFunctionObject's constructor: box fixture (not inscribed circle) so the
        // collision boundary matches _portLayout()'s box-half-width-based port placement.
        this.addBox(size, vec2(), 0, density, friction, restitution);
        this.setFixedRotation(true);
    }

    _portLayout() {
        const hw = this.size.x / 2;
        const slotR = PORT_SLOT_R;
        const inX = portInEdgeInset(slotR);
        const outX = portOutEdgeInset(slotR);
        const { inPorts, outPorts } = this.moduleDef;
        const spacing = Math.min(0.88, (this.size.y - 0.25) / Math.max(1, Math.max(inPorts.length, outPorts.length)));
        const layoutSide = (ports, xBase, side) => ports.map((name, i) => {
            const override = this.portPositions?.[`${side}:${name}`];
            if (override) return { name, pos: vec2(this.pos.x + override.lx, this.pos.y + override.ly) };
            return { name, pos: vec2(xBase, this.pos.y + ((ports.length - 1) / 2 - i) * spacing) };
        });
        return {
            inSlots:  layoutSide(inPorts,  this.pos.x - hw + inX, 'in'),
            outSlots: layoutSide(outPorts, this.pos.x + hw - outX, 'out'),
            slotR,
        };
    }

    getPortWorldPos(side, name) {
        const slots = side === 'in' ? this._portLayout().inSlots : this._portLayout().outSlots;
        return slots.find(s => s.name === name)?.pos ?? this.pos;
    }

    render() {
        super.render(); // body fill + cyan border

        // Corner accent marks distinguish user-created places from built-in operators
        const ctx = LJS.mainContext;
        if (ctx) {
            const sp = LJS.worldToScreen(this.pos);
            const sw = this.size.x * LJS.cameraScale;
            const sh = this.size.y * LJS.cameraScale;
            ctx.save();
            const cx = sp.x - sw / 2, cy = sp.y - sh / 2;
            const tick = Math.min(sw, sh) * 0.15;
            ctx.shadowBlur  = 6;
            ctx.shadowColor = 'rgba(0,200,255,0.7)';
            ctx.strokeStyle = 'rgba(0,255,220,0.9)';
            ctx.lineWidth   = 2;
            for (const [ox, oy, dx, dy] of [
                [0, 0, 1, 1], [sw, 0, -1, 1], [0, sh, 1, -1], [sw, sh, -1, -1]
            ]) {
                ctx.beginPath();
                ctx.moveTo(cx + ox + dx * tick, cy + oy);
                ctx.lineTo(cx + ox, cy + oy);
                ctx.lineTo(cx + ox, cy + oy + dy * tick);
                ctx.stroke();
            }
            ctx.restore();
        }

        if (this.localStrokes?.length) {
            for (const stroke of this.localStrokes) {
                if (!stroke.pts || stroke.pts.length < 2) continue;
                const lw = stroke.lineWidth || 0.1;
                const col = hsl(stroke.hue ?? 0, 0.9, 0.65, 1);
                for (let i = 0; i + 1 < stroke.pts.length; i++) {
                    const a = vec2(this.pos.x + stroke.pts[i].lx,   this.pos.y + stroke.pts[i].ly);
                    const b = vec2(this.pos.x + stroke.pts[i+1].lx, this.pos.y + stroke.pts[i+1].ly);
                    drawLine(a, b, lw, col);
                }
            }
        }

        const { inSlots, outSlots, slotR } = this._portLayout();
        const ts  = slotR * 0.82;
        const lbl = Math.min(this.size.x * 0.22, this.size.y * 0.28);
        const editingPorts = this._appearanceEditMode === 'ports';
        drawText(this.moduleDef.name, this.pos, lbl, NEON_CYAN, lbl * 0.1, TEXT_OUTLINE, 'center');
        _renderPortSlots(inSlots,  this.inQueues,  true,  true,  this._highlightPort?.name ?? null, editingPorts ? slotR * 2.8 : slotR * 1.7, ts, slotR, editingPorts);
        _renderPortSlots(outSlots, this.outQueues, false, false, null, editingPorts ? slotR * 2.8 : slotR * 1.7, ts, slotR, editingPorts);
    }

    toString() {
        const fmtIn  = (ports, slots)  => ports.map(p => `${p}:[${slots[p]  != null ? String(slots[p]) : ''}]`).join(' ');
        const fmtOut = (ports, queues) => ports.map(p => `${p}:[${(queues[p]||[]).map(String).join(',')}]`).join(' ');
        return `module "${this.moduleDef.name}" in:{${fmtIn(this.moduleDef.inPorts, this.inQueues)}} out:{${fmtOut(this.moduleDef.outPorts, this.outQueues)}}`;
    }
}

const BODY_CLIP = hsl(0.02, 0.55, 0.14);

/**
 * Looping in-world camera / clip: a sequence of tiny canvas frames (webp data URLs).
 * Much smaller than a video file; enough to drop into a slide or leave as a desk display.
 */
export class LogicalClipObject extends LJS.Box2dObject {
    constructor(pos, size, frames, fps = 8) {
        size = typeof size === 'number' ? vec2(size) : (size || vec2(3.2, 1.8));
        super(pos, size, 0, 0, BODY_CLIP.copy(), LJS.box2d.bodyTypeDynamic, 0);
        this.type = 'clip';
        this.ghost = false;
        this.pinned = true;
        this.frames = Array.isArray(frames) ? frames.slice() : [];
        this.fps = typeof fps === 'number' && fps > 0 ? fps : 8;
        this._images = this.frames.map((src) => {
            const img = new Image();
            img.src = src;
            return img;
        });
        this.addBox(size, vec2(), 0, density, friction, restitution);
        this.setFixedRotation(true);
        this.setBodyType(LJS.box2d.bodyTypeStatic);
    }

    setPinned(pinned) {
        this.pinned = !!pinned;
        this.setBodyType(this.pinned ? LJS.box2d.bodyTypeStatic : LJS.box2d.bodyTypeDynamic);
    }

    render() {
        const ctx = LJS.mainContext;
        if (!ctx || !this.frames.length) {
            super.render();
            return;
        }
        const n = this._images.length;
        const i = n ? Math.floor((LJS.time || 0) * this.fps) % n : 0;
        const img = this._images[i];
        const pos = LJS.worldToScreen(this.pos);
        const size = this.size.scale(LJS.cameraScale);
        ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.rotate(this.angle - LJS.cameraAngle);
        if (img && img.complete && img.naturalWidth) {
            ctx.drawImage(img, -size.x / 2, -size.y / 2, size.x, size.y);
        } else {
            ctx.fillStyle = 'rgba(20,8,8,0.9)';
            ctx.fillRect(-size.x / 2, -size.y / 2, size.x, size.y);
        }
        ctx.strokeStyle = 'rgba(255,80,80,0.85)';
        ctx.lineWidth = 2;
        ctx.strokeRect(-size.x / 2, -size.y / 2, size.x, size.y);
        ctx.restore();
        drawGlowRing(this.pos, Math.min(this.size.x, this.size.y) / 2, 'rgba(255,70,70,0.55)', 1.5, 10);
    }

    beginContact(other) {
        const w = collisionSystem.getGameContext();
        if (w) collisionSystem.handleContact(w, this, other);
    }
    endContact() {}
}
