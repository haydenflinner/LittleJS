/**
 * Persists custom gesture templates to localStorage.
 * Each gesture can have multiple training samples (point clouds).
 */

import { getLocalStorageItem, setLocalStorageItem } from './localStorage'

export interface StoredPoint {
	x: number
	y: number
	id: number
}

export interface StoredGesture {
	name: string
	/** Raw points for one training sample (before q-dollar normalization). */
	points: StoredPoint[]
}

export interface StoredGestureSample {
	name: string
	points: StoredPoint[]
}

const GESTURE_STORE_KEY = 'spread-gestures'

/** Load all custom gesture samples from localStorage. */
export function getCustomGestureSamples(): StoredGestureSample[] {
	const raw = getLocalStorageItem(GESTURE_STORE_KEY)
	if (!raw) return []
	try {
		return JSON.parse(raw) as StoredGestureSample[]
	} catch {
		return []
	}
}

/** Save all custom gesture samples to localStorage. */
function setCustomGestureSamples(samples: StoredGestureSample[]): void {
	setLocalStorageItem(GESTURE_STORE_KEY, JSON.stringify(samples))
}

/** Add a new training sample for an existing or new gesture. */
export function addGestureSample(name: string, points: StoredPoint[]): void {
	const samples = getCustomGestureSamples()
	samples.push({ name, points })
	setCustomGestureSamples(samples)
}

/** Add a new gesture (or add training data to an existing one). */
export function addGesture(name: string, points: StoredPoint[]): void {
	addGestureSample(name, points)
}

/** Remove all training samples for a given gesture name. */
export function deleteGesture(name: string): void {
	const samples = getCustomGestureSamples().filter((s) => s.name !== name)
	setCustomGestureSamples(samples)
}

/** Return unique gesture names and their sample counts. */
export function getGestureSummary(): { name: string; count: number }[] {
	const samples = getCustomGestureSamples()
	const byName = new Map<string, number>()
	for (const s of samples) {
		byName.set(s.name, (byName.get(s.name) ?? 0) + 1)
	}
	return [...byName.entries()].map(([name, count]) => ({ name, count }))
}
