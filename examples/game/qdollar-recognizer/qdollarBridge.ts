/**
 * Bridge between tldraw draw/highlight shapes (including children of a TLFrameShape)
 * and the q-dollar recognizer. Used to run recognition on the contents of a "cell" frame
 * every 100ms when contents have changed.
 */

import type { Editor, TLShapeId } from '@tldraw/editor'
import { b64Vecs } from '@tldraw/tlschema'
import type { QDPointLike, QDResultLike, QDTopMatchLike } from './qdollar.js'
import { QDollarRecognizer, Point } from './qdollar.js'
import { getCustomGestureSamples } from './gestureStore'
import { TrajectoryRecognizer, type TrajectoryMatch } from './trajectoryRecognizer'

/** Meta key for frames that run q-recognizer on their contents (Lens tool). */
export const LENS_META = 'lens' as const

/** Meta key for the x-offset (frame-relative) where the next character should start; used for dynamic boundary overlay. */
export const LENS_NEXT_CHAR_BOUNDARY = 'lensNextCharBoundary' as const

/** Meta key for frame-relative bboxes of each recognized character cluster (for stroke-cluster visualization). */
export const LENS_CLUSTER_BBOXES = 'lensClusterBboxes' as const

/** Normalize meta to plain JSON-serializable values so tldraw sync validation accepts it (avoids ValidationError from bad/persisted data). */
// TODO 2026-02-15 this is a frankly horrible hack and we should porbbaly just go ahead adn delete it now
export function ensureJsonSerializableMeta(meta: Record<string, unknown>): Record<string, unknown> {
	try {
		return JSON.parse(JSON.stringify(meta)) as Record<string, unknown>
	} catch {
		return {}
	}
}

const DRAWABLE_TYPES = ['draw', 'highlight'] as const

/** Page-space bbox for a stroke. */
export interface StrokeBox {
	minX: number
	minY: number
	maxX: number
	maxY: number
}

/** One stroke = one segment's points in page space + its bbox. */
export interface StrokeWithBox {
	points: QDPointLike[]
	bbox: StrokeBox
}

type DrawableShape = { type: (typeof DRAWABLE_TYPES)[number]; id: TLShapeId; parentId: string; props: { segments: { path: string }[]; scaleX?: number; scaleY?: number } }

/** Collect draw and highlight shapes that are direct children of the frame. */
export function getDrawShapesInFrame(editor: Editor, frameId: TLShapeId): DrawableShape[] {
	const childIds = editor.getSortedChildIdsForParent(frameId)
	const out: DrawableShape[] = []
	for (const id of childIds) {
		const shape = editor.getShape(id)
		if (!shape) continue
		if (shape.type !== 'draw' && shape.type !== 'highlight') continue
		const props = shape.props as { segments: { path: string }[]; scaleX?: number; scaleY?: number }
		if (!props?.segments?.length) continue
		out.push({ type: shape.type, id: shape.id as TLShapeId, parentId: shape.parentId, props })
	}
	return out
}

/** Build a content hash for the frame's draw/highlight children so we only re-run recognition when something changed. */
export function frameContentHash(editor: Editor, frameId: TLShapeId): string {
	const shapes = getDrawShapesInFrame(editor, frameId)
	const parts: string[] = []
	for (const s of shapes) {
		parts.push(s.id)
		for (const seg of s.props.segments) parts.push(seg.path)
	}
	return parts.join('|')
}

/** Convert tldraw draw/highlight shapes to q-dollar Point(x, y, strokeId) array in page space. */
export function drawShapesToQDollarPoints(editor: Editor, shapes: DrawableShape[]): QDPointLike[] {
	const points: QDPointLike[] = []
	let strokeId = 1
	for (const shape of shapes) {
		const pageTransform = editor.getShapePageTransform(shape.id)
		const scaleX = shape.props.scaleX ?? 1
		const scaleY = shape.props.scaleY ?? 1
		for (const segment of shape.props.segments) {
			const decoded = b64Vecs.decodePoints(segment.path)
			for (const p of decoded) {
				const local = { x: p.x * scaleX, y: p.y * scaleY }
				const page = pageTransform.applyToPoint(local)
				points.push(new Point(page.x, page.y, strokeId))
			}
			strokeId++
		}
	}
	return points
}

