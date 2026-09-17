/**
 * Collision System - port of collision.fnl
 * Dispatches contact by object type pairs: value/function/eval/stack/match/wall.
 * Supports optional JS eval (switch from Fennel).
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { objectRegistry } from './objectRegistry.js';
import { onMagnetContact } from './magnetism.js';
import { definePyretVariable, freshVarName } from './pyretEnv.js';

const { vec2 } = LJS;

let evalMode = 'js'; // 'js' | 'fennel'
let removeObjectFn = null; // (w, obj, remainingObj) => void
let barNumberFn = () => 0;
let gameContext = null; // w = { gameWorld, gameArea, ... } when Eval World scene is active

/** Set to true to log prism contact and handlePrismCollision flow (why deflection was or wasn't applied). */
let DEBUG_PRISM = false;

/** Cooldown (ms) per (value, prism) so we only apply deflection once per logical hit; avoids arrow spam from contact jitter. */
const PRISM_COOLDOWN_MS = 180;
/** Last time we applied prism deflection for a given value body id (or value ref) + prism body id. */
const prismLastHit = new Map();
/** Gate visits that already got their one impulse (cleared when the token leaves the body). */
const gateFired = new Map();
function pairKey(a, b) {
    const aid = a?.body?.id ?? a?.valueId ?? a;
    const bid = b?.body?.id ?? b;
    return `${aid}-${bid}`;
}
function prismCooldownKey(value, prism) {
    return pairKey(value, prism);
}
function prismCooldownOk(value, prism) {
    const key = prismCooldownKey(value, prism);
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const last = prismLastHit.get(key) ?? 0;
    if (now - last < PRISM_COOLDOWN_MS) return false;
    prismLastHit.set(key, now);
    // Prune entries older than 10× the cooldown so the map stays bounded.
    const cutoff = now - PRISM_COOLDOWN_MS * 10;
    for (const [k, t] of prismLastHit) {
        if (t < cutoff) prismLastHit.delete(k);
    }
    return true;
}

/**
 * Remove all Map entries associated with a destroyed object so the maps don't grow unbounded.
 * Call when any physics object is removed from the world.
 * @param {Object} obj
 */
function cleanupObject(obj) {
    const vid = obj?.valueId ?? obj?._id ?? obj?.body?.id;
    if (vid == null) return;
    copyTriggeredByValueId.delete(vid);
    const suffix = `-${vid}`;
    const prefix = `${vid}-`;
    for (const k of prismLastHit.keys()) {
        if (k.startsWith(prefix) || k.endsWith(suffix)) prismLastHit.delete(k);
    }
    for (const k of gateFired.keys()) {
        if (k.startsWith(prefix) || k.endsWith(suffix)) gateFired.delete(k);
    }
}

/** Clear all bookkeeping maps — call on full world reset or snapshot load. */
function cleanupAllMaps() {
    prismLastHit.clear();
    gateFired.clear();
    copyTriggeredByValueId.clear();
}

// Box2D locks the world during Step (including contact callbacks). DestroyBody and CreateBody must not be called while locked.
// Queue removals and copy spawns from contact handlers and flush after the physics step.
const pendingRemovals = [];
const pendingCopies = [];
const pendingEvalResultSpawns = [];
const pendingListAbsorbs = [];
const pendingModuleAbsorbs = [];
const pendingGateControlAbsorbs = [];
let evalResultSpawnFn = null; // (pos, result, gameWorld) => void

/**
 * Set game context for handleContact (so logical objects can call without passing w).
 * @param {Object|null} w
 */
function setGameContext(w) {
    gameContext = w;
}

function getGameContext() {
    return gameContext;
}

/**
 * Set how function+eval collision is evaluated.
 * @param {'js'|'fennel'} mode
 */
function setEvalMode(mode) {
    evalMode = mode;
}

/**
 * Register the function that removes an object (destroy body, remove from registry, transfer drag).
 * @param {Function} fn - (w, obj, remainingObj) => void
 */
function setRemoveObjectFn(fn) {
    removeObjectFn = fn;
}

/** Optional callback run before each removal (e.g. to release mouse joint if removed obj is dragged). */
let beforeRemoveFn = null;

/**
 * Register a callback invoked before each removal in flushPendingRemovals.
 * @param {Function} fn - (w, obj, remainingObj) => void
 */
function setBeforeRemoveFn(fn) {
    beforeRemoveFn = fn;
}

/**
 * Register function that returns current bar number (for lastTouchedBar).
 * @param {Function} fn - () => number
 */
function setBarNumberFn(fn) {
    barNumberFn = fn;
}

function removeObject(w, obj, remainingObj) {
    pendingRemovals.push({ w, obj, remainingObj });
}

