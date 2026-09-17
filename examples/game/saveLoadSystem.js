/**
 * Save/Load system for Eval World snapshots: recordings, game objects, springs, and time.
 * Serializes to a JSON-friendly structure; load restores state and recreates objects.
 *
 * Persistence rule: a live `.type` is the world unless it is listed as ephemeral.
 * A new constructor type without serialize/deserialize branches is a bug — save
 * records a persist omission instead of dropping the body. The types test greps
 * constructors and fails if a type is unclassified.
 *
 * Angle convention (LittleJS Box2d): object.angle = -body.GetAngle(). Constructor and
 * setTransform() take the object angle; the body stores -angle. When serializing from
 * the body or recomputing from world geometry (e.g. drawn-wall worldP1/worldP2), convert
 * body angle to object angle by negating before passing to constructor/setTransform.
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { objectRegistry } from './objectRegistry.js';
import { LogicalValueObject, LogicalFunctionObject, LogicalEvalObject, LogicalMagnetObject, LogicalPrismObject, LogicalGateObject, LogicalCopyObject, LogicalListObject, LogicalInObject, LogicalOutObject, LogicalModuleObject, LogicalClipObject, LogicalImageObject, PyretValueObject, PyretCodeObject, TableFactoryObject } from './logicalObjects.js';
import { buildWaterWheelBody } from './waterWheel.js';
import { EPHEMERAL_OBJECT_TYPES, PERSISTED_OBJECT_TYPES, classifyWorldObjectType, isPersistedEvalWorldType } from './persistPolicy.js';

const { vec2, rgb } = LJS;

/** Geometry kept from the live world when restoring a bar-loop checkpoint (not reset each bar). */
const CHECKPOINT_LEVEL_STATIC_TYPES = ['drawn-wall', 'drawn-lava', 'water-wheel'];

function isPersistedType(type) {
    return isPersistedEvalWorldType(type);
}

export { isPersistedEvalWorldType };

export function isCheckpointLevelStaticType(type) {
    return type && CHECKPOINT_LEVEL_STATIC_TYPES.includes(type);
}

/**
 * Remove persisted objects that should reset each bar (values, logicals, etc.); keep walls, lava, water wheels.
 * @param {Object} gameWorld
 * @param {function(Object): void} [beforeRemove] - called before each destroy
 */
export function removePersistedDynamicObjectsForBarCheckpoint(gameWorld, beforeRemove) {
    if (!gameWorld) return;
    // Copy: getAllRenderableObjects returns a reused buffer, and beforeRemove
    // often calls it again (remaining-objects callback), which would skip bodies.
    const objects = objectRegistry.getAllRenderableObjects(gameWorld).slice();
    for (const obj of objects) {
        if (obj.destroyed) continue;
        const t = obj.type;
        if (!isPersistedType(t)) continue;
        if (isCheckpointLevelStaticType(t)) continue;
        if (beforeRemove) beforeRemove(obj);
        if (obj.destroy && !obj.destroyed) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, gameWorld);
    }
}

function colorToPlain(obj) {
    if (obj == null || typeof obj !== 'object') return { r: 1, g: 1, b: 1, a: 1 };
    const c = obj.color != null ? obj.color : obj;
    return {
        r: typeof c.r === 'number' ? c.r : 1,
        g: typeof c.g === 'number' ? c.g : 1,
        b: typeof c.b === 'number' ? c.b : 1,
        a: typeof c.a === 'number' ? c.a : 1
    };
}

function vec2ToPlain(v) {
    if (v == null || typeof v !== 'object') return { x: 0, y: 0 };
    return { x: typeof v.x === 'number' ? v.x : 0, y: typeof v.y === 'number' ? v.y : 0 };
}

/**
 * Serialize a single game object to a plain object (no class refs, no body).
 * @param {Object} obj - Box2dObject with .type, .pos, .size, .angle, .color, optional body
 * @returns {Object} plain snapshot entry
 */
