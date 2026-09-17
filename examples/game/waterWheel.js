/**
 * Compound water-wheel body + revolute motor helper for Eval World.
 * Wheel is centered on the joint; paddles are solid box fixtures for lifting objects.
 */

'use strict';

const DENSITY_HUB = 0.35;
const DENSITY_PADDLE = 0.45;
const FRICTION = 0.5;
const RESTITUTION = 0.06;
export const WATER_WHEEL_MIN_RADIUS = 0.35;
const MAX_MOTOR_TORQUE = 4e6;
/** Tangential half-width of each paddle (full width ≈ 2× this in box extent); scales with wheel radius only, not paddle count. */
const PADDLE_TANGENTIAL_SCALE = 0.34;

/** Category bit for user-drawn wall segments (drawn-wall tunnel parts). Dynamic bodies default to cat 1 + mask all. */
export const BOX2D_CATEGORY_DRAWN_WALL = 0x0002;

/**
 * Drawn walls use this category so water wheels can opt out via mask (ignore drawn-wall category).
 * @param {import('../../dist/littlejs.esm.js').Box2dObject} wallObj
 */
export function applyDrawnWallCollisionCategory(wallObj) {
    if (!wallObj?.setFilterData) return;
    wallObj.setFilterData(BOX2D_CATEGORY_DRAWN_WALL, 0, 0);
}

/**
 * Water wheel: default category 1, does not collide with drawn-wall category (still collides with lava, values, etc.).
 * @param {import('../../dist/littlejs.esm.js').Box2dObject} wheel
 */
export function applyWaterWheelWallNoCollision(wheel) {
    if (!wheel?.setFilterData) return;
    wheel.setFilterData(0x0001, BOX2D_CATEGORY_DRAWN_WALL, 0);
}

/**
 * @param {number} r
 * @returns {number}
 */
export function clampWaterWheelRadius(r) {
    return Math.max(WATER_WHEEL_MIN_RADIUS, r);
}

/**
 * @param {number} n
 * @returns {number[]}
 */
export function defaultPaddlePhaseOffsets(n) {
    return Array.from({ length: n }, () => 0);
}

/**
 * Normalize phase offsets so mean is 0 (keeps wheel balanced visually).
 * @param {number[]} offsets
 */
export function rezeroPaddlePhaseOffsets(offsets) {
    if (!offsets || offsets.length === 0) return;
    let sum = 0;
    for (let i = 0; i < offsets.length; i++) sum += offsets[i];
    const m = sum / offsets.length;
    for (let i = 0; i < offsets.length; i++) offsets[i] -= m;
}

/**
 * @typedef {Object} WaterWheelBuildOptions
 * @property {number} [numPaddles]
 * @property {'*'|'L'|'T'} [paddleStyle] - T = radial paddle plus lips on both tangential sides
 * @property {number[]} [paddlePhaseOffsets] - radians; length must match paddle count when supplied
 * @property {boolean} [skipRezeroPhases] - when true, do not zero-mean phase offsets (used while dragging one paddle)
 */

/**
 * @param {typeof import('../../dist/littlejs.esm.js')} LJSRef
 * @param {import('../../dist/littlejs.esm.js').Vector2} center
 * @param {number} radius
 * @param {import('../../dist/littlejs.esm.js').Color} color
 * @param {number|WaterWheelBuildOptions} [options] - paddle count (legacy) or full options
 * @returns {import('../../dist/littlejs.esm.js').Box2dObject}
 */