/** Get each segment as a stroke with page-space points and bbox. */
export function getStrokesInFrameWithBboxes(editor: Editor, frameId: TLShapeId): StrokeWithBox[] {
	const shapes = getDrawShapesInFrame(editor, frameId)
	const strokes: StrokeWithBox[] = []
	for (const shape of shapes) {
		const pageTransform = editor.getShapePageTransform(shape.id)
		const scaleX = shape.props.scaleX ?? 1
		const scaleY = shape.props.scaleY ?? 1
		for (const segment of shape.props.segments) {
			const decoded = b64Vecs.decodePoints(segment.path)
			if (decoded.length === 0) continue
			let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
			const points: QDPointLike[] = []
			for (const p of decoded) {
				const local = { x: p.x * scaleX, y: p.y * scaleY }
				const page = pageTransform.applyToPoint(local)
				points.push(new Point(page.x, page.y, 1))
				minX = Math.min(minX, page.x)
				minY = Math.min(minY, page.y)
				maxX = Math.max(maxX, page.x)
				maxY = Math.max(maxY, page.y)
			}
			if (points.length < 2) continue
			strokes.push({
				points,
				bbox: { minX, minY, maxX, maxY },
			})
		}
	}
	return strokes
}

/** Minimum horizontal gap (page px) to treat a stroke as starting a new character (e.g. "l" then ","). */
const CHAR_GAP_THRESHOLD_PX = 2 
/** Max distance (page px) for a stroke to "touch" the cluster hull (same character, e.g. "i" dot and stem). */
const TOUCH_THRESHOLD_PX = 2

type XY = { x: number; y: number }

/** Graham scan: convex hull of points, CCW order. */
function convexHull(points: XY[]): XY[] {
	if (points.length < 3) return [...points]
	const pts = [...points]
	const cmp = (a: XY, b: XY) => a.x !== b.x ? a.x - b.x : a.y - b.y
	pts.sort(cmp)
	const cross = (o: XY, a: XY, b: XY) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
	const lower: XY[] = []
	for (const p of pts) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0)
			lower.pop()
		lower.push(p)
	}
	const upper: XY[] = []
	for (let i = pts.length - 1; i >= 0; i--) {
		const p = pts[i]
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0)
			upper.pop()
		upper.push(p)
	}
	lower.pop()
	upper.pop()
	return lower.concat(upper)
}

/** Squared distance from point p to segment ab. */
function pointToSegmentSq(p: XY, a: XY, b: XY): number {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const lenSq = dx * dx + dy * dy
	if (lenSq === 0) {
		const qx = p.x - a.x
		const qy = p.y - a.y
		return qx * qx + qy * qy
	}
	let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq
	t = Math.max(0, Math.min(1, t))
	const proj = { x: a.x + t * dx, y: a.y + t * dy }
	const qx = p.x - proj.x
	const qy = p.y - proj.y
	return qx * qx + qy * qy
}

/** Min distance from point p to convex polygon (or to a single point / segment if hull is degenerate). */
function pointToPolygonDistance(p: XY, hull: XY[]): number {
	if (hull.length === 0) return Infinity
	if (hull.length === 1) {
		const dx = p.x - hull[0].x
		const dy = p.y - hull[0].y
		return Math.sqrt(dx * dx + dy * dy)
	}
	let minSq = Infinity
	for (let i = 0; i < hull.length; i++) {
		const a = hull[i]
		const b = hull[(i + 1) % hull.length]
		minSq = Math.min(minSq, pointToSegmentSq(p, a, b))
	}
	return Math.sqrt(minSq)
}

/** True if any point of stroke is within threshold of the cluster's convex hull. */
function strokeTouchesHull(stroke: StrokeWithBox, hull: XY[], threshold: number): boolean {
	for (const pt of stroke.points) {
		const d = pointToPolygonDistance({ x: pt.X, y: pt.Y }, hull)
		if (d <= threshold) return true
	}
	return false
}