function serializeObject(obj) {
    const pos = obj.body && typeof obj.body.GetPosition === 'function'
        ? LJS.box2d.vec2From(obj.body.GetPosition())
        : obj.pos;
    const angle = obj.body && typeof obj.body.GetAngle === 'function'
        ? -obj.body.GetAngle()
        : (typeof obj.angle === 'number' ? obj.angle : 0);
    const vel = obj.getLinearVelocity && typeof obj.getLinearVelocity === 'function' ? obj.getLinearVelocity() : null;
    const angularVel = obj.getAngularVelocity && typeof obj.getAngularVelocity === 'function' ? obj.getAngularVelocity() : 0;

    const entry = {
        type: obj.type || 'value',
        pos: vec2ToPlain(pos),
        size: vec2ToPlain(obj.size),
        angle,
        color: colorToPlain(obj),
        velocity: vel ? vec2ToPlain(vel) : { x: 0, y: 0 },
        angularVelocity: typeof angularVel === 'number' ? angularVel : 0,
        ghost: !!obj.ghost,
        anchored: !!obj.anchored,
        cantBePoked: !!obj.cantBePoked
    };

    if (obj.type === 'value') {
        entry.value = obj.value;
        if (obj.homePosition != null) entry.homePosition = vec2ToPlain(obj.homePosition);
        if (obj.homeAngle != null) entry.homeAngle = obj.homeAngle;
    } else if (obj.type === 'function') {
        entry.params = Array.isArray(obj.params) ? obj.params : [];
        entry.inQueues = obj.inQueues ? { ...obj.inQueues } : {};
        entry.jsFuncName = obj.jsFuncName || '';
        entry.label = obj.label != null ? String(obj.label) : '?';
        entry.pinned = obj.pinned === true;
    } else if (obj.type === 'eval') {
        entry.value = obj.value;
    } else if (obj.type === 'magnet') {
        entry.magneticStrength = typeof obj.magneticStrength === 'number' ? obj.magneticStrength : 0;
        entry.magneticRadius = typeof obj.magneticRadius === 'number' ? obj.magneticRadius : 12;
    } else if (obj.type === 'prism') {
        entry.pinned = obj.pinned !== false;
    } else if (obj.type === 'gate') {
        entry.pinned = obj.pinned !== false;
        entry.invert = !!obj.invert;
        entry.chute = !!obj.chute;
        entry.modeSign = obj.modeSign < 0 ? -1 : 1;
        if (obj.modeValue !== undefined) entry.modeValue = obj.modeValue;
        entry.inQueues = { dir: obj.inQueues?.dir ?? null };
    } else if (obj.type === 'copy') {
        entry.pinned = obj.pinned !== false;
    } else if (obj.type === 'list') {
        entry.items = Array.isArray(obj.items) ? obj.items.slice() : [];
        entry.pinned = obj.pinned === true;
    } else if (obj.type === 'module') {
        const def = obj.moduleDef;
        entry.moduleDef = {
            name: def.name,
            levelId: def.levelId || null,
            inPorts: def.inPorts.slice(),
            outPorts: def.outPorts.slice(),
        };
        // inQueues: 1-deep single slot per port (null = empty)
        entry.inQueues  = Object.fromEntries(Object.entries(obj.inQueues).map(([k, v]) => [k, v ?? null]));
        entry.outQueues = Object.fromEntries(Object.entries(obj.outQueues).map(([k, v]) => [k, v.slice()]));
        if (obj.portPositions && Object.keys(obj.portPositions).length)
            entry.portPositions = { ...obj.portPositions };
        if (obj.localStrokes?.length)
            entry.localStrokes = obj.localStrokes.map(s => ({ pts: s.pts.slice(), hue: s.hue, lineWidth: s.lineWidth }));
        entry.pinned = obj.pinned === true;
    } else if (obj.type === 'in') {
        entry.paramName = obj.paramName != null ? String(obj.paramName) : '';
        if (obj.inValue !== undefined) entry.inValue = obj.inValue;
    } else if (obj.type === 'out') {
        entry.paramName = obj.paramName != null ? String(obj.paramName) : '';
        entry.lastOutValue = obj.lastOutValue;
    } else if (obj.type === 'drawn-wall') {
        entry.isDragThroughWall = obj.isDragThroughWall !== false;
        // Save world endpoints using body angle (segment direction), not object angle (object.angle = -body.GetAngle())
        const len = (obj.size && typeof obj.size.x === 'number') ? obj.size.x : 0.1;
        const half = len / 2;
        const bodyAngle = obj.body && typeof obj.body.GetAngle === 'function' ? obj.body.GetAngle() : -angle;
        const c = Math.cos(bodyAngle);
        const s = Math.sin(bodyAngle);
        entry.worldP1 = { x: pos.x - half * c, y: pos.y - half * s };
        entry.worldP2 = { x: pos.x + half * c, y: pos.y + half * s };
    } else if (obj.type === 'drawn-lava') {
        const len = (obj.size && typeof obj.size.x === 'number') ? obj.size.x : 0.1;
        const half = len / 2;
        const bodyAngle = obj.body && typeof obj.body.GetAngle === 'function' ? obj.body.GetAngle() : -angle;
        const c = Math.cos(bodyAngle);
        const s = Math.sin(bodyAngle);
        entry.worldP1 = { x: pos.x - half * c, y: pos.y - half * s };
        entry.worldP2 = { x: pos.x + half * c, y: pos.y + half * s };
    } else if (obj.type === 'clip') {
        entry.frames = Array.isArray(obj.frames) ? obj.frames.slice() : [];
        entry.fps = typeof obj.fps === 'number' ? obj.fps : 8;
        entry.pinned = obj.pinned !== false;
    } else if (obj.type === 'water-wheel') {
        const wc = obj.wheelCenter && typeof obj.wheelCenter.x === 'number' ? obj.wheelCenter : pos;
        entry.wheelCenter = vec2ToPlain(wc);
        entry.wheelRadius = typeof obj.wheelRadius === 'number' ? obj.wheelRadius : Math.max(0.35, (obj.size?.x || 2) * 0.5);
        if (typeof obj.waterWheelNumPaddles === 'number') entry.numPaddles = obj.waterWheelNumPaddles;
        if (obj.waterWheelPaddleStyle === 'L') entry.paddleStyle = 'L';
        else if (obj.waterWheelPaddleStyle === 'T') entry.paddleStyle = 'T';
        if (Array.isArray(obj.waterWheelPaddlePhaseOffsets) && obj.waterWheelPaddlePhaseOffsets.some(x => Math.abs(x) > 1e-6)) {
            entry.paddlePhaseOffsets = obj.waterWheelPaddlePhaseOffsets.map(x => (typeof x === 'number' ? x : 0));
        }
    } else if (obj.type === 'image') {
        const url = imageElementToDataUrl(obj.image);
        if (url) entry.imageDataUrl = url;
    } else if (obj.type === 'pyret-value') {
        entry.pyretVarName = obj.pyretVarName != null ? String(obj.pyretVarName) : '';
        entry.displayText = obj.displayText != null ? String(obj.displayText) : '';
    } else if (obj.type === 'pyret-code') {
        entry.paramName = obj.paramName != null ? String(obj.paramName) : 'my-table';
        entry.codeSource = obj.codeSource != null ? String(obj.codeSource) : '';
    } else if (obj.type === 'table-factory') {
        entry.sheetId = obj.sheetId != null ? String(obj.sheetId) : '';
        entry.sheetName = obj.sheetName != null ? String(obj.sheetName) : '';
        entry.hasHeaderRow = obj.hasHeaderRow !== false;
    }
    return entry;
}