/**
 * Register the function that spawns a value at a position when function+eval produces a result.
 * Called after removals so the eval is gone; the new value uses normal value-box size.
 * @param {Function} fn - (pos, result, gameWorld) => void
 */
function setEvalResultSpawnFn(fn) {
    evalResultSpawnFn = fn;
}

function queueEvalResultSpawn(pos, result, gameWorld, sourceModule) {
    pendingEvalResultSpawns.push({ pos, result, gameWorld, sourceModule });
}

// Go-home: when a value with a home is destroyed (e.g. by lava), respawn at home at start of next bar.
const pendingGoHome = [];
let goHomeRespawnFn = null; // (gameWorld, homePos, homeAngle, valueData, color) => void

/**
 * Register the function that spawns a value at its home position (used when flushing go-home queue at bar start).
 * @param {Function} fn - (gameWorld, homePos, homeAngle, valueData, color) => void
 */
function setGoHomeRespawnFn(fn) {
    goHomeRespawnFn = fn;
}

function queueGoHomeRespawn(entry) {
    pendingGoHome.push(entry);
}

function flushPendingGoHome() {
    const toProcess = pendingGoHome.splice(0, pendingGoHome.length);
    for (const e of toProcess) {
        if (goHomeRespawnFn && e.gameWorld && e.homePos) goHomeRespawnFn(e.gameWorld, e.homePos, e.homeAngle, e.valueData, e.color);
    }
}

function flushPendingEvalResultSpawns() {
    const toProcess = pendingEvalResultSpawns.splice(0, pendingEvalResultSpawns.length);
    for (const { pos, result, gameWorld, sourceModule } of toProcess) {
        if (evalResultSpawnFn && gameWorld) evalResultSpawnFn(pos, result, gameWorld, sourceModule);
    }
}

/**
 * Process all queued removals. Call this after the physics step (e.g. at start of game update).
 * Safe to call when Box2D world is not locked.
 */
function flushPendingRemovals() {
    const toProcess = pendingRemovals.splice(0, pendingRemovals.length);
    for (const { w, obj, remainingObj } of toProcess) {
        if (beforeRemoveFn) beforeRemoveFn(w, obj, remainingObj);
        if (removeObjectFn) removeObjectFn(w, obj, remainingObj);
    }
}

/** Set to true to log why each copy spawn is queued and why each spawn is performed or skipped. */
let DEBUG_COPY_SPAWN = true;

function queueCopySpawn(ctx, value, copyObj) {
    // Dedupe: avoid multiple spawns when contact jitters (EndContact then BeginContact again during one drop-through).
    for (let i = 0; i < pendingCopies.length; i++) {
        const e = pendingCopies[i];
        if (e.value === value && e.copyObj === copyObj) return;
    }
    // Capture velocity NOW (during/just-after beginContact, before the step resolves the contact).
    // After the step, resting contacts drive velocity toward zero, so low-speed drops would fail
    // a velocity check in flushPendingCopies. We snapshot it here while it still reflects impact speed.
    const velSnap = value.getLinearVelocity ? value.getLinearVelocity() : null;
    const snapVx = velSnap ? velSnap.x : 0;
    const snapVy = velSnap ? velSnap.y : 0;
    if (DEBUG_COPY_SPAWN) {
        const valStr = value.value !== undefined ? String(value.value) : '(no value)';
        const copyId = copyObj && (copyObj.id ?? copyObj.type);
        console.log('[copy spawn] QUEUE: value contacted copy operator', { valueSummary: valStr, copyId, snapSpeed: Math.sqrt(snapVx*snapVx + snapVy*snapVy).toFixed(3) });
    }
    pendingCopies.push({ ctx, value, copyObj, snapVx, snapVy });
}

