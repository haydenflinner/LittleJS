/**
 * Trajectory recognizer: DTW on curvature sequences.
 * Tracks gestures as a series of turns and moves so that "5" is distinguished
 * from "3" by direction of swirls, not just shape closure.
 */

import { getCustomGestureSamples } from './gestureStore'
import type { StoredPoint } from './gestureStore'

const NUM_POINTS = 32

export interface TrajectoryMatch {
	Name: string
	Score: number
	Distance: number
}

function euclideanDist(
	a: { x: number; y: number },
	b: { x: number; y: number }
): number {
	const dx = b.x - a.x
	const dy = b.y - a.y
	return Math.sqrt(dx * dx + dy * dy)
}

/** Resample points to n evenly spaced along path. Same stroke ID = connected. Does not mutate input. */
function resamplePoints(points: StoredPoint[], n: number): { x: number; y: number }[] {
	if (points.length < 2) return points.map((p) => ({ x: p.x, y: p.y }))

	let totalLen = 0
	for (let i = 1; i < points.length; i++) {
		if (points[i].id === points[i - 1].id) totalLen += euclideanDist(points[i - 1], points[i])
	}
	const interval = totalLen / (n - 1)
	if (interval <= 0) return points.map((p) => ({ x: p.x, y: p.y }))

	const result: { x: number; y: number }[] = [{ x: points[0].x, y: points[0].y }]
	let pathDist = 0

	for (let i = 1; i < points.length && result.length < n; i++) {
		if (points[i].id !== points[i - 1].id) continue
		const d = euclideanDist(points[i - 1], points[i])
		if (d === 0) continue

		const segStart = pathDist
		const segEnd = pathDist + d

		while (result.length < n) {
			const nextDist = result.length * interval
			if (nextDist > segEnd) break
			const t = d > 0 ? (nextDist - segStart) / d : 0
			result.push({
				x: points[i - 1].x + t * (points[i].x - points[i - 1].x),
				y: points[i - 1].y + t * (points[i].y - points[i - 1].y),
			})
		}
		pathDist = segEnd
	}

	if (result.length < n && points.length > 0) {
		const last = points[points.length - 1]
		result.push({ x: last.x, y: last.y })
	}
	return result
}

/**
 * Compute turning angle (curvature) at each point. Radians in [-π, π].
 * Curvature is rotation-invariant. Endpoints use neighbor's curvature.
 */
function computeCurvatureSequence(pts: { x: number; y: number }[]): number[] {
	const n = pts.length
	if (n < 3) return new Array(n).fill(0)

	const curvature: number[] = []
	for (let i = 1; i < n - 1; i++) {
		const v1x = pts[i].x - pts[i - 1].x
		const v1y = pts[i].y - pts[i - 1].y
		const v2x = pts[i + 1].x - pts[i].x
		const v2y = pts[i + 1].y - pts[i].y
		const a1 = Math.atan2(v1y, v1x)
		const a2 = Math.atan2(v2y, v2x)
		let turn = a2 - a1
		// Normalize to [-π, π]
		while (turn > Math.PI) turn -= 2 * Math.PI
		while (turn < -Math.PI) turn += 2 * Math.PI
		curvature.push(turn)
	}

	// Endpoints: reuse first and last interior curvature
	const first = curvature[0] ?? 0
	const last = curvature[curvature.length - 1] ?? 0
	return [first, ...curvature, last]
}

/** Angular distance in [0, π]. Handles wraparound. */
function angularDistance(a: number, b: number): number {
	let d = Math.abs(a - b)
	if (d > Math.PI) d = 2 * Math.PI - d
	return d
}

/** DTW distance between two curvature sequences. Uses Sakoe-Chiba band for efficiency. */
function dtwCurvatureDistance(seqA: number[], seqB: number[], band = 0.25): number {
	const n = seqA.length
	const m = seqB.length
	if (n === 0 || m === 0) return Infinity

	const r = Math.max(2, Math.floor(Math.min(n, m) * band))
	const inf = Infinity

	// dp[i][j] = min cost to align seqA[0..i-1] with seqB[0..j-1]
	let prev = new Array(m + 1).fill(inf)
	let curr = new Array(m + 1).fill(inf)
	prev[0] = 0

	for (let i = 1; i <= n; i++) {
		curr.fill(inf)
		const jMin = Math.max(1, i - r)
		const jMax = Math.min(m, i + r)
		for (let j = jMin; j <= jMax; j++) {
			const cost = angularDistance(seqA[i - 1], seqB[j - 1])
			const fromPrevI = prev[j] + cost
			const fromPrevJ = curr[j - 1] + cost
			const fromDiag = prev[j - 1] + cost
			curr[j] = Math.min(fromPrevI, fromPrevJ, fromDiag)
		}
		;[prev, curr] = [curr, prev]
	}

	const total = prev[m]
	// Normalize by path length so longer sequences don't always win
	const pathLen = n + m
	return total / Math.sqrt(pathLen)
}

export class TrajectoryRecognizer {
	private templates: { name: string; curvature: number[] }[] = []

	constructor() {
		this.reloadTemplates()
	}

	reloadTemplates(): void {
		const samples = getCustomGestureSamples()
		this.templates = []
		for (const { name, points } of samples) {
			if (points.length < 2) continue
			const resampled = resamplePoints(points, NUM_POINTS)
			const curvature = computeCurvatureSequence(resampled)
			this.templates.push({ name, curvature })
		}
	}

	Recognize(points: StoredPoint[]): { Name: string; Score: number; Distance: number } {
		const topK = this.RecognizeTopK(points, 1)
		if (topK.length === 0) {
			return { Name: 'No match.', Score: 0, Distance: Infinity }
		}
		const m = topK[0]
		return {
			Name: m.Name,
			Score: m.Score,
			Distance: m.Distance,
		}
	}

	RecognizeTopK(points: StoredPoint[], k: number): TrajectoryMatch[] {
		if (points.length < 2) return []
		const resampled = resamplePoints(points, NUM_POINTS)
		const inputCurvature = computeCurvatureSequence(resampled)

		// Best distance per gesture name (multiple samples can share a name)
		const byName = new Map<string, { distance: number }>()
		for (const t of this.templates) {
			const d = dtwCurvatureDistance(inputCurvature, t.curvature)
			const existing = byName.get(t.name)
			if (existing == null || d < existing.distance) {
				byName.set(t.name, { distance: d })
			}
		}

		const results: TrajectoryMatch[] = [...byName.entries()]
			.map(([name, { distance }]) => ({
				Name: name,
				Distance: distance,
				Score: distance > 0 ? 1 / (1 + distance) : 1,
			}))
			.sort((a, b) => a.Distance - b.Distance)
		return results.slice(0, k)
	}
}
