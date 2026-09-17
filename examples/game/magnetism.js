/**
 * Electromagnetic field - attraction/repulsion forces and field visualization.
 * Objects with magneticStrength are field sources; objects with charge respond to the field
 * (charge > 0: attracted to N, repelled by S; charge < 0: opposite; charge === 0: no force).
 */

'use strict';

import * as LJS from '../../dist/littlejs.esm.js';
import { objectRegistry } from './objectRegistry.js';

/** Minimum distance for force calculation to avoid singularity. */
const MIN_DISTANCE = 0.3;

/** True if obj has a finite position (avoids Box2D vec2dTo "Invalid array length" when body has exploded). */
function isPosSafe(obj) {
    return obj && obj.pos && Number.isFinite(obj.pos.x) && Number.isFinite(obj.pos.y);
}

/** Max absolute value for a single component passed to Box2D vec2dTo (avoids WASM "Invalid array length" with huge values). */
const BOX2D_VEC2_SAFE_RANGE = 1e6;

/** True if vector components are finite and within safe range for vec2dTo. */
function isVecSafeForBox2D(v) {
    if (!v || typeof v.x !== 'number' || typeof v.y !== 'number') return false;
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return false;
    if (Math.abs(v.x) > BOX2D_VEC2_SAFE_RANGE || Math.abs(v.y) > BOX2D_VEC2_SAFE_RANGE) return false;
    return true;
}

/** Default radius when object has magneticStrength but no magneticRadius. */
const DEFAULT_MAGNETIC_RADIUS = 12;

/**
 * Tunable magnetism behavior. Bound by Tweakpane in Eval World.
 * - useReactionForce: apply equal-and-opposite force to magnet (stops sliding away together)
 * - useForceCap: use soft distance + max force cap for numeric stability when close
 * - useMagneticBond: on contact, create stiff distance joint instead of force-based pull
 * - showForceVectors: draw debug lines for each applied magnetic force (helps debug floor glitch etc.)
 * - showNetForceOnMagnets: draw net force (mass * dv/dt) on each magnet — gravity, contacts, joints, magnetism combined
 * - forceVectorScale / forceVectorLineWidth / forceVectorOpacity: display tuning for those lines
 */
export const magnetismParams = {
    useReactionForce: true,
    useForceCap: true,
    useMagneticBond: false,
    maxForceMagnitude: 400,
    softDistance: 1.5,
    bondFrequencyHz: 25,
    bondDamping: 0.7,
    showForceVectors: true,
    showNetForceOnMagnets: true,
    forceVectorScale: 0.2,
    forceVectorLineWidth: 0.15,
    forceVectorOpacity: 0.4,
    netForceVectorScale: 0.15,
    netForceOpacity: 0.6,
};

/** Per-object accumulated force from last updateMagnetism (for debug drawing). */
const forceVectorsForDebug = new Map();
/** Previous-frame velocity per magnet, for net-force visualization (mass * dv/dt). */
const magnetPrevVelocity = new Map();

function getBonds(gameWorld) {
    if (!gameWorld._magneticBonds) gameWorld._magneticBonds = [];
    return gameWorld._magneticBonds;
}

function getPendingBonds(gameWorld) {
    if (!gameWorld._pendingMagneticBonds) gameWorld._pendingMagneticBonds = [];
    return gameWorld._pendingMagneticBonds;
}

function getPendingBondRemovals(gameWorld) {
    if (!gameWorld._pendingMagneticBondRemovals) gameWorld._pendingMagneticBondRemovals = [];
    return gameWorld._pendingMagneticBondRemovals;
}

function findBond(bonds, magnet, other) {
    return bonds.find(
        (b) => (b.magnet === magnet && b.other === other) || (b.magnet === other && b.other === magnet)
    );
}

function isBonded(gameWorld, magnet, other) {
    return !!findBond(getBonds(gameWorld), magnet, other);
}

/**
 * Call from collision handler when magnet and a charged object begin contact.
 * Queues creation of a stiff distance joint (Box2D forbids creating joints inside contact callback).
 */
export function onMagnetContact(gameWorld, magnet, other) {
    if (!magnetismParams.useMagneticBond) return;
    if (other.type === 'value' && other._copyToolDeferSolidPhysics) return;
    if (other.type === 'magnet') return; // only bond magnet to non-magnet charged objects
    const charge = other.charge != null ? other.charge : 1;
    if (charge === 0) return;
    const strength = magnet.magneticStrength;
    if (strength == null || strength === 0) return;
    // Only bond when attracting (repelling would push apart; no need for joint)
    if (strength < 0) return;
    if (!magnet.body || !other.body || !other.applyForce) return;
    const bonds = getBonds(gameWorld);
    if (findBond(bonds, magnet, other)) return;
    getPendingBonds(gameWorld).push({ magnet, other });
}

/**
 * Call from magnet.endContact(other) when contact ends. Queues destruction of the bond joint.
 */