function flushPendingCopies() {
    const toProcess = pendingCopies.splice(0, pendingCopies.length);
    if (DEBUG_COPY_SPAWN && toProcess.length > 0) {
        console.log('[copy spawn] FLUSH: processing', toProcess.length, 'pending copy spawn(s)');
    }
    for (const { ctx, value, copyObj, snapVx, snapVy } of toProcess) {
        const valStr = value && value.value !== undefined ? String(value.value) : '(no value)';
        if (!ctx?.gameWorld || !value || value.destroyed || !value.body) {
            if (DEBUG_COPY_SPAWN) console.log('[copy spawn] SKIP: no valid ctx/gameWorld/value/body', { valueSummary: valStr });
            continue;
        }

        // Use the velocity snapshot captured at queue time (before the physics step resolved the contact).
        // Fall back to the copy→value direction so close-drops (low speed) still work.
        let nx, ny;
        const snapSpeed = Math.sqrt((snapVx || 0) * (snapVx || 0) + (snapVy || 0) * (snapVy || 0));
        if (snapSpeed > 0.05) {
            // Perpendicular to impact velocity: clone spawns to the side as value passes through.
            nx = -(snapVy || 0) / snapSpeed;
            ny =  (snapVx || 0) / snapSpeed;
        } else {
            // Slow / resting drop: use copy-operator → value direction so the clone pops to the side.
            const dvx = objX(value) - objX(copyObj);
            const dvy = objY(value) - objY(copyObj);
            const dl = Math.sqrt(dvx * dvx + dvy * dvy);
            if (dl < 1e-6) { nx = 1; ny = 0; } else { nx = dvx / dl; ny = dvy / dl; }
        }

        const size = value.size ? vec2(value.size.x, value.size.y) : vec2(1, 1);
        const offset = Math.max(size.x, size.y) * 0.5 + 0.2;
        const spawnPos = vec2(
            objX(value) + nx * offset,
            objY(value) + ny * offset
        );
        const copiedValue = deepCopy(value.value);
        const Ctor = value.constructor || Object.getPrototypeOf(value).constructor;
        let clone;
        try {
            clone = new Ctor(spawnPos, size, copiedValue);
        } catch (e) {
            if (DEBUG_COPY_SPAWN) console.log('[copy spawn] SKIP: clone constructor threw', { valueSummary: valStr, error: String(e && e.message) });
            continue;
        }

        if (value.color && clone.color && typeof clone.color.set === 'function') {
            clone.color.set(value.color.r, value.color.g, value.color.b, value.color.a);
        }
        // Clone has no home; undeflected original retains its home
        clone.homePosition = undefined;
        clone.homeAngle = undefined;

        const copySpeed = Math.max(snapSpeed, 3);
        if (typeof clone.setLinearVelocity === 'function') {
            clone.setLinearVelocity(vec2(nx * copySpeed, ny * copySpeed));
        } else {
            clone.vx = nx * copySpeed;
            clone.vy = ny * copySpeed;
        }

        objectRegistry.addObjectToAppropriateCollection(clone, ctx.gameWorld);
        if (DEBUG_COPY_SPAWN) {
            console.log('[copy spawn] SPAWN: created clone from value (copy operator)', { valueSummary: valStr, spawnPos: { x: spawnPos.x, y: spawnPos.y }, snapSpeed });
        }
        const gameTime = typeof LJS.time === 'number' ? LJS.time : 0;
        copyTriggeredByValueId.set(ensureValueId(clone), gameTime);
    }
}

function queueListAbsorb(ctx, list, value) {
    // Pop-immunity: skip re-absorption until the value has moved far enough from where it spawned.
    const imm = value._listPopImmunity;
    if (imm && imm.list === list) {
        const dx = (objX(value) ?? 0) - imm.spawnPos.x;
        const dy = (objY(value) ?? 0) - imm.spawnPos.y;
        if (dx * dx + dy * dy < imm.minDist * imm.minDist) return;
        value._listPopImmunity = null;
        if (typeof value.setSensor === 'function') value.setSensor(false);
    }
    for (const e of pendingListAbsorbs) {
        if (e.list === list && e.value === value) return; // dedupe contact jitter
    }
    const isLeft = (objX(value) ?? 0) < (objX(list) ?? 0);
    pendingListAbsorbs.push({ ctx, list, value, pushFront: isLeft });
}

function flushPendingListAbsorbs() {
    const toProcess = pendingListAbsorbs.splice(0);
    for (const { ctx, list, value, pushFront } of toProcess) {
        if (!ctx?.gameWorld || !value || value.destroyed || !value.body) continue;
        if (!list || list.destroyed) continue;
        if (pushFront) list.pushFront(value.value);
        else           list.pushBack(value.value);
        removeObjectFn?.(ctx, value, null);
    }
}

function queueModuleAbsorb(ctx, module, value) {
    const imm = value._modulePopImmunity;
    if (imm && imm.module === module) {
        const dx = (objX(value) ?? 0) - imm.spawnPos.x;
        const dy = (objY(value) ?? 0) - imm.spawnPos.y;
        if (dx * dx + dy * dy < imm.minDist * imm.minDist) return;
        value._modulePopImmunity = null;
        if (typeof value.setSensor === 'function') value.setSensor(false);
    }
    for (const e of pendingModuleAbsorbs) {
        if (e.module === module && e.value === value) return;
    }
    const portName = module.nearestInPort(value.pos || module.pos);
    if (!portName) return;
    pendingModuleAbsorbs.push({ ctx, module, value, portName });
}