function imageElementToDataUrl(img) {
    if (!img) return null;
    if (typeof img.src === 'string' && img.src.startsWith('data:')) return img.src;
    if (typeof document === 'undefined' || typeof img.naturalWidth !== 'number') {
        return typeof img.src === 'string' && img.src ? img.src : null;
    }
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return typeof img.src === 'string' && img.src ? img.src : null;
    try {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return img.src || null;
        ctx.drawImage(img, 0, 0);
        return c.toDataURL('image/png');
    } catch (_) {
        return typeof img.src === 'string' && img.src ? img.src : null;
    }
}

/**
 * Deserialize one snapshot entry into a logical object and return it (not yet added to world).
 * @param {Object} entry - from serializeObject
 * @param {Object} LJSRef - LittleJS module (for vec2, rgb)
 * @returns {Object|null} new Box2dObject or null
 */
function deserializeObject(entry, LJSRef = LJS) {
    const v = (x, y) => LJSRef.vec2(typeof x === 'number' ? x : 0, typeof y === 'number' ? y : 0);
    const pos = v(entry.pos?.x, entry.pos?.y);
    const size = v(entry.size?.x, entry.size?.y);
    const angle = typeof entry.angle === 'number' ? entry.angle : 0;
    const c = entry.color || {};
    const color = LJSRef.rgb(
        typeof c.r === 'number' ? c.r : 1,
        typeof c.g === 'number' ? c.g : 1,
        typeof c.b === 'number' ? c.b : 1,
        typeof c.a === 'number' ? c.a : 1
    );

    let obj = null;
    const type = entry.type || 'value';
    let transformPos = pos;
    let transformAngle = angle;

    if (type === 'value') {
        obj = new LogicalValueObject(pos, size, entry.value);
    } else if (type === 'function') {
        obj = new LogicalFunctionObject(
            pos,
            size,
            Array.isArray(entry.params) ? entry.params : ['a', 'b'],
            entry.jsFuncName || '',
            entry.label != null ? String(entry.label) : '?'
        );
        if (entry.inQueues && typeof entry.inQueues === 'object') {
            for (const [k, v] of Object.entries(entry.inQueues)) {
                if (k in obj.inQueues) obj.inQueues[k] = v;
            }
        } else if (Array.isArray(entry.applied)) {
            // Backward compat: old applied[] → inQueues by position
            for (let i = 0; i < entry.applied.length && i < obj.params.length; i++) {
                obj.inQueues[obj.params[i]] = entry.applied[i];
            }
        }
    } else if (type === 'eval') {
        obj = new LogicalEvalObject(pos, size);
        obj.value = entry.value;
        if (obj.value !== undefined) obj.toStringCached = String(obj.value);
    } else if (type === 'magnet') {
        const strength = typeof entry.magneticStrength === 'number' ? entry.magneticStrength : 0;
        const radius = typeof entry.magneticRadius === 'number' ? entry.magneticRadius : 12;
        obj = new LogicalMagnetObject(pos, size, strength, radius);
    } else if (type === 'prism') {
        obj = new LogicalPrismObject(pos, size);
    } else if (type === 'gate') {
        obj = new LogicalGateObject(pos, size);
        obj.invert = !!entry.invert;
        obj.chute = !!entry.chute;
        if (typeof obj.latchDir === 'function' && entry.modeValue !== undefined) obj.latchDir(entry.modeValue);
        else obj.modeSign = entry.modeSign < 0 ? -1 : 1;
    } else if (type === 'copy') {
        obj = new LogicalCopyObject(pos, size);
    } else if (type === 'list') {
        obj = new LogicalListObject(pos, size);
        if (Array.isArray(entry.items)) obj.items = entry.items.slice();
        if (entry.pinned) obj.setPinned(true);
    } else if (type === 'module') {
        const defEntry = entry.moduleDef || {};
        const def = {
            name: defEntry.name || '?',
            levelId: defEntry.levelId || null,
            inPorts:  Array.isArray(defEntry.inPorts)  ? defEntry.inPorts.slice()  : ['in'],
            outPorts: Array.isArray(defEntry.outPorts) ? defEntry.outPorts.slice() : ['out'],
            demo: defEntry.demo ? { ...defEntry.demo } : {},
        };
        obj = new LogicalModuleObject(pos, size, def);
        // inQueues: 1-deep single slot (null = empty)
        if (entry.inQueues)  { for (const [k, v] of Object.entries(entry.inQueues))  if (k in obj.inQueues)  obj.inQueues[k]  = v !== undefined ? v : null; }
        if (entry.outQueues) { for (const [k, v] of Object.entries(entry.outQueues)) if (obj.outQueues[k]) obj.outQueues[k] = v.slice(); }
        if (entry.portPositions) obj.portPositions = { ...entry.portPositions };
        if (Array.isArray(entry.localStrokes)) obj.localStrokes = entry.localStrokes.map(s => ({ pts: s.pts.slice(), hue: s.hue ?? 0, lineWidth: s.lineWidth ?? 0.1 }));
    } else if (type === 'in') {
        obj = new LogicalInObject(pos, size, entry.paramName != null ? String(entry.paramName) : '');
        if (entry.inValue !== undefined) obj.inValue = entry.inValue;
    } else if (type === 'out') {
        obj = new LogicalOutObject(pos, size, entry.paramName != null ? String(entry.paramName) : '');
        if (entry.lastOutValue !== undefined) obj.lastOutValue = entry.lastOutValue;
    } else if (type === 'clip') {
        obj = new LogicalClipObject(pos, size, Array.isArray(entry.frames) ? entry.frames : [], entry.fps);
        if (typeof obj.setPinned === 'function') obj.setPinned(entry.pinned !== false);
    } else if (type === 'drawn-wall') {
        let mid = pos;
        let len = Math.max(0.1, (entry.size?.x != null ? entry.size.x : size.x) || 1);
        let wallAngle = angle; // object angle for constructor
        let bodyAngleForTransform = -angle; // setTransform sets body directly, so pass body angle
        // Prefer world endpoints when present so each segment roundtrips exactly (no merge/reorder)
        const wp1 = entry.worldP1;
        const wp2 = entry.worldP2;
        // worldP1/worldP2 were saved from body.GetAngle(): segment direction = (cos(bodyAngle), sin(bodyAngle)).
        // atan2(wp2 - wp1) = bodyAngle. Constructor expects object angle (body gets -angle); setTransform expects body angle (it sets body directly).
        if (wp1 && wp2 &&
            typeof wp1.x === 'number' && typeof wp1.y === 'number' &&
            typeof wp2.x === 'number' && typeof wp2.y === 'number') {
            const p1 = v(wp1.x, wp1.y);
            const p2 = v(wp2.x, wp2.y);
            const d = p1.distance(p2);
            if (d >= 0.1) {
                len = d;
                mid = v((wp1.x + wp2.x) / 2, (wp1.y + wp2.y) / 2);
                const bodyAngle = Math.atan2(wp2.y - wp1.y, wp2.x - wp1.x);
                wallAngle = -bodyAngle; // object angle for constructor only
                bodyAngleForTransform = bodyAngle;
            }
        }
        const half = len / 2;
        obj = new LJSRef.Box2dStaticObject(mid, LJSRef.vec2(len, 0.3), 0, wallAngle, color);
        obj.type = 'drawn-wall';
        obj.isDragThroughWall = entry.isDragThroughWall !== false; // tunnel walls have false; regular walls phase for drag
        obj.lineColor = color;
        obj.lineWidth = 0.12;
        obj.addEdgeList([LJSRef.vec2(-half, 0), LJSRef.vec2(half, 0)], 0, 0.5, 0.2);
        transformPos = mid;
        transformAngle = bodyAngleForTransform;
    } else if (type === 'drawn-lava') {
        let mid = pos;
        let len = Math.max(0.1, (entry.size?.x != null ? entry.size.x : size.x) || 1);
        let lavaAngle = angle;
        let bodyAngleForTransform = -angle;
        const wp1 = entry.worldP1;
        const wp2 = entry.worldP2;
        if (wp1 && wp2 &&
            typeof wp1.x === 'number' && typeof wp1.y === 'number' &&
            typeof wp2.x === 'number' && typeof wp2.y === 'number') {
            const p1 = v(wp1.x, wp1.y);
            const p2 = v(wp2.x, wp2.y);
            const d = p1.distance(p2);
            if (d >= 0.1) {
                len = d;
                mid = v((wp1.x + wp2.x) / 2, (wp1.y + wp2.y) / 2);
                const bodyAngle = Math.atan2(wp2.y - wp1.y, wp2.x - wp1.x);
                lavaAngle = -bodyAngle;
                bodyAngleForTransform = bodyAngle;
            }
        }
        const half = len / 2;
        const lavaColor = LJSRef.hsl ? LJSRef.hsl(0.08, 0.9, 0.5) : color;
        obj = new LJSRef.Box2dStaticObject(mid, LJSRef.vec2(len, 0.3), 0, lavaAngle, lavaColor);
        obj.type = 'drawn-lava';
        obj.lineColor = lavaColor;
        obj.lineWidth = 0.14;
        obj.addEdgeList([LJSRef.vec2(-half, 0), LJSRef.vec2(half, 0)], 0, 0.5, 0.2);
        transformPos = mid;
        transformAngle = bodyAngleForTransform;
    } else if (type === 'water-wheel') {
        const wc = entry.wheelCenter;
        const center = v(
            typeof wc?.x === 'number' ? wc.x : pos.x,
            typeof wc?.y === 'number' ? wc.y : pos.y
        );
        const rad = typeof entry.wheelRadius === 'number' ? entry.wheelRadius : 1;
        const np = typeof entry.numPaddles === 'number' ? entry.numPaddles : undefined;
        const paddleStyle = entry.paddleStyle === 'L' ? 'L' : entry.paddleStyle === 'T' ? 'T' : '*';
        const paddlePhaseOffsets = Array.isArray(entry.paddlePhaseOffsets) ? entry.paddlePhaseOffsets : undefined;
        const wheelOpts = {};
        if (np != null) wheelOpts.numPaddles = np;
        if (paddleStyle === 'L') wheelOpts.paddleStyle = 'L';
        else if (paddleStyle === 'T') wheelOpts.paddleStyle = 'T';
        if (paddlePhaseOffsets) wheelOpts.paddlePhaseOffsets = paddlePhaseOffsets;
        if (Object.keys(wheelOpts).length) {
            obj = buildWaterWheelBody(LJSRef, center, rad, color, wheelOpts);
        } else if (np != null) {
            obj = buildWaterWheelBody(LJSRef, center, rad, color, np);
        } else {
            obj = buildWaterWheelBody(LJSRef, center, rad, color);
        }
        transformPos = center;
        transformAngle = angle;
        obj._waterWheelJointPendingCenter = v(center.x, center.y);
    } else if (type === 'image') {
        let img = null;
        if (typeof Image !== 'undefined' && entry.imageDataUrl) {
            img = new Image();
            img.src = entry.imageDataUrl;
        }
        obj = new LogicalImageObject(pos, size, img);
    } else if (type === 'pyret-value') {
        obj = new PyretValueObject(pos, size, entry.pyretVarName, entry.displayText);
    } else if (type === 'pyret-code') {
        obj = new PyretCodeObject(pos, size, entry.paramName, entry.codeSource);
    } else if (type === 'table-factory') {
        obj = new TableFactoryObject(pos, size);
        obj.sheetId = entry.sheetId != null ? String(entry.sheetId) : '';
        obj.sheetName = entry.sheetName != null ? String(entry.sheetName) : '';
        obj.hasHeaderRow = entry.hasHeaderRow !== false;
    } else {
        // Unknown type in a file: never impersonate a value object.
        return null;
    }

    // Hand-built snapshots (nand2tetris Places) omit color so constructor fills stay.
    // Saved worlds always include color and should restore it.
    if (entry.color && typeof entry.color.r === 'number') {
        obj.color.set(color.r, color.g, color.b, color.a);
    }
    obj.ghost = !!entry.ghost;
    obj.anchored = !!entry.anchored;
    obj.cantBePoked = !!entry.cantBePoked;
    if (obj.type === 'value' && entry.homePosition != null) {
        obj.homePosition = v(entry.homePosition.x, entry.homePosition.y);
        obj.homeAngle = typeof entry.homeAngle === 'number' ? entry.homeAngle : 0;
    }
    obj.setTransform(transformPos, transformAngle);
    const vx = entry.velocity?.x != null ? entry.velocity.x : 0;
    const vy = entry.velocity?.y != null ? entry.velocity.y : 0;
    if (obj.setLinearVelocity && (vx !== 0 || vy !== 0)) obj.setLinearVelocity(v(vx, vy));
    if (obj.setAngularVelocity && typeof entry.angularVelocity === 'number' && entry.angularVelocity !== 0) {
        obj.setAngularVelocity(entry.angularVelocity);
    }
    // Apply pinned after transform/velocity so body type is not overwritten by any engine sync
    if (type === 'prism' || type === 'copy' || type === 'gate') {
        if (typeof obj.setPinned === 'function') {
            obj.setPinned(entry.pinned !== false);
        } else {
            obj.pinned = entry.pinned !== false;
        }
    } else if ((type === 'function' || type === 'module' || type === 'clip') && entry.pinned) {
        if (typeof obj.setPinned === 'function') obj.setPinned(true);
        else {
            obj.pinned = true;
            obj.setBodyType(LJSRef.box2d.bodyTypeStatic);
        }
    }
    return obj;
}