export function onMagnetEndContact(gameWorld, magnet, other) {
    const bonds = getBonds(gameWorld);
    const bond = findBond(bonds, magnet, other);
    if (bond) getPendingBondRemovals(gameWorld).push(bond);
}

/**
 * Apply electromagnetic force for one frame: for each field source (magneticStrength), find
 * objects in range and apply force scaled by object's charge (default 1). Inverse-square falloff.
 * Applies equal-and-opposite force to the magnet so center-of-mass is preserved (avoids sliding away).
 * Caps force at close range and skips force for pairs that are bonded with a stiff distance joint.
 * @param {Object} gameWorld - { physicsObjects, ... }
 */
function accumulateForceForDebug(obj, force) {
    const prev = forceVectorsForDebug.get(obj);
    forceVectorsForDebug.set(obj, prev ? prev.copy().add(force) : force.copy());
}

/**
 * @param {Object} gameWorld
 * @param {number} [timeScale=1] - Scale for simulation time (e.g. game speed 0.5 = half rate).
 */
export function updateMagnetism(gameWorld, timeScale = 1) {
    if (!gameWorld) return;

    forceVectorsForDebug.clear();
    const p = magnetismParams;
    const bonds = getBonds(gameWorld);
    const pendingRemovals = getPendingBondRemovals(gameWorld);
    const pendingBonds = getPendingBonds(gameWorld);

    if (p.useMagneticBond) {
        // Destroy bonds that ended contact (Box2D forbids destroying joints inside contact callback)
        for (const bond of pendingRemovals) {
            try {
                if (bond.joint && bond.joint.destroy) bond.joint.destroy();
            } catch (_) {}
            const i = bonds.indexOf(bond);
            if (i !== -1) bonds.splice(i, 1);
        }
        pendingRemovals.length = 0;

        // Create bonds that began contact
        for (const { magnet, other } of pendingBonds) {
            if (!magnet.body || !other.body) continue;
            if (findBond(bonds, magnet, other)) continue;
            try {
                const joint = new LJS.Box2dDistanceJoint(magnet, other);
                joint.setFrequency(p.bondFrequencyHz);
                joint.setDampingRatio(p.bondDamping);
                bonds.push({ magnet, other, joint });
            } catch (_) {}
        }
        pendingBonds.length = 0;
    }

    const magnets = objectRegistry.getMagnets(gameWorld);
    const dt = (LJS.timeDelta ?? 1 / 60) * 60 * timeScale;
    for (const magnet of magnets) {
        const strength = magnet.magneticStrength;
        if (strength == null || strength === 0) continue;
        if (!isPosSafe(magnet)) continue; // avoid vec2dTo crash when body has exploded (NaN/Infinity)
        const radius = magnet.magneticRadius != null ? magnet.magneticRadius : DEFAULT_MAGNETIC_RADIUS;
        const diameter = radius * 2;
        const nearby = LJS.box2d.circleCastAll(magnet.pos, diameter);
        for (const o of nearby) {
            if (o === magnet || !o.body || !o.applyForce) continue;
            if (!isPosSafe(o)) continue; // avoid vec2dTo crash when body has exploded (NaN/Infinity)
            const charge = o.charge != null ? o.charge : 1;
            if (charge === 0) continue;
            if (o.type === 'value' && o._copyToolDeferSolidPhysics) continue;
            const delta = magnet.pos.subtract(o.pos);
            const dist = Math.max(MIN_DISTANCE, delta.length());
            if (dist <= 0) continue; // avoid degenerate direction
            const distEff = p.useForceCap ? Math.max(dist, p.softDistance) : dist;
            let magnitude = (strength * charge / (distEff * distEff)) * dt;
            if (p.useForceCap) magnitude = Math.min(magnitude, p.maxForceMagnitude);
            if (!Number.isFinite(magnitude)) continue;
            const force = delta.copy().normalize(strength > 0 ? magnitude : -magnitude);
            if (!Number.isFinite(force.x) || !Number.isFinite(force.y)) continue; // Box2D b2Vec2 throws on NaN/Infinity
            const bonded = p.useMagneticBond && isBonded(gameWorld, magnet, o);
            if (!bonded) {
                // bond joint handles the constraint; skip applying force when bonded
                // pass pos explicitly so we use already-validated o.pos/magnet.pos instead of getCenterOfMass() (body can be NaN after long run)
                // Re-validate right before applyForce (pos/force can become invalid with many objects or getters); clamp range to avoid WASM "Invalid array length"
                if (!isVecSafeForBox2D(force) || !isVecSafeForBox2D(o.pos)) continue;
                try {
                    o.applyForce(force, o.pos);
                } catch (e) {
                    // vec2dTo/ApplyForce can throw (e.g. Invalid array length, destroyed body); skip this application
                    continue;
                }
                if (p.useReactionForce && magnet.applyForce) {
                    if (!isVecSafeForBox2D(magnet.pos)) continue;
                    const reactionForce = force.copy().scale(-1);
                    if (!isVecSafeForBox2D(reactionForce)) continue;
                    try {
                        magnet.applyForce(reactionForce, magnet.pos);
                    } catch (e) {
                        // same as above
                    }
                }
            }
            if (p.showForceVectors) {
                // show force vectors even when bonded so N and S both display (bond still moves N)
                accumulateForceForDebug(o, force);
                if (p.useReactionForce && magnet.applyForce) accumulateForceForDebug(magnet, force.copy().scale(-1));
            }
        }
    }
}