function _evalFunctionAndSpawnResult(ctx, funcObj) {
    const args = funcObj.params.map(p => funcObj.inQueues[p]);
    const appliedStrings = args.map(v => (v === undefined || v === null ? 'undefined' : JSON.stringify(v)));
    let result;
    try {
        if (evalMode === 'fennel' && typeof globalThis.fennel !== 'undefined') {
            const expr = `(${funcObj.fennelFuncName || funcObj.jsFuncName} ${appliedStrings.join(' ')})`;
            result = globalThis.fennel.eval(expr);
        } else {
            const expr = `${funcObj.jsFuncName || funcObj.fennelFuncName}(${appliedStrings.join(', ')})`;
            result = new Function('return (' + expr + ')')();
        }
    } catch (e) {
        result = undefined;
    }
    for (const p of funcObj.params) {
        if (typeof funcObj.clearIn === 'function') funcObj.clearIn(p);
        else funcObj.inQueues[p] = null;
    }
    funcObj.pushOut('out', result);
}

/**
 * Async sibling of _evalFunctionAndSpawnResult: appends a new definition to the shared Pyret
 * program (aliasing the code object's local param name to the absorbed value's variable name),
 * runs it, and queues the result — {ok:true, pyretVarName, displayText} or {ok:false, error} —
 * on the 'out' port. Fire-and-forget; the result becomes visible once popped, same as a
 * function's output already is (see evalWorld.js's pokeModuleOutAtPos).
 */
async function _evalPyretCodeAndSpawnResult(ctx, codeObj) {
    const inputVarName = codeObj.inQueues[codeObj.paramName];
    if (typeof codeObj.clearIn === 'function') codeObj.clearIn(codeObj.paramName);
    else codeObj.inQueues[codeObj.paramName] = null;
    const resultVar = freshVarName('r');
    const body = `block:\n  ${codeObj.paramName} = ${inputVarName}\n  ${codeObj.codeSource}\nend`;
    const result = await definePyretVariable(resultVar, body);
    if (codeObj.destroyed) return; // object removed from the world while Pyret was still running
    codeObj.pushOut('out', result.ok
        ? { ok: true, pyretVarName: resultVar, displayText: result.display }
        : { ok: false, error: result.error });
}

function flushPendingModuleAbsorbs() {
    const toProcess = pendingModuleAbsorbs.splice(0);
    for (const { ctx, module, value, portName } of toProcess) {
        if (!ctx?.gameWorld || !value || value.destroyed || !value.body) continue;
        if (!module || module.destroyed) continue;
        // pushIn returns false when the 1-deep slot is already occupied; leave the value in the
        // world so it bounces off the module body — no absorption.
        const accepted = module.pushIn(portName, value.value);
        if (accepted) {
            removeObjectFn?.(ctx, value, null);
            if (module.type === 'function') {
                const allFilled = module.params.every(p => module.inQueues[p] !== null);
                if (allFilled) _evalFunctionAndSpawnResult(ctx, module);
            } else if (module.type === 'pyret-code') {
                if (module.inQueues[module.paramName] !== null) _evalPyretCodeAndSpawnResult(ctx, module);
            }
        }
    }
}


function handleStackCollision(w, stack, obj) {
    if (obj.sourceStack === stack) return;
    const valueToStore = obj.type === 'value' ? obj.value : obj.type === 'function' ? (obj.fennelFuncName || obj.jsFuncName) : null;
    if (valueToStore === undefined && valueToStore !== null) return;
    if (!stack.storedValues) stack.storedValues = [];
    stack.storedValues.push(deepCopy(valueToStore));
    stack.toStringCached = String(stack.storedValues[stack.storedValues.length - 1]);
    removeObject(w, obj, stack);
}

function handleOutCollision(ctx, outObj, value) {
    if (!ctx || !outObj || !value || value.type !== 'value') return;
    const out = deepCopy(value.value);
    outObj.lastOutValue = out;
    const bar = barNumberFn ? barNumberFn() : 0;
    outObj.lastTouchedBar = bar;
    console.log('[out] value received', { value: out, bar });
    if (typeof ctx.onOutput === 'function') {
        try {
            ctx.onOutput(outObj, out);
        } catch (e) {
            console.warn('[out] onOutput callback failed', e);
        }
    }
    removeObject(ctx, value, outObj);
}

function deepCopy(x) {
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(deepCopy);
    const out = {};
    for (const k of Object.keys(x)) out[k] = deepCopy(x[k]);
    return out;
}

/** Copy immunity duration in game seconds to prevent multiple copies from contact chatter or clone re-entry. */
const COPY_IMMUNITY_SECONDS = 0.4;

/** valueId -> gameTime when copy was first triggered; entries removed after COPY_IMMUNITY_SECONDS so we don't trigger again until then. */
const copyTriggeredByValueId = new Map();
let copyNextValueId = 1;
function ensureValueId(value) {
    if (value.valueId == null) value.valueId = copyNextValueId++;
    return value.valueId;
}
function pruneExpiredCopyTriggered(gameTime) {
    const toDelete = [];
    for (const [id, t] of copyTriggeredByValueId) {
        if (gameTime - t >= COPY_IMMUNITY_SECONDS) toDelete.push(id);
    }
    for (const id of toDelete) copyTriggeredByValueId.delete(id);
}