/**
 * Serialize the full Eval World snapshot (objects only). Caller combines with recordings + time.
 * @param {Object} gameWorld - gameWorld from Eval World context
 * @returns {{ objectEntries: Array, objectRefs: Array }} objectEntries for JSON; objectRefs in same order for spring indexing
 */
function serializeGameWorld(gameWorld) {
    if (!gameWorld) return { objectEntries: [], objectRefs: [], persistOmissions: [] };
    const objects = objectRegistry.getAllRenderableObjects(gameWorld);
    const objectRefs = [];
    const objectEntries = [];
    const persistOmissions = [];
    for (const obj of objects) {
        if (obj.destroyed) continue;
        const kind = classifyWorldObjectType(obj.type);
        if (kind === 'ephemeral') continue;
        if (kind === 'unclassified') {
            persistOmissions.push({
                type: obj.type || '(missing type)',
                pos: vec2ToPlain(obj.pos)
            });
            continue;
        }
        objectRefs.push(obj);
        objectEntries.push(serializeObject(obj));
    }
    return { objectEntries, objectRefs, persistOmissions };
}

/**
 * Serialize springs to snapshot format. Indices refer to objectRefs (same order as snapshot.objects).
 * -1 means static anchor at the given world position.
 * @param {Object} gameWorld - has .springs array
 * @param {Array} objectRefs - persisted objects in same order as snapshot.objects
 * @returns {Array} array of { indexA, indexB, worldAnchorA, worldAnchorB, length? }
 */