function mergeBox(a: StrokeBox, b: StrokeBox): StrokeBox {
	return {
		minX: Math.min(a.minX, b.minX),
		minY: Math.min(a.minY, b.minY),
		maxX: Math.max(a.maxX, b.maxX),
		maxY: Math.max(a.maxY, b.maxY),
	}
}

/** Collect all points from strokes at given indices, as {x,y}. */
function clusterPoints(strokes: StrokeWithBox[], indices: number[]): XY[] {
	const out: XY[] = []
	for (const i of indices) {
		for (const p of strokes[i].points) out.push({ x: p.X, y: p.Y })
	}
	return out
}

/** Segment strokes into character clusters: same character if touching hull (with leeway) or not clearly to the right. */
export function segmentStrokesIntoCharacters(strokes: StrokeWithBox[]): number[][] {
	if (strokes.length === 0) return []
	// sort by center X (left-to-right)
	const withIndex = strokes.map((s, i) => ({ i, cx: (s.bbox.minX + s.bbox.maxX) / 2 }))
	withIndex.sort((a, b) => a.cx - b.cx)
	const order = withIndex.map((x) => x.i)

	const clusters: number[][] = []
	let current: number[] = [order[0]]
	let clusterBox = { ...strokes[order[0]].bbox }

	for (let j = 1; j < order.length; j++) {
		const strokeIdx = order[j]
		const stroke = strokes[strokeIdx]
		const toTheRight = stroke.bbox.minX >= clusterBox.maxX + CHAR_GAP_THRESHOLD_PX
		const hull = convexHull(clusterPoints(strokes, current))
		const touches = strokeTouchesHull(stroke, hull, TOUCH_THRESHOLD_PX)
		if (!touches && toTheRight) {
			clusters.push(current)
			current = [strokeIdx]
			clusterBox = { ...stroke.bbox }
		} else {
			current.push(strokeIdx)
			clusterBox = mergeBox(clusterBox, stroke.bbox)
		}
	}
	clusters.push(current)
	return clusters
}

/** Frame-relative bbox for one character cluster (for visualization / fallback). */
export interface ClusterBoxFrame {
	minX: number
	minY: number
	maxX: number
	maxY: number
	/** Frame-relative convex hull points for hull-based visualization. */
	hullFrame?: { x: number; y: number }[]
	/** Recognized character label (for debug navigation). */
	char?: string
}

export interface WordRecognitionResult {
	/** Recognized word (concatenated character names). */
	name: string
	/** Per-character names. */
	chars: string[]
	/** Right edge of the word in page space (for boundary hint). */
	wordRightEdgePageX: number
	/** Frame-relative x where the next character should start (for overlay). */
	nextCharBoundaryFrameX: number | null
	/** Frame-relative bbox per character cluster (for stroke-cluster visualization). */
	clusterBboxesFrame: ClusterBoxFrame[]
}

/** Create trajectory recognizer (DTW on curvature), loading custom gestures from gestureStore. */
export function createTrajectoryRecognizer(): TrajectoryRecognizer {
	return new TrajectoryRecognizer()
}

/**
 * Relative margin for a recognizer's top-2: (dist2 - dist1) / dist2.
 * Larger = clearer win for the top choice. Comparable across recognizers (scale-invariant).
 */
function relativeMargin(top2: { Distance: number }[]): number {
	if (top2.length < 2 || top2[1].Distance <= 0) return 0
	return (top2[1].Distance - top2[0].Distance) / top2[1].Distance
}

/** Return rank 1 and the first match with a different Name (so margin is vs next distinct character, not duplicate template). */
function topTwoDistinct<T extends { Name: string; Distance: number }>(matches: T[]): T[] {
	if (matches.length === 0) return []
	const first = matches[0]
	const next = matches.find((m) => m.Name !== first.Name)
	return next != null ? [first, next] : [first]
}

/**
 * Fuse $Q (point cloud) and trajectory (DTW) results when they disagree.
 * Uses rank 1 and the next rank that is a _different_ character from each (so $Q's margin
 * is not inflated when multiple templates for the same character fill the top slots);
 * when both agree on the same label, use it; when they disagree, pick the recognizer
 * with the larger relative margin (clearer win).
 */