/** Number of radial field lines to draw per magnet. */
const FIELD_LINE_COUNT = 16;
/** Number of concentric field contours (equipotentials). */
const FIELD_CONTOUR_COUNT = 5;
/** Line width for field visualization (world units). */
const FIELD_LINE_WIDTH = 0.07;
/** Max opacity for field lines. */
const FIELD_LINE_OPACITY = 0.65;
/** Max opacity for field contours. */
const FIELD_CONTOUR_OPACITY = 0.45;

/**
 * Draw debug lines for magnetic forces applied last frame (from object center in force direction).
 * Call after renderElectromagneticField when magnetismParams.showForceVectors is true.
 * @param {Object} gameWorld - unused; forces are from last updateMagnetism
 */
export function renderForceVectors(gameWorld) {
    const p = magnetismParams;
    const { drawLine, rgb } = LJS;
    const dt = (LJS.timeDelta ?? 1 / 60) * 60 || 1;

    if (p.showForceVectors && forceVectorsForDebug.size > 0) {
        const color = rgb(1, 0.45, 0.1, p.forceVectorOpacity);
        for (const [obj, force] of forceVectorsForDebug) {
            if (!obj?.pos || force.length() < 0.1) continue;
            const start = obj.pos;
            const end = start.add(force.copy().scale(p.forceVectorScale));
            drawLine(start, end, p.forceVectorLineWidth, color);
        }
    }

    if (gameWorld && p.showNetForceOnMagnets) {
        const magnets = objectRegistry.getMagnets(gameWorld);
        const netColor = rgb(0.2, 0.85, 1, p.netForceOpacity);
        for (const magnet of magnets) {
            if (!magnet?.pos || !magnet.body || typeof magnet.getLinearVelocity !== 'function' || typeof magnet.getMass !== 'function') continue;
            const current = magnet.getLinearVelocity();
            const prev = magnetPrevVelocity.get(magnet);
            magnetPrevVelocity.set(magnet, current.copy());
            if (prev == null) continue;
            const mass = magnet.getMass();
            const dv = current.copy().subtract(prev);
            const netForce = dv.scale(mass / dt);
            if (netForce.length() < 0.1) continue;
            const start = magnet.pos;
            const end = start.add(netForce.copy().scale(p.netForceVectorScale));
            drawLine(start, end, p.forceVectorLineWidth * 1.2, netColor);
        }
    }
}

/**
 * Draw the electromagnetic field (contours and field lines) for all magnets in the world.
 * Call from gameRender() when in Eval World so the field renders behind objects.
 * @param {Object} gameWorld - { physicsObjects, ... }
 */
export function renderElectromagneticField(gameWorld) {
    if (!gameWorld) return;
    const magnets = objectRegistry.getMagnets(gameWorld);
    const { vec2, drawLine, drawCircle, rgb } = LJS;
    for (const magnet of magnets) {
        const strength = magnet.magneticStrength;
        if (strength == null || strength === 0) continue;
        const radius = magnet.magneticRadius != null ? magnet.magneticRadius : DEFAULT_MAGNETIC_RADIUS;
        const center = magnet.pos;
        const attracting = strength > 0;
        const fieldColor = (opacity) => attracting
            ? rgb(0.1, 0.6, 1.0, opacity)
            : rgb(1.0, 0.25, 0.45, opacity);

        // Concentric field contours (rings, weaker with distance)
        for (let c = 1; c <= FIELD_CONTOUR_COUNT; c++) {
            const rContour = (radius * c) / (FIELD_CONTOUR_COUNT + 1);
            const opacity = FIELD_CONTOUR_OPACITY * (1 - c / (FIELD_CONTOUR_COUNT + 1));
            drawCircle(center, rContour * 2, fieldColor(opacity), FIELD_LINE_WIDTH, fieldColor(opacity * 0.8));
        }

        // Radial field lines (inward for attract, outward for repel)
        for (let i = 0; i < FIELD_LINE_COUNT; i++) {
            const angle = (i / FIELD_LINE_COUNT) * Math.PI * 2;
            const dir = vec2(1, 0).rotate(angle);
            const end = center.add(dir.normalize(radius));
            const opacity = FIELD_LINE_OPACITY * (0.6 + 0.4 * (1 - 0.2 * (i % 2)));
            if (attracting) {
                drawLine(end, center, FIELD_LINE_WIDTH, fieldColor(opacity));
            } else {
                drawLine(center, end, FIELD_LINE_WIDTH, fieldColor(opacity));
            }
        }
    }
}