function serializeSprings(gameWorld, objectRefs) {
    if (!gameWorld?.springs?.length) return [];
    const refToIndex = new Map();
    objectRefs.forEach((ref, i) => { refToIndex.set(ref, i); });
    const out = [];
    for (const entry of gameWorld.springs) {
        // Wrap each spring in try-catch: a destroyed body can make Box2D methods throw.
        try {
            const joint = entry?.joint;
            if (!joint || typeof joint.getObjectA !== 'function' || typeof joint.getAnchorA !== 'function') continue;
            const objA = joint.getObjectA();
            const objB = joint.getObjectB();
            const indexA = objA != null ? (refToIndex.get(objA) ?? -1) : -1;
            const indexB = objB != null ? (refToIndex.get(objB) ?? -1) : -1;
            const worldAnchorA = vec2ToPlain(joint.getAnchorA());
            const worldAnchorB = vec2ToPlain(joint.getAnchorB());
            const payload = { indexA, indexB, worldAnchorA, worldAnchorB };
            if (typeof joint.getLength === 'function') {
                const len = joint.getLength();
                if (typeof len === 'number' && Number.isFinite(len)) payload.length = len;
            }
            out.push(payload);
        } catch (_) {
            // Skip stale/destroyed spring joints silently.
        }
    }
    return out;
}