function fuseRecognizerResults(
	qTop: QDTopMatchLike[],
	trajTop: TrajectoryMatch[]
): string {
	const qName = qTop[0]?.Name
	const trajName = trajTop[0]?.Name
	const qNoMatch = !qName || qName === 'No match.'
	const trajNoMatch = !trajName || trajName === 'No match.'

	if (qNoMatch && trajNoMatch) return 'No match.'
	if (qNoMatch) return trajName!
	if (trajNoMatch) return qName!
	if (qName === trajName) return qName

	const qMargin = relativeMargin(topTwoDistinct(qTop))
	const trajMargin = relativeMargin(topTwoDistinct(trajTop))
	return qMargin >= trajMargin ? qName! : trajName!
}

/** Run q-dollar and trajectory recognizer on each character cluster; fuse results by relative margin when they disagree. */
export function recognizeWordInFrame(
	editor: Editor,
	frameId: TLShapeId,
	qdollarRecognizer: QDollarRecognizer,
	trajectoryRecognizer: TrajectoryRecognizer
): WordRecognitionResult | null {
	const strokes = getStrokesInFrameWithBboxes(editor, frameId)
	if (strokes.length === 0) return null

	const clusters = segmentStrokesIntoCharacters(strokes)
	const chars: string[] = []
	let wordRightEdgePageX = -Infinity
	const clusterBboxesFrame: ClusterBoxFrame[] = []
	const frameBounds = editor.getShapePageBounds(frameId)
	const frameX = frameBounds?.x ?? 0
	const frameY = frameBounds?.y ?? 0

	for (const indices of clusters) {
		const points: QDPointLike[] = []
		const pagePts: XY[] = []
		let strokeId = 1
		let clusterMinX = Infinity, clusterMinY = Infinity, clusterMaxX = -Infinity, clusterMaxY = -Infinity
		for (const i of indices) {
			const b = strokes[i].bbox
			clusterMinX = Math.min(clusterMinX, b.minX)
			clusterMinY = Math.min(clusterMinY, b.minY)
			clusterMaxX = Math.max(clusterMaxX, b.maxX)
			clusterMaxY = Math.max(clusterMaxY, b.maxY)
			for (const p of strokes[i].points) {
				points.push(new Point(p.X, p.Y, strokeId))
				pagePts.push({ x: p.X, y: p.Y })
			}
			strokeId++
		}
		const hull = convexHull(pagePts)
		const hullFrame = hull.length >= 3 ? hull.map((p) => ({ x: p.x - frameX, y: p.y - frameY })) : undefined
		if (points.length < 2) {
			clusterBboxesFrame.push({
				minX: clusterMinX - frameX,
				minY: clusterMinY - frameY,
				maxX: clusterMaxX - frameX,
				maxY: clusterMaxY - frameY,
				hullFrame,
			})
			continue
		}
		const trajPoints = points.map((p) => ({ x: p.X, y: p.Y, id: p.ID }))
		// Request enough candidates so we can take rank 1 + next distinct character (e.g. $Q can have multiple templates per character)
		const qTop = qdollarRecognizer.RecognizeTopK(points, 10)
		const trajTop = trajectoryRecognizer.RecognizeTopK(trajPoints, 10)
		const char = fuseRecognizerResults(qTop, trajTop)
		chars.push(char)
		for (const i of indices) {
			wordRightEdgePageX = Math.max(wordRightEdgePageX, strokes[i].bbox.maxX)
		}
		clusterBboxesFrame.push({
			minX: clusterMinX - frameX,
			minY: clusterMinY - frameY,
			maxX: clusterMaxX - frameX,
			maxY: clusterMaxY - frameY,
			hullFrame,
			char,
		})
	}

	if (chars.length === 0) return null

	const gap = CHAR_GAP_THRESHOLD_PX
	const nextCharBoundaryFrameX =
		frameBounds != null ? wordRightEdgePageX - frameBounds.x + gap : null

	return {
		name: chars.join(''),
		chars,
		wordRightEdgePageX,
		nextCharBoundaryFrameX,
		clusterBboxesFrame,
	}
}