export function buildWaterWheelBody(LJSRef, center, radius, color, options) {
    const v2 = LJSRef.vec2;
    const r = clampWaterWheelRadius(radius);
    let opt = {};
    if (typeof options === 'number') opt = { numPaddles: options };
    else if (options && typeof options === 'object') opt = options;

    let n = typeof opt.numPaddles === 'number' && opt.numPaddles >= 1
        ? Math.min(20, Math.floor(opt.numPaddles))
        : Math.max(8, Math.min(16, Math.round((2 * Math.PI * r) / 1.05)));

    const paddleStyle = opt.paddleStyle === 'L' ? 'L' : opt.paddleStyle === 'T' ? 'T' : '*';
    let phase = Array.isArray(opt.paddlePhaseOffsets) && opt.paddlePhaseOffsets.length === n
        ? opt.paddlePhaseOffsets.slice()
        : defaultPaddlePhaseOffsets(n);
    if (!opt.skipRezeroPhases) rezeroPaddlePhaseOffsets(phase);

    const wheel = new LJSRef.Box2dObject(center, v2(r * 2, r * 2), 0, 0, color, LJSRef.box2d.bodyTypeDynamic);
    wheel.type = 'water-wheel';
    wheel.wheelCenter = v2(center.x, center.y);
    wheel.wheelRadius = r;
    wheel.waterWheelNumPaddles = n;
    wheel.waterWheelPaddleStyle = paddleStyle;
    wheel.waterWheelPaddlePhaseOffsets = phase;
    wheel.drawSize = v2(r * 2.1, r * 2.1);
    wheel.lineWidth = 0.08;
    wheel.setBullet(true);
    wheel.setLinearDamping(0.04);
    wheel.setAngularDamping(0.03);
    const hubD = Math.min(r * 0.36, 0.85);
    wheel.addCircle(hubD, v2(), DENSITY_HUB, FRICTION, RESTITUTION);
    const innerR = r * 0.2;
    const outerR = r * 0.94;
    const rMid = (innerR + outerR) * 0.5;
    const radialThick = outerR - innerR;
    const tangential = r * PADDLE_TANGENTIAL_SCALE;
    const baseStep = (2 * Math.PI) / n;

    for (let i = 0; i < n; i++) {
        const theta = (i + 0.5) * baseStep + phase[i];
        const ox = Math.cos(theta) * rMid;
        const oy = Math.sin(theta) * rMid;
        wheel.addBox(v2(tangential, radialThick), v2(ox, oy), theta + Math.PI / 2, DENSITY_PADDLE, FRICTION, RESTITUTION);

        if (paddleStyle === 'L' || paddleStyle === 'T') {
            // Tangential “shelf” at the rim: L = one side, T = mirrored lips on both sides.
            const lipAlong = r * 0.26;
            const lipRadial = r * 0.12;
            const lipR = outerR - lipRadial * 0.35;
            const tx = -Math.sin(theta);
            const ty = Math.cos(theta);
            const off = lipAlong * 0.38;
            const tangOffsets = paddleStyle === 'T' ? [-off, off] : [off];
            for (let ti = 0; ti < tangOffsets.length; ti++) {
                const tOff = tangOffsets[ti];
                const cx = Math.cos(theta) * lipR + tx * tOff;
                const cy = Math.sin(theta) * lipR + ty * tOff;
                wheel.addBox(v2(lipAlong, lipRadial), v2(cx, cy), theta + Math.PI / 2, DENSITY_PADDLE, FRICTION, RESTITUTION);
            }
        }
    }
    wheel.resetMassData();
    applyWaterWheelWallNoCollision(wheel);
    return wheel;
}

/**
 * @param {typeof import('../../dist/littlejs.esm.js')} LJSRef
 * @param {import('../../dist/littlejs.esm.js').Box2dObject} groundObject
 * @param {import('../../dist/littlejs.esm.js').Box2dObject} wheel
 * @param {import('../../dist/littlejs.esm.js').Vector2} centerWorld
 * @param {number} motorSpeedRadPerSec
 */
export function attachWaterWheelMotor(LJSRef, groundObject, wheel, centerWorld, motorSpeedRadPerSec) {
    const joint = new LJSRef.Box2dRevoluteJoint(groundObject, wheel, centerWorld);
    joint.enableMotor(true);
    joint.setMotorSpeed(motorSpeedRadPerSec);
    joint.setMaxMotorTorque(MAX_MOTOR_TORQUE);
    wheel.waterWheelJoint = joint;
}

/**
 * @param {import('../../dist/littlejs.esm.js').Box2dObject} wheel
 */
export function destroyWaterWheelMotor(wheel) {
    if (wheel?.waterWheelJoint?.destroy) {
        try {
            wheel.waterWheelJoint.destroy();
        } catch (_) { /* joint may already be destroyed */ }
    }
    wheel.waterWheelJoint = null;
}