/**
 * Clear all Eval World objects and recreate from serialized array.
 * @param {Object} gameWorld - gameWorld from Eval World context
 * @param {Array} objectsData - array from serializeGameWorld (objectEntries)
 * @param {Function} beforeRemove - optional (obj) => {} called before each destroy
 * @returns {Array} created objects in same order as objectsData (for spring restoration)
 */
function deserializeGameWorld(gameWorld, objectsData, beforeRemove) {
    if (!gameWorld) return [];
    const objects = objectRegistry.getAllRenderableObjects(gameWorld).slice();
    for (const obj of objects) {
        if (obj.destroyed) continue;
        if (beforeRemove) beforeRemove(obj);
        if (obj.destroy && !obj.destroyed) obj.destroy();
        objectRegistry.removeObjectFromCollections(obj, gameWorld);
    }
    if (gameWorld.magnets) gameWorld.magnets.length = 0;
    if (gameWorld.springs) gameWorld.springs.length = 0;

    const created = [];
    if (!Array.isArray(objectsData)) return created;
    for (const entry of objectsData) {
        const obj = deserializeObject(entry, LJS);
        if (obj) {
            objectRegistry.addObjectToAppropriateCollection(obj, gameWorld);
            created.push(obj);
        }
    }
    return created;
}

/**
 * Build full snapshot: recordings, game objects, and springs.
 * Bar/time are not persisted (restored at 0); time in snapshot is always start-of-bar for compatibility.
 * @param {Object} context - { gameWorld, gameArea } from Eval World
 * @param {Object} recordingsState - from mouseRecorderSystem.getSerializableState()
 * @param {Object} [_timeState] - ignored; time is always restored at 0
 * @returns {Object} JSON-serializable snapshot
 */
