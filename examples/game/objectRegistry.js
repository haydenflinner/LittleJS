/**
 * Object Registry - port of object-registry.fnl
 * Handles game world collections: anchored, physics, ghost, walls.
 * Add/remove objects and query renderable/interactive sets.
 */

'use strict';

function concatArrays(...arrays) {
    return arrays.reduce((acc, arr) => acc.concat(arr || []), []);
}

/**
 * Ensure all common fields exist on gameWorld.
 * @param {Object} gameWorld - mutable game world
 * @param {Object} gameArea - { x, y, width, height }
 */
function ensureCommonFields(gameWorld, gameArea) {
    if (!gameWorld.barSeconds) gameWorld.barSeconds = 0;
    if (!gameWorld.gameArea) gameWorld.gameArea = gameArea;
    if (!gameWorld.lvlComments) gameWorld.lvlComments = [];
    if (!gameWorld.anchoredObjects) gameWorld.anchoredObjects = [];
    if (!gameWorld.physicsObjects) gameWorld.physicsObjects = [];
    if (!gameWorld.ghostObjects) gameWorld.ghostObjects = [];
    if (!gameWorld.walls) gameWorld.walls = [];
    if (!gameWorld.magnets) gameWorld.magnets = [];
    if (!gameWorld.springs) gameWorld.springs = [];

    if (gameWorld.objects) {
        gameWorld.objects.forEach(obj => addObjectToAppropriateCollection(obj, gameWorld));
        gameWorld.objects = null;
    }
}

/**
 * Add object to the correct collection based on its properties.
 * @param {Object} obj - has .ghost, .anchored, .type
 * @param {Object} gameWorld
 */
function addObjectToAppropriateCollection(obj, gameWorld) {
    if (obj.ghost) {
        gameWorld.ghostObjects.push(obj);
        return;
    }
    if (obj.anchored) {
        gameWorld.anchoredObjects.push(obj);
        return;
    }
    // Copy objects are physics objects (can be pinned/unpinned and moved when unpinned, like prisms)
    if (obj.type === 'drawn-wall' || obj.type === 'drawn-lava') {
        gameWorld.walls.push(obj);
        return;
    }
    gameWorld.physicsObjects.push(obj);
    if (obj.magneticStrength != null && obj.magneticStrength !== 0) {
        gameWorld.magnets.push(obj);
    }
}

/**
 * Remove object from all collections.
 * @param {Object} obj
 * @param {Object} gameWorld
 */
function removeObjectFromCollections(obj, gameWorld) {
    const collections = [
        gameWorld.anchoredObjects,
        gameWorld.physicsObjects,
        gameWorld.ghostObjects,
        gameWorld.walls
    ];
    for (const col of collections) {
        const i = col.indexOf(obj);
        if (i !== -1) {
            col.splice(i, 1);
            if (gameWorld.magnets) {
                const mi = gameWorld.magnets.indexOf(obj);
                if (mi !== -1) gameWorld.magnets.splice(mi, 1);
            }
            return;
        }
    }
}

// Persistent buffer for getAllRenderableObjects — avoids a new array allocation each call.
// Safe because all callers iterate the result immediately without storing the reference.
let _renderableBuffer = [];

/**
 * All objects that should be rendered.
 * Returns a reused buffer — do not hold the reference across frames or function calls.
 * @param {Object} gameWorld
 * @returns {Array}
 */
function getAllRenderableObjects(gameWorld) {
    _renderableBuffer.length = 0;
    for (const arr of [gameWorld.anchoredObjects, gameWorld.physicsObjects, gameWorld.ghostObjects, gameWorld.walls]) {
        if (arr) for (const o of arr) _renderableBuffer.push(o);
    }
    return _renderableBuffer;
}

/**
 * All objects that can be interacted with (anchored or physics).
 * @param {Object} gameWorld
 * @returns {Array}
 */
function getAllInteractiveObjects(gameWorld) {
    return concatArrays(gameWorld.anchoredObjects, gameWorld.physicsObjects);
}

function getAllPhysicsObjects(gameWorld) {
    return gameWorld.physicsObjects || [];
}

/** Live magnets (objects with magneticStrength). Updated on add/remove. */
function getMagnets(gameWorld) {
    return gameWorld.magnets || [];
}

function getAllWalls(gameWorld) {
    return gameWorld.walls || [];
}

export const objectRegistry = {
    ensureCommonFields,
    addObjectToAppropriateCollection,
    removeObjectFromCollections,
    getAllRenderableObjects,
    getAllInteractiveObjects,
    getAllPhysicsObjects,
    getMagnets,
    getAllWalls
};