function handleLavaCollision(ctx, value, lava) {
    if (!ctx?.gameWorld || value.destroyed || !value.body) return;
    const gameWorld = ctx.gameWorld;
    const valueData = deepCopy(value.value);
    const homePos = value.homePosition ? vec2(value.homePosition.x, value.homePosition.y) : null;
    const homeAngle = value.homeAngle != null ? value.homeAngle : 0;
    const color = value.color ? { r: value.color.r, g: value.color.g, b: value.color.b, a: value.color.a } : null;
    if (homePos) {
        queueGoHomeRespawn({ gameWorld, valueData, homePos, homeAngle, color });
    }
    removeObject(ctx, value, null);
}

function handleCopyCollision(ctx, copyObj, value) {
    if (!ctx?.gameWorld) return;
    if (value.type !== 'value' || !value.body) {
        if (DEBUG_COPY_SPAWN) console.log('[copy] IGNORE beginContact: not a value or no body', { type: value?.type });
        return;
    }
    if (value.isDragged) {
        if (DEBUG_COPY_SPAWN) console.log('[copy] IGNORE beginContact: value is dragged (release handler will pick it up)', { val: String(value.value) });
        return;
    }
    const gameTime = typeof LJS.time === 'number' ? LJS.time : 0;
    const valueId = ensureValueId(value);
    pruneExpiredCopyTriggered(gameTime);
    const triggeredAt = copyTriggeredByValueId.get(valueId);
    if (triggeredAt != null && gameTime - triggeredAt < COPY_IMMUNITY_SECONDS) {
        if (DEBUG_COPY_SPAWN) console.log('[copy] IGNORE beginContact: immunity active', { val: String(value.value), remainingSec: (COPY_IMMUNITY_SECONDS - (gameTime - triggeredAt)).toFixed(3) });
        return;
    }
    if (triggeredAt != null) copyTriggeredByValueId.delete(valueId);
    copyTriggeredByValueId.set(valueId, gameTime);
    queueCopySpawn(ctx, value, copyObj);
}

/**
 * If value is overlapping a copy block, queue one spawn and set bookkeeping (so drop-over-copy gives exactly one clone).
 * Call when user releases a value (e.g. from mouse joint) so we trigger copy once even though BeginContact may have fired while dragged.
 * @param {Object} ctx - { gameWorld }
 * @param {Object} value - LogicalValueObject
 */
function queueCopySpawnIfValueOverCopy(ctx, value) {
    if (!ctx?.gameWorld || !value || value.type !== 'value' || value.destroyed || !value.body) return;
    if (value._copyToolDeferSolidPhysics) return;
    const gameTime = typeof LJS.time === 'number' ? LJS.time : 0;
    const valueId = ensureValueId(value);
    pruneExpiredCopyTriggered(gameTime);
    const triggeredAt = copyTriggeredByValueId.get(valueId);
    if (triggeredAt != null && gameTime - triggeredAt < COPY_IMMUNITY_SECONDS) {
        if (DEBUG_COPY_SPAWN) console.log('[copy] IGNORE release-over-copy: immunity active', { val: String(value.value), remainingSec: (COPY_IMMUNITY_SECONDS - (gameTime - triggeredAt)).toFixed(3) });
        return;
    }
    const list = ctx.gameWorld.physicsObjects;
    if (!list || !list.length) return;
    const vx = objX(value);
    const vy = objY(value);
    const vSize = value.size ? Math.max(value.size.x, value.size.y) : 1;
    for (let i = 0; i < list.length; i++) {
        const copyObj = list[i];
        if (!copyObj || copyObj.type !== 'copy') continue;
        const cx = objX(copyObj);
        const cy = objY(copyObj);
        const cSize = copyObj.size ? Math.max(copyObj.size.x, copyObj.size.y) : 1;
        const dx = (cx != null ? cx : 0) - (vx != null ? vx : 0);
        const dy = (cy != null ? cy : 0) - (vy != null ? vy : 0);
        const distSq = dx * dx + dy * dy;
        const threshold = (vSize + cSize) * 0.6; // overlap if centers within ~60% of combined size
        if (distSq >= threshold * threshold) continue;
        // Only set immunity now that we know there's actually a copy block nearby.
        if (triggeredAt != null) copyTriggeredByValueId.delete(valueId);
        copyTriggeredByValueId.set(valueId, gameTime);
        queueCopySpawn(ctx, value, copyObj);
        return; // at most one copy per release
    }
    if (DEBUG_COPY_SPAWN) console.log('[copy] release-over-copy: no copy block within threshold, immunity NOT consumed', { val: String(value.value) });
}