function buildSnapshot(context, recordingsState, _timeState) {
    const gameWorld = context?.gameWorld;
    const packed = gameWorld ? serializeGameWorld(gameWorld) : { objectEntries: [], objectRefs: [], persistOmissions: [] };
    const springs = gameWorld ? serializeSprings(gameWorld, packed.objectRefs) : [];
    const barDuration = _timeState?.barDuration;
    const snapshot = {
        version: 1,
        recordings: recordingsState || null,
        time: { barNumber: 0, currentBarTime: 0, totalTime: 0, barDuration: typeof barDuration === 'number' ? barDuration : null },
        objects: packed.objectEntries,
        springs
    };
    if (packed.persistOmissions.length) snapshot.persistOmissions = packed.persistOmissions;
    return snapshot;
}

/**
 * Apply a loaded snapshot: restore time, recordings, game objects, and springs.
 * @param {Object} context - { gameWorld, gameArea } from Eval World
 * @param {Object} snapshot - from buildSnapshot / JSON parse
 * @param {Object} opts - { musicTiming, mouseRecorderSystem, beforeClearObjects, restoreSprings, afterDeserializeObjects,
 *        preserveMusicTiming?: boolean, skipRecordings?: boolean }
 *        restoreSprings(gameWorld, springsData, createdObjects) - called after objects if snapshot.springs present
 *        afterDeserializeObjects(gameWorld, createdObjects) - e.g. attach joints that need ground reference
 *        preserveMusicTiming: if true, do not reset bar clock or bar duration from the snapshot
 *        skipRecordings: if true, do not replace mouse/recording state from the snapshot
 */
