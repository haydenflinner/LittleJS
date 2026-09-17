/**
 * Debug visualization for q-dollar and DTW confusion between custom gestures (3/5, 6/0).
 * Draw a stroke, see top-K matches and side-by-side normalized shapes.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { GESTURE_DEBUG_FROM_LENS_KEY, recognizeDebug } from '../qdollarBridge'
import type { QDPointLike } from '../qdollar.js'
import type { StoredPoint } from '../gestureStore'

const CANVAS_W = 320
const CANVAS_H = 200
const NORM_VIEW_SIZE = 120

function DrawingCanvas({
	pointsRef,
	onRecognize,
}: {
	pointsRef: React.RefObject<HTMLCanvasElement | null>
	onRecognize: (points: StoredPoint[]) => void
}) {
	const isDrawingRef = useRef(false)
	const strokeIdRef = useRef(1)
	const currentPointsRef = useRef<StoredPoint[]>([])

	const getCanvasCoords = useCallback(
		(e: React.PointerEvent) => {
			const canvas = pointsRef.current
			if (!canvas) return null
			const rect = canvas.getBoundingClientRect()
			const scaleX = canvas.width / rect.width
			const scaleY = canvas.height / rect.height
			return {
				x: (e.clientX - rect.left) * scaleX,
				y: (e.clientY - rect.top) * scaleY,
			}
		},
		[pointsRef]
	)

	const drawPoint = useCallback((ctx: CanvasRenderingContext2D, x: number, y: number) => {
		ctx.beginPath()
		ctx.arc(x, y, 3, 0, Math.PI * 2)
		ctx.fill()
	}, [])

	const handlePointerDown = useCallback(
		(e: React.PointerEvent) => {
			e.preventDefault()
			const canvas = pointsRef.current
			if (!canvas) return
			canvas.setPointerCapture(e.pointerId)
			const coords = getCanvasCoords(e)
			if (coords) {
				isDrawingRef.current = true
				currentPointsRef.current.push({
					x: coords.x,
					y: coords.y,
					id: strokeIdRef.current,
				})
				const ctx = canvas.getContext('2d')
				if (ctx) drawPoint(ctx, coords.x, coords.y)
			}
		},
		[pointsRef, getCanvasCoords, drawPoint]
	)

	const handlePointerMove = useCallback(
		(e: React.PointerEvent) => {
			if (!isDrawingRef.current) return
			const coords = getCanvasCoords(e)
			if (coords) {
				const pts = currentPointsRef.current
				const last = pts[pts.length - 1]
				if (
					last &&
					last.id === strokeIdRef.current &&
					(last.x !== coords.x || last.y !== coords.y)
				) {
					pts.push({ x: coords.x, y: coords.y, id: strokeIdRef.current })
					const canvas = pointsRef.current
					if (canvas) {
						const ctx = canvas.getContext('2d')
						if (ctx) drawPoint(ctx, coords.x, coords.y)
					}
				}
			}
		},
		[getCanvasCoords, drawPoint, pointsRef]
	)

	const handlePointerUp = useCallback(
		(e: React.PointerEvent) => {
			const canvas = pointsRef.current
			if (canvas) canvas.releasePointerCapture(e.pointerId)
			if (isDrawingRef.current) {
				strokeIdRef.current++
				isDrawingRef.current = false
			}
		},
		[pointsRef]
	)

	const clear = useCallback(() => {
		currentPointsRef.current = []
		strokeIdRef.current = 1
		const canvas = pointsRef.current
		if (canvas) {
			const ctx = canvas.getContext('2d')
			if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
		}
	}, [pointsRef])

	const recognize = useCallback(() => {
		const pts = currentPointsRef.current
		if (pts.length >= 2) onRecognize([...pts])
	}, [onRecognize])

	return (
		<div className="GestureDebug-canvasWrapper">
			<canvas
				ref={pointsRef}
				width={CANVAS_W}
				height={CANVAS_H}
				className="GestureDebug-canvas"
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
				onPointerLeave={handlePointerUp}
			/>
			<div className="GestureDebug-canvasActions">
				<button type="button" onClick={clear} className="GestureDebug-btn">
					Clear
				</button>
				<button type="button" onClick={recognize} className="GestureDebug-btn GestureDebug-btnPrimary">
					Recognize
				</button>
			</div>
		</div>
	)
}

/** Bounds of points in normalized space (X, Y). */
function bounds(pts: QDPointLike[]): { minX: number; minY: number; maxX: number; maxY: number } {
	if (pts.length === 0)
		return { minX: 0, minY: 0, maxX: 1, maxY: 1 }
	let minX = pts[0].X
	let minY = pts[0].Y
	let maxX = pts[0].X
	let maxY = pts[0].Y
	for (let i = 1; i < pts.length; i++) {
		minX = Math.min(minX, pts[i].X)
		minY = Math.min(minY, pts[i].Y)
		maxX = Math.max(maxX, pts[i].X)
		maxY = Math.max(maxY, pts[i].Y)
	}
	return { minX, minY, maxX, maxY }
}