function bounceObjects(obj1, obj2) {
    const bar = barNumberFn();
    const dx = objX(obj2) - objX(obj1);
    const dy = objY(obj2) - objY(obj1);
    const angle = Math.atan2(dy, dx);
    const vel1 = obj1.getLinearVelocity ? obj1.getLinearVelocity() : null;
    const vel2 = obj2.getLinearVelocity ? obj2.getLinearVelocity() : null;
    const v1x = vel1 ? vel1.x : (obj1.vx ?? 0);
    const v1y = vel1 ? vel1.y : (obj1.vy ?? 0);
    const v2x = vel2 ? vel2.x : (obj2.vx ?? 0);
    const v2y = vel2 ? vel2.y : (obj2.vy ?? 0);
    // Box2D handles bounce via physics; we only update lastTouchedBar and optional .vx/.vy for mocks
    const v1n = -(v1x * Math.cos(angle) + v1y * Math.sin(angle));
    const v2n = -(v2x * Math.cos(angle) + v2y * Math.sin(angle));
    const swap1 = v2n;
    const swap2 = v1n;
    obj1.lastTouchedBar = bar;
    obj2.lastTouchedBar = bar;
    const newV1x = swap1 * (-Math.cos(angle)) + (v1x * Math.sin(angle) - v1y * Math.cos(angle)) * Math.sin(angle);
    const newV1y = swap1 * (-Math.sin(angle)) + (v1x * Math.sin(angle) - v1y * Math.cos(angle)) * (-Math.cos(angle));
    const newV2x = swap2 * (-Math.cos(angle)) + (v2x * Math.sin(angle) - v2y * Math.cos(angle)) * Math.sin(angle);
    const newV2y = swap2 * (-Math.sin(angle)) + (v2x * Math.sin(angle) - v2y * Math.cos(angle)) * (-Math.cos(angle));
    if (obj1.setLinearVelocity == null) { obj1.vx = newV1x; obj1.vy = newV1y; }
    if (obj2.setLinearVelocity == null) { obj2.vx = newV2x; obj2.vy = newV2y; }
}

/**
 * Prism deflects a value by adding a boost perpendicular to its velocity:
 * truthy value → boost along one normal (90° counterclockwise from velocity),
 * falsy value → boost along the opposite normal.
 * Uses truthiness so boolean, number (0/1), and string ("0"/"1") all work.
 */
function handlePrismCollision(w, prism, value) {
    applyLateralDeflection(w, prism, value, value.value ? 1 : -1);
}

/** Gate uses the same boost as a prism, but the sign is the latched control mode. */
function handleGateCollision(w, gate, value) {
    applyGateThrust(w, gate, value);
}

function gateAlreadyFired(value, gate) {
    return gateFired.has(pairKey(value, gate));
}

function markGateFired(value, gate) {
    gateFired.set(pairKey(value, gate), true);
    if (value) value._passedGate = gate;
}

function clearGateVisit(value, gate) {
    gateFired.delete(pairKey(value, gate));
    if (value && value._passedGate === gate) value._passedGate = null;
}

/** Kick is a same-Y cannon (Fibonacci catcher). Chute is a soft shove into wall pockets. */
function applyGateThrust(w, gate, value) {
    if (value.type !== 'value' || !value.body) return;
    if (gateAlreadyFired(value, gate)) return;
    const vel = value.getLinearVelocity ? value.getLinearVelocity() : null;
    if (!vel) return;
    const chute = !!gate.chute;
    const mag = ((w?.prismParams?.prismBoostStrength != null) ? w.prismParams.prismBoostStrength : 1) * (chute ? 3.4 : 10);
    const s = gate.modeSign < 0 ? -1 : 1;
    const newVx = s * mag;
    const newVy = chute ? -2.6 : 0;
    markGateFired(value, gate);
    if (typeof value.setAwake === 'function') value.setAwake();
    value.setLinearVelocity(vec2(newVx, newVy));
    const velAfter = value.getLinearVelocity ? value.getLinearVelocity() : null;
    if (w && w.prismImpulseArrows && typeof w.prismImpulseArrows.push === 'function') {
        const pos = vec2(objX(value), objY(value));
        const dir = vec2(newVx, newVy);
        w.prismImpulseArrows.push({
            pos, dir, src: 'gate', modeSign: gate.modeSign, s,
            vxSet: velAfter ? +velAfter.x : null,
            spawnTime: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
        });
    }
}

function overlapsGateBody(gate, value) {
    const dx = Math.abs((objX(value) ?? 0) - (objX(gate) ?? 0));
    const dy = Math.abs((objY(value) ?? 0) - (objY(gate) ?? 0));
    const hx = ((gate.size?.x ?? 2.4) + (value.size?.x ?? 0.7)) * 0.5;
    const hy = ((gate.size?.y ?? 1.8) + (value.size?.y ?? 0.5)) * 0.5;
    return dx < hx && dy < hy;
}