function applySnapshot(context, snapshot, opts) {
    if (!context?.gameWorld || !snapshot) return;
    const { musicTiming, mouseRecorderSystem, beforeClearObjects, restoreSprings, afterDeserializeObjects } = opts || {};
    const preserveMusicTiming = !!opts?.preserveMusicTiming;
    const skipRecordings = !!opts?.skipRecordings;
    if (beforeClearObjects) beforeClearObjects();
    if (!preserveMusicTiming && musicTiming && typeof musicTiming.setState === 'function') {
        musicTiming.setState({ barNumber: 0, currentBarTime: 0, totalTime: 0 });
        if (typeof musicTiming.setBarDuration === 'function' && typeof snapshot.time?.barDuration === 'number') {
            musicTiming.setBarDuration(snapshot.time.barDuration);
        }
    }
    if (!skipRecordings && mouseRecorderSystem && typeof mouseRecorderSystem.loadState === 'function') {
        mouseRecorderSystem.loadState(snapshot.recordings || { currentEvents: [], allRecordings: [], spawnEvents: [] });
        if (typeof mouseRecorderSystem.updateReplayPositions === 'function') {
            mouseRecorderSystem.updateReplayPositions(0);
        }
    }
    let created = [];
    if (Array.isArray(snapshot.objects)) {
        created = deserializeGameWorld(context.gameWorld, snapshot.objects, beforeClearObjects);
    }
    if (typeof afterDeserializeObjects === 'function' && created.length) {
        afterDeserializeObjects(context.gameWorld, created);
    }
    if (Array.isArray(snapshot.springs) && snapshot.springs.length > 0 && typeof restoreSprings === 'function') {
        restoreSprings(context.gameWorld, snapshot.springs, created);
    }
}

export {
    serializeObject,
    deserializeObject,
    serializeGameWorld,
    deserializeGameWorld,
    serializeSprings,
    buildSnapshot,
    applySnapshot,
    colorToPlain,
    vec2ToPlain,
    PERSISTED_OBJECT_TYPES,
    EPHEMERAL_OBJECT_TYPES,
    CHECKPOINT_LEVEL_STATIC_TYPES
};