/** Pad bounds by a fraction so shape isn't clipped. */
function padBounds(
	b: { minX: number; minY: number; maxX: number; maxY: number },
	pad: number
) {
	const w = Math.max(b.maxX - b.minX, 0.2)
	const h = Math.max(b.maxY - b.minY, 0.2)
	return {
		minX: b.minX - w * pad,
		minY: b.minY - h * pad,
		maxX: b.maxX + w * pad,
		maxY: b.maxY + h * pad,
	}
}

/** Build path string for points using a precomputed transform (same transform for overlay of two clouds). */
function pathFromPointsWithTransform(
	pts: QDPointLike[],
	viewSize: number,
	sharedBounds: { minX: number; minY: number; maxX: number; maxY: number }
): string {
	if (pts.length === 0) return ''
	const rangeX = sharedBounds.maxX - sharedBounds.minX || 1
	const rangeY = sharedBounds.maxY - sharedBounds.minY || 1
	const scale = (viewSize * 0.7) / Math.max(rangeX, rangeY)
	const ox = (viewSize / 2) - (sharedBounds.minX + rangeX / 2) * scale
	const oy = (viewSize / 2) - (sharedBounds.minY + rangeY / 2) * scale
	const toV = (x: number, y: number) => ({
		vx: x * scale + ox,
		vy: y * scale + oy,
	})
	const segments: string[] = []
	let seg: string[] = []
	for (let i = 0; i < pts.length; i++) {
		const { vx, vy } = toV(pts[i].X, pts[i].Y)
		if (seg.length === 0) seg.push(`M ${vx} ${vy}`)
		else seg.push(`L ${vx} ${vy}`)
		if (i + 1 < pts.length && pts[i + 1].ID !== pts[i].ID) {
			segments.push(seg.join(' '))
			seg = []
		}
	}
	if (seg.length) segments.push(seg.join(' '))
	return segments.join(' ')
}

/** SVG path for a sequence of points (normalized coords → view coordinates). */
function pathFromPoints(
	pts: QDPointLike[],
	viewSize: number,
	padding = 0.15
): string {
	if (pts.length === 0) return ''
	const b = padBounds(bounds(pts), padding)
	return pathFromPointsWithTransform(pts, viewSize, b)
}

const OVERLAY_VIEW_SIZE = 220