function tickGates(w) {
    const gameWorld = w?.gameWorld;
    const objs = gameWorld?.physicsObjects;
    if (!objs || !objs.length) return;
    const ctx = w || { gameWorld };
    for (let i = 0; i < objs.length; i++) {
        const gate = objs[i];
        if (!gate || gate.type !== 'gate' || gate.destroyed) continue;
        for (let j = 0; j < objs.length; j++) {
            const value = objs[j];
            if (!value || value.type !== 'value' || value.destroyed || !value.body) continue;
            if (value._copyToolDeferSolidPhysics) continue;
            if (typeof gate.isControlHit === 'function' && gate.isControlHit(value.pos)) {
                queueGateControlAbsorb(ctx, gate, value);
                continue;
            }
            if (overlapsGateBody(gate, value)) {
                applyGateThrust(w, gate, value);
                continue;
            }
            clearGateVisit(value, gate);
        }
    }
}

function applyLateralDeflection(w, deflector, value, sign) {
    if (value.type !== 'value' || !value.body) return;
    if (!prismCooldownOk(value, deflector)) return;
    const vel = value.getLinearVelocity ? value.getLinearVelocity() : null;
    if (!vel) return;
    const vx = vel.x;
    const vy = vel.y;
    const speed = Math.sqrt(vx * vx + vy * vy);
    if (speed < 1e-6) return;
    const nx = -vy / speed;
    const ny = vx / speed;
    const strength = (w?.prismParams?.prismBoostStrength != null) ? w.prismParams.prismBoostStrength : 1;
    const boost = strength * Math.max(speed * 0.6, 3);
    const s = sign < 0 ? -1 : 1;
    const newVx = vx + s * boost * nx;
    const newVy = vy + s * boost * ny;
    value.setLinearVelocity(vec2(newVx, newVy));
    if (w && w.prismImpulseArrows && typeof w.prismImpulseArrows.push === 'function') {
        const pos = vec2(objX(value), objY(value));
        const dir = vec2(newVx, newVy);
        w.prismImpulseArrows.push({
            pos, dir, src: 'prism',
            spawnTime: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
        });
    }
}

function queueGateControlAbsorb(ctx, gate, value) {
    for (const e of pendingGateControlAbsorbs) {
        if (e.gate === gate && e.value === value) return;
    }
    pendingGateControlAbsorbs.push({ ctx, gate, value });
}

function flushPendingGateControlAbsorbs() {
    const toProcess = pendingGateControlAbsorbs.splice(0);
    for (const { ctx, gate, value } of toProcess) {
        if (!ctx?.gameWorld || !value || value.destroyed || !value.body) continue;
        if (!gate || gate.destroyed) continue;
        if (typeof gate.latchDir === 'function') gate.latchDir(value.value);
        removeObjectFn?.(ctx, value, null);
    }
}

// LittleJS Box2dObject uses .pos.x / .pos.y; support both .pos and .x/.y
function objX(o) { return o.pos ? o.pos.x : o.x; }
function objY(o) { return o.pos ? o.pos.y : o.y; }
function hasPos(o) { return objX(o) != null && objY(o) != null; }