/** Extract stroke points for a specific character cluster (for passing to GestureDebug). */
export function getClusterPointsForDebug(
	editor: Editor,
	frameId: TLShapeId,
	clusterIndex: number
): { x: number; y: number; id: number }[] | null {
	const strokes = getStrokesInFrameWithBboxes(editor, frameId)
	if (strokes.length === 0) return null
	const clusters = segmentStrokesIntoCharacters(strokes)
	const indices = clusters[clusterIndex]
	if (!indices) return null
	const out: { x: number; y: number; id: number }[] = []
	let strokeId = 1
	for (const i of indices) {
		for (const p of strokes[i].points) {
			out.push({ x: p.X, y: p.Y, id: strokeId })
		}
		strokeId++
	}
	return out.length >= 2 ? out : null
}

/** Run q-dollar recognition on the frame's draw/highlight contents. Returns null if no drawable content. */
export function recognizeInFrame(editor: Editor, frameId: TLShapeId, recognizer: QDollarRecognizer): QDResultLike | null {
	const shapes = getDrawShapesInFrame(editor, frameId)
	if (shapes.length === 0) return null
	const qpoints = drawShapesToQDollarPoints(editor, shapes)
	if (qpoints.length < 2) return null
	return recognizer.Recognize(qpoints)
}

/** Create a shared recognizer instance, loading custom gestures from gestureStore. */
export function createRecognizer(): QDollarRecognizer {
	const recognizer = new QDollarRecognizer()
	const samples = getCustomGestureSamples()
	for (const { name, points } of samples) {
		const qpoints = points.map((p) => new Point(p.x, p.y, p.id))
		recognizer.AddGesture(name, qpoints)
	}
	return recognizer
}

/** Run recognition and return top-K matches plus normalized/template points for debugging 3/5 and 6/0 confusion. */
export function recognizeDebug(
	points: { x: number; y: number; id: number }[],
	topK = 10
): {
	topMatches: QDTopMatchLike[]
	/** Trajectory (DTW on curvature) top matches—tracks turns and swirl direction. */
	trajectoryMatches: TrajectoryMatch[]
	normalizedInput: QDPointLike[]
	template3: QDPointLike[] | null
	template5: QDPointLike[] | null
	template6: QDPointLike[] | null
	template0: QDPointLike[] | null
	/** Get normalized points for any template by name (e.g. for overlay comparison). */
	getTemplatePoints: (name: string) => QDPointLike[] | null
} {
	const recognizer = createRecognizer()
	const trajectoryRecognizer = new TrajectoryRecognizer()
	const qpoints = points.map((p) => new Point(p.x, p.y, p.id))
	if (qpoints.length < 2) {
		return {
			topMatches: [],
			trajectoryMatches: [],
			normalizedInput: [],
			template3: null,
			template5: null,
			template6: null,
			template0: null,
			getTemplatePoints: () => null,
		}
	}
	return {
		topMatches: recognizer.RecognizeTopK(qpoints, topK),
		trajectoryMatches: trajectoryRecognizer.RecognizeTopK(points, topK),
		normalizedInput: recognizer.GetNormalizedInputPoints(qpoints),
		template3: recognizer.GetTemplatePoints('3'),
		template5: recognizer.GetTemplatePoints('5'),
		template6: recognizer.GetTemplatePoints('6'),
		template0: recognizer.GetTemplatePoints('0'),
		getTemplatePoints: (name: string) => recognizer.GetTemplatePoints(name),
	}
}

/** SessionStorage key for passing lens cluster data to GestureDebug. */
export const GESTURE_DEBUG_FROM_LENS_KEY = 'spread-gesture-debug-from-lens'

/** Return all frame shape IDs on the current page that have lens meta (run q-recognizer). */
export function getLensFrameIds(editor: Editor): TLShapeId[] {
	const pageId = editor.getCurrentPageId()
	const childIds = editor.getSortedChildIdsForParent(pageId)
	const out: TLShapeId[] = []
	for (const id of childIds) {
		const shape = editor.getShape(id)
		if (shape?.type === 'frame' && (shape.meta as Record<string, unknown>)?.[LENS_META]) {
			out.push(id)
		}
	}
	return out
}