/** Overlay: draw input cloud and selected template cloud in the same normalized space for comparison. */
function OverlayView({
	inputPoints,
	templatePoints,
	templateName,
}: {
	inputPoints: QDPointLike[]
	templatePoints: QDPointLike[]
	templateName: string
}) {
	if (inputPoints.length < 2 && templatePoints.length < 2) return null
	const b1 = bounds(inputPoints)
	const b2 = bounds(templatePoints)
	const combined = {
		minX: Math.min(b1.minX, b2.minX),
		minY: Math.min(b1.minY, b2.minY),
		maxX: Math.max(b1.maxX, b2.maxX),
		maxY: Math.max(b1.maxY, b2.maxY),
	}
	const padded = padBounds(combined, 0.2)
	const inputPath = pathFromPointsWithTransform(inputPoints, OVERLAY_VIEW_SIZE, padded)
	const templatePath = pathFromPointsWithTransform(templatePoints, OVERLAY_VIEW_SIZE, padded)
	return (
		<div className="GestureDebug-overlay">
			<div className="GestureDebug-overlayTitle">
				Your cloud vs template “{templateName}” (same normalized space)
			</div>
			<div className="GestureDebug-overlaySvgWrap">
				<svg
					className="GestureDebug-overlaySvg"
					viewBox={`0 0 ${OVERLAY_VIEW_SIZE} ${OVERLAY_VIEW_SIZE}`}
					width={OVERLAY_VIEW_SIZE}
					height={OVERLAY_VIEW_SIZE}
				>
					{/* Template first (underneath), then input on top */}
					<path
						fill="none"
						stroke="var(--overlay-template)"
						strokeWidth={2.5}
						strokeLinecap="round"
						strokeLinejoin="round"
						strokeDasharray="6 4"
						d={templatePath}
					/>
					<path
						fill="none"
						stroke="var(--overlay-input)"
						strokeWidth={2}
						strokeLinecap="round"
						strokeLinejoin="round"
						d={inputPath}
					/>
				</svg>
			</div>
			<div className="GestureDebug-overlayLegend">
				<span className="GestureDebug-overlayLegendItem GestureDebug-overlayLegendInput">Your stroke</span>
				<span className="GestureDebug-overlayLegendItem GestureDebug-overlayLegendTemplate">Template “{templateName}” (dashed)</span>
			</div>
		</div>
	)
}

function NormalizedShapeView({
	points,
	label,
	highlight,
}: {
	points: QDPointLike[]
	label: string
	highlight?: boolean
}) {
	if (points.length < 2) {
		return (
			<div className="GestureDebug-normView">
				<div className="GestureDebug-normViewLabel">{label}</div>
				<div className="GestureDebug-normViewEmpty">(no points)</div>
			</div>
		)
	}
	const path = pathFromPoints(points, NORM_VIEW_SIZE)
	return (
		<div className={`GestureDebug-normView ${highlight ? 'GestureDebug-normViewHighlight' : ''}`}>
			<div className="GestureDebug-normViewLabel">{label}</div>
			<svg
				className="GestureDebug-normSvg"
				viewBox={`0 0 ${NORM_VIEW_SIZE} ${NORM_VIEW_SIZE}`}
				width={NORM_VIEW_SIZE}
				height={NORM_VIEW_SIZE}
			>
				<path
					fill="none"
					stroke="currentColor"
					strokeWidth={2}
					strokeLinecap="round"
					strokeLinejoin="round"
					d={path}
				/>
			</svg>
		</div>
	)
}