function handleContact(w, obj1, obj2) {
    const ctx = w || gameContext;
    if (!ctx || !obj1 || !obj2 || obj1.ghost || obj2.ghost) return;

    if (!hasPos(obj1) || !hasPos(obj2)) return;

    const t1 = obj1.type;
    const t2 = obj2.type;

    // Copy-grab (〃): clone is a sensor until it has been overlap-free long enough; ignore all logical/gameplay contacts meanwhile.
    if ((t1 === 'value' && obj1._copyToolDeferSolidPhysics) || (t2 === 'value' && obj2._copyToolDeferSolidPhysics)) {
        return;
    }

    // Function + value: route through module-absorb (function objects have nearestInPort).
    if (t1 === 'function' && t2 === 'value') return;
    if (t1 === 'value' && t2 === 'function') {
        queueModuleAbsorb(ctx, obj2, obj1);
        return;
    }
    if ((t1 === 'stack' && (t2 === 'value' || t2 === 'function')) || (t2 === 'stack' && (t1 === 'value' || t1 === 'function'))) {
        const stack = t1 === 'stack' ? obj1 : obj2;
        const other = t1 === 'stack' ? obj2 : obj1;
        handleStackCollision(ctx, stack, other);
        return;
    }
    if ((t1 === 'match' && t2 === 'value') || (t1 === 'value' && t2 === 'match')) {
        return;
    }
    // List absorbs incoming value balls; which end depends on which side the value is on.
    if ((t1 === 'list' && t2 === 'value') || (t1 === 'value' && t2 === 'list')) {
        if (t1 === 'list') return; // handle once when value is obj1
        queueListAbsorb(ctx, obj2, obj1);
        return;
    }
    // Module absorbs values into the nearest in-port.
    if ((t1 === 'module' && t2 === 'value') || (t1 === 'value' && t2 === 'module')) {
        if (t1 === 'module') return;
        queueModuleAbsorb(ctx, obj2, obj1);
        return;
    }
    // Pyret-code object absorbs a PyretValueObject the same way a module absorbs a plain value
    // (queueModuleAbsorb is generic — it only needs .nearestInPort()/.pushIn(), which
    // PyretCodeObject inherits from LogicalPortedObject same as module/function do).
    if ((t1 === 'pyret-code' && t2 === 'pyret-value') || (t1 === 'pyret-value' && t2 === 'pyret-code')) {
        if (t1 === 'pyret-code') return;
        queueModuleAbsorb(ctx, obj2, obj1);
        return;
    }
    // Copy + value: only process when value is obj1 so we handle the pair once.
    if ((t1 === 'copy' && t2 === 'value') || (t1 === 'value' && t2 === 'copy')) {
        if (t1 === 'copy') return;
        const copyObj = obj2;
        const value = obj1;
        handleCopyCollision(ctx, copyObj, value);
        return;
    }
    if ((t1 === 'out' && t2 === 'value') || (t1 === 'value' && t2 === 'out')) {
        if (t1 === 'out') return;
        const outObj = obj2;
        const value = obj1;
        handleOutCollision(ctx, outObj, value);
        return;
    }
    // Prism + value: only process when value is obj1 so we handle the pair once (truthiness-based deflection applied once).
    if ((t1 === 'prism' && t2 === 'value') || (t1 === 'value' && t2 === 'prism')) {
        if (DEBUG_PRISM) console.log('[prism] contact', { obj1Type: t1, obj2Type: t2, valueIsObj1: t1 === 'value' });
        if (t1 === 'prism') return; // skip when prism reported contact; value's beginContact will run too
        const prism = obj2;
        const value = obj1;
        handlePrismCollision(ctx, prism, value);
        return; // don't bounce; impulse was applied
    }
    if ((t1 === 'gate' && t2 === 'value') || (t1 === 'value' && t2 === 'gate')) {
        if (t1 === 'gate') return;
        const gate = obj2;
        const value = obj1;
        if (value._passedGate === gate || gateAlreadyFired(value, gate)) return;
        const hitPos = value.pos || gate.pos;
        if (typeof gate.isControlHit === 'function' && gate.isControlHit(hitPos)) {
            queueGateControlAbsorb(ctx, gate, value);
            return;
        }
        if (overlapsGateBody(gate, value)) return;
        return;
    }

    // Value + lava: destroy value; if it had a home, respawn at home at start of next bar.
    if ((t1 === 'value' && t2 === 'drawn-lava') || (t1 === 'drawn-lava' && t2 === 'value')) {
        if (t1 === 'drawn-lava') return;
        const value = obj1;
        const lava = obj2;
        handleLavaCollision(ctx, value, lava);
        return;
    }

    // Magnet + charged object: queue stiff distance joint (avoids numeric instability when pulled together)
    if (t1 === 'magnet' || t2 === 'magnet') {
        const magnet = t1 === 'magnet' ? obj1 : obj2;
        const other = t1 === 'magnet' ? obj2 : obj1;
        if (ctx.gameWorld) {
            onMagnetContact(ctx.gameWorld, magnet, other);
        }
        return; // bond handles constraint; skip bounce
    }

    bounceObjects(obj1, obj2);
}

export const collisionSystem = {
    setGameContext,
    getGameContext: getGameContext,
    setEvalMode,
    setRemoveObjectFn,
    setBeforeRemoveFn,
    setBarNumberFn,
    setEvalResultSpawnFn,
    setGoHomeRespawnFn,
    removeObject,
    flushPendingRemovals,
    flushPendingCopies,
    flushPendingListAbsorbs,
    flushPendingModuleAbsorbs,
    flushPendingGateControlAbsorbs,
    tickGates,
    queueOverlappingGateControls: tickGates,
    flushPendingGoHome,
    flushPendingEvalResultSpawns,
    setCopySpawnDebug(enabled) { DEBUG_COPY_SPAWN = !!enabled; },
    setPrismDebug(enabled) { DEBUG_PRISM = !!enabled; },
    handleContact,
    handleStackCollision,
    handleLavaCollision,
    handlePrismCollision,
    handleGateCollision,
    handleCopyCollision,
    handleOutCollision,
    queueCopySpawnIfValueOverCopy,
    bounceObjects,
    /** Deep-clone plain JSON-like payloads (used for value boxes, copy spawn, copy-grab tool). */
    deepCopy,
    cleanupObject,
    cleanupAllMaps,
};