export function GestureDebug() {
	const [searchParams] = useSearchParams()
	const symbolFromLens = searchParams.get('symbol')
	const canvasRef = useRef<HTMLCanvasElement | null>(null)
	const handleRecognizeRef = useRef<((points: StoredPoint[]) => void) | null>(null)
	const [debug, setDebug] = useState<{
		topMatches: { Name: string; Score: number; Distance: number }[]
		trajectoryMatches: { Name: string; Score: number; Distance: number }[]
		normalizedInput: QDPointLike[]
		template3: QDPointLike[] | null
		template5: QDPointLike[] | null
		template6: QDPointLike[] | null
		template0: QDPointLike[] | null
		getTemplatePoints: (name: string) => QDPointLike[] | null
	} | null>(null)
	const [selectedMatchName, setSelectedMatchName] = useState<string | null>(null)
	const [lensStrokeLoaded, setLensStrokeLoaded] = useState(false)

	const handleRecognize = useCallback((points: StoredPoint[]) => {
		const result = recognizeDebug(points, 10)
		setDebug({
			topMatches: result.topMatches,
			trajectoryMatches: result.trajectoryMatches,
			normalizedInput: result.normalizedInput,
			template3: result.template3,
			template5: result.template5,
			template6: result.template6,
			template0: result.template0,
			getTemplatePoints: result.getTemplatePoints,
		})
		setSelectedMatchName(null)
	}, [])

	handleRecognizeRef.current = handleRecognize

	useEffect(() => {
		const raw = sessionStorage.getItem(GESTURE_DEBUG_FROM_LENS_KEY)
		if (!raw) return
		sessionStorage.removeItem(GESTURE_DEBUG_FROM_LENS_KEY)
		try {
			const data = JSON.parse(raw) as { symbol?: string; points?: StoredPoint[] }
			if (data?.symbol && Array.isArray(data.points) && data.points.length >= 2) {
				handleRecognizeRef.current?.(data.points)
				setLensStrokeLoaded(true)
			}
		} catch {
			// ignore parse errors
		}
	}, [])

	const has3 = debug?.template3 != null && debug.template3.length >= 2
	const has5 = debug?.template5 != null && debug.template5.length >= 2
	const has6 = debug?.template6 != null && debug.template6.length >= 2
	const has0 = debug?.template0 != null && debug.template0.length >= 2
	const isConfusionPair = (name: string) =>
		name === '3' || name === '5' || name === '6' || name === '0'

	return (
		<div className="GestureDebug">
			<header className="GestureDebug-header">
				<Link to="/gestures" className="GestureDebug-back">
					← Back to gestures
				</Link>
				<h1 className="GestureDebug-title">3/5 & 6/0 confusion debug</h1>
			</header>

			<div className="GestureDebug-content">
				{symbolFromLens != null && (
					<div className="GestureDebug-lensBanner">
						{lensStrokeLoaded
							? `Loaded stroke from lens for symbol "${symbolFromLens}" — compare with templates below.`
							: `Comparing symbol "${symbolFromLens}" — draw below to see overlay vs template.`}
					</div>
				)}
				<section className="GestureDebug-section">
					<p className="GestureDebug-hint">
						Draw a single character (e.g. 3, 5, 6, or 0), then click Recognize. You’ll see top matches and
						normalized shapes so you can compare why q-dollar or DTW might confuse them.
					</p>
					<div className="GestureDebug-normalizeNote">
						<strong>Why 5 can match 3 in $Q:</strong> q-dollar normalizes by the <em>max</em> dimension (width or height).
						So aspect ratio is discarded: a tall 5 gets squeezed horizontally and can look like a 3 in
						normalized space. That’s by design in $Q, not a bug—but it makes 3 and 5 easier to confuse.
					</div>
					<div className="GestureDebug-normalizeNote">
						<strong>6 vs 0 (DTW):</strong> both are closed loops. DTW uses curvature sequences—if your 6 has
						a similar turn pattern to 0, they can confuse the trajectory recognizer. Compare overlay and
						curvature/turn direction.
					</div>
					<DrawingCanvas pointsRef={canvasRef} onRecognize={handleRecognize} />
				</section>

				{debug != null && (
					<section className="GestureDebug-results">
						<h2 className="GestureDebug-resultsTitle">$Q (point cloud) top matches</h2>
						<p className="GestureDebug-hintSmall">
							Click a row to overlay your normalized cloud with that template and compare alignment.
						</p>
						<table className="GestureDebug-table">
							<thead>
								<tr>
									<th>Rank</th>
									<th>Name</th>
									<th>Score</th>
									<th>Distance</th>
								</tr>
							</thead>
							<tbody>
								{debug.topMatches.map((m, i) => {
									const isSelected = selectedMatchName === m.Name
									return (
										<tr
											key={`${m.Name}-${i}`}
											className={`${isConfusionPair(m.Name) ? 'GestureDebug-tableRowHighlight' : ''} ${isSelected ? 'GestureDebug-tableRowSelected' : ''}`}
											onClick={() => setSelectedMatchName(isSelected ? null : m.Name)}
											role="button"
											tabIndex={0}
											onKeyDown={(e) => {
												if (e.key === 'Enter' || e.key === ' ') {
													e.preventDefault()
													setSelectedMatchName(isSelected ? null : m.Name)
												}
											}}
											aria-pressed={isSelected}
										>
											<td>{i + 1}</td>
											<td><strong>{m.Name}</strong></td>
											<td>{m.Score.toFixed(4)}</td>
											<td>{m.Distance.toFixed(2)}</td>
										</tr>
									)
								})}
							</tbody>
						</table>
						{debug.topMatches.length === 0 && (
							<p className="GestureDebug-empty">Draw at least 2 points, then Recognize.</p>
						)}

						<h2 className="GestureDebug-resultsTitle">Trajectory (DTW on curvature) top matches</h2>
						<p className="GestureDebug-hintSmall">
							Turn-sequence based: tracks direction of swirls. Won't be fooled by shape closure alone.
						</p>
						<table className="GestureDebug-table">
							<thead>
								<tr>
									<th>Rank</th>
									<th>Name</th>
									<th>Score</th>
									<th>Distance</th>
								</tr>
							</thead>
							<tbody>
								{debug.trajectoryMatches.map((m, i) => {
									return (
										<tr
											key={`traj-${m.Name}-${i}`}
											className={isConfusionPair(m.Name) ? 'GestureDebug-tableRowHighlight' : ''}
										>
											<td>{i + 1}</td>
											<td><strong>{m.Name}</strong></td>
											<td>{m.Score.toFixed(4)}</td>
											<td>{m.Distance.toFixed(2)}</td>
										</tr>
									)
								})}
							</tbody>
						</table>
						{debug.trajectoryMatches.length === 0 && debug.topMatches.length > 0 && (
							<p className="GestureDebug-empty">No custom templates trained. Add “3” and “5” samples in the Gestures page.</p>
						)}

						{selectedMatchName != null && debug.getTemplatePoints && (() => {
							const templatePts = debug.getTemplatePoints(selectedMatchName)
							if (templatePts == null || templatePts.length < 2) return null
							return (
								<OverlayView
									inputPoints={debug.normalizedInput}
									templatePoints={templatePts}
									templateName={selectedMatchName}
								/>
							)
						})()}

						<h2 className="GestureDebug-resultsTitle">Normalized shape comparison</h2>
						<p className="GestureDebug-hintSmall">
							Same scale/origin as q-dollar uses. When “3” and “5” templates look similar here,
							small strokes can flip the winner.
						</p>
						<div className="GestureDebug-normRow">
							<NormalizedShapeView
								points={debug.normalizedInput}
								label="Your stroke (normalized)"
							/>
							{has3 ? (
								<NormalizedShapeView
									points={debug.template3!}
									label="Template “3”"
									highlight={debug.topMatches[0]?.Name === '3'}
								/>
							) : (
								<div className="GestureDebug-normView">
									<div className="GestureDebug-normViewLabel">Template “3”</div>
									<div className="GestureDebug-normViewEmpty">No “3” trained</div>
								</div>
							)}
							{has5 ? (
								<NormalizedShapeView
									points={debug.template5!}
									label="Template “5”"
									highlight={debug.topMatches[0]?.Name === '5'}
								/>
							) : (
								<div className="GestureDebug-normView">
									<div className="GestureDebug-normViewLabel">Template “5”</div>
									<div className="GestureDebug-normViewEmpty">No “5” trained</div>
								</div>
							)}
							{has6 ? (
								<NormalizedShapeView
									points={debug.template6!}
									label={'Template "6"'}
									highlight={debug.topMatches[0]?.Name === '6' || debug.trajectoryMatches[0]?.Name === '6'}
								/>
							) : (
								<div className="GestureDebug-normView">
									<div className="GestureDebug-normViewLabel">Template "6"</div>
									<div className="GestureDebug-normViewEmpty">No "6" trained</div>
								</div>
							)}
							{has0 ? (
								<NormalizedShapeView
									points={debug.template0!}
									label={'Template "0"'}
									highlight={debug.topMatches[0]?.Name === '0' || debug.trajectoryMatches[0]?.Name === '0'}
								/>
							) : (
								<div className="GestureDebug-normView">
									<div className="GestureDebug-normViewLabel">Template "0"</div>
									<div className="GestureDebug-normViewEmpty">No "0" trained</div>
								</div>
							)}
						</div>
					</section>
				)}
			</div>
		</div>
	)
}
