/**
 * Renders a subtle vertical "next character" boundary inside lens frames,
 * and visualizes which strokes are grouped into each character cluster during recognition.
 */

import { Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import { useValue } from '@tldraw/state-react'
import { useEditor } from 'tldraw'
import type { ClusterBoxFrame } from './qdollarBridge'
import {
	getClusterPointsForDebug,
	getLensFrameIds,
	GESTURE_DEBUG_FROM_LENS_KEY,
	LENS_CLUSTER_BBOXES,
	LENS_NEXT_CHAR_BOUNDARY,
} from './qdollarBridge'

/** Distinct colors per cluster so you can see "these strokes = one character". */
const CLUSTER_COLORS = [
	'rgba(100, 150, 255, 0.2)',   // blue
	'rgba(120, 220, 120, 0.25)',  // green
	'rgba(255, 180, 100, 0.25)',  // orange
	'rgba(220, 120, 220, 0.2)',   // purple
	'rgba(255, 200, 100, 0.25)',  // yellow
]

function clusterColor(index: number): string {
	return CLUSTER_COLORS[index % CLUSTER_COLORS.length]
}

export function LensBoundaryOverlay() {
	const editor = useEditor()
	const navigate = useNavigate()

	const items = useValue(
		'lens boundaries and clusters',
		() => {
			const lensIds = getLensFrameIds(editor)
			const out: {
				frameId: string
				boundary: { x: number; y: number; h: number } | null
				clusters: { box: ClusterBoxFrame; frameX: number; frameY: number }[]
				frameX: number
				frameY: number
				frameW: number
				frameH: number
			}[] = []
			for (const frameId of lensIds) {
				const shape = editor.getShape(frameId)
				const meta = (shape?.meta ?? {}) as Record<string, unknown>
				const bounds = editor.getShapePageBounds(frameId)
				if (!bounds) continue
				const boundary = meta[LENS_NEXT_CHAR_BOUNDARY] as number | undefined
				const rawClusters = meta[LENS_CLUSTER_BBOXES] as ClusterBoxFrame[] | undefined
				const clusters = Array.isArray(rawClusters)
					? rawClusters.map((box) => ({
							box,
							frameX: bounds.x,
							frameY: bounds.y,
						}))
					: []
				out.push({
					frameId,
					boundary:
						boundary != null && typeof boundary === 'number'
							? { x: bounds.x + boundary, y: bounds.y, h: bounds.h }
							: null,
					clusters,
					frameX: bounds.x,
					frameY: bounds.y,
					frameW: bounds.w,
					frameH: bounds.h,
				})
			}
			return out
		},
		[editor]
	)

	if (items.length === 0) return null

	return (
		<>
			{items.map(({ frameId, boundary, clusters, frameX, frameY, frameW, frameH }) => (
				<Fragment key={frameId}>
					{/* Character cluster hulls: each region = one recognized character (convex hull matches segment logic) */}
					<svg
						className="lens-cluster-svg"
						style={{
							position: 'absolute',
							left: frameX,
							top: frameY,
							width: frameW,
							height: frameH,
							overflow: 'visible',
							pointerEvents: 'none',
						}}
						aria-hidden
					>
						{clusters.map(({ box }, idx) => {
							const hull = box.hullFrame
							if (hull && hull.length >= 3) {
								// points in frame-relative coords (SVG is positioned at frame origin)
								const pointsStr = hull.map((p) => `${p.x},${p.y}`).join(' ')
								const polygon = (
									<polygon
										className="lens-cluster-hull"
										points={pointsStr}
										fill={clusterColor(idx)}
										stroke="rgba(0,0,0,0.15)"
										strokeWidth={2}
									/>
								)
								return box.char != null ? (
									<a
										key={`${frameId}-cluster-${idx}`}
										href={`/gestures/debug?symbol=${encodeURIComponent(box.char)}`}
										className="lens-cluster-debug-link"
										style={{ cursor: 'pointer', pointerEvents: 'auto' }}
										onPointerDown={(e) => editor.markEventAsHandled(e)}
										onPointerUp={(e) => editor.markEventAsHandled(e)}
										onClick={(e) => {
											e.stopPropagation()
											e.preventDefault()
											const points = getClusterPointsForDebug(editor, frameId as import('@tldraw/editor').TLShapeId, idx)
											if (points) {
												sessionStorage.setItem(
													GESTURE_DEBUG_FROM_LENS_KEY,
													JSON.stringify({ symbol: box.char!, points })
												)
											}
											navigate(`/gestures/debug?symbol=${encodeURIComponent(box.char!)}`)
										}}
										title={`Debug "${box.char}" in 3 vs 5 view`}
										aria-label={`Debug character ${box.char} in 3 vs 5 view`}
									>
										{polygon}
									</a>
								) : (
									<Fragment key={`${frameId}-cluster-${idx}`}>{polygon}</Fragment>
								)
							}
							return null
						})}
					</svg>
					{/* fallback bbox for degenerate clusters (1–2 points) */}
					{clusters.map(({ box, frameX, frameY }, idx) => {
						const hull = box.hullFrame
						if (hull && hull.length >= 3) return null
						const boxStyle: React.CSSProperties = {
							position: 'absolute',
							left: frameX + box.minX,
							top: frameY + box.minY,
							width: Math.max(1, box.maxX - box.minX),
							height: Math.max(1, box.maxY - box.minY),
							pointerEvents: box.char != null ? 'auto' : 'none',
							background: clusterColor(idx),
							border: '2px solid rgba(0,0,0,0.15)',
							borderRadius: 4,
							boxSizing: 'border-box',
							cursor: box.char != null ? 'pointer' : undefined,
						}
						return box.char != null ? (
							<span
								key={`${frameId}-cluster-${idx}`}
								role="link"
								tabIndex={0}
								className="lens-cluster-box lens-cluster-debug-link"
								style={boxStyle}
								title={`Debug "${box.char}" in 3 vs 5 view`}
								aria-label={`Debug character ${box.char} in 3 vs 5 view`}
								onPointerDown={(e) => editor.markEventAsHandled(e)}
								onPointerUp={(e) => editor.markEventAsHandled(e)}
								onClick={(e) => {
									e.stopPropagation()
									e.preventDefault()
									const points = getClusterPointsForDebug(editor, frameId as import('@tldraw/editor').TLShapeId, idx)
									if (points) {
										sessionStorage.setItem(
											GESTURE_DEBUG_FROM_LENS_KEY,
											JSON.stringify({ symbol: box.char!, points })
										)
									}
									navigate(`/gestures/debug?symbol=${encodeURIComponent(box.char!)}`)
								}}
								onKeyDown={(e) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault()
										const points = getClusterPointsForDebug(editor, frameId as import('@tldraw/editor').TLShapeId, idx)
										if (points) {
											sessionStorage.setItem(
												GESTURE_DEBUG_FROM_LENS_KEY,
												JSON.stringify({ symbol: box.char!, points })
											)
										}
										navigate(`/gestures/debug?symbol=${encodeURIComponent(box.char!)}`)
									}
								}}
							/>
						) : (
							<div
								key={`${frameId}-cluster-${idx}`}
								className="lens-cluster-box"
								style={boxStyle}
								aria-hidden
							/>
						)
					})}
					{/* Next-character vertical guide */}
					{boundary != null && (
						<div
							className="lens-next-char-boundary"
							style={{
								position: 'absolute',
								left: boundary.x,
								top: boundary.y,
								width: 2,
								height: boundary.h,
								pointerEvents: 'none',
								background: 'rgba(100, 150, 255, 0.35)',
								borderRadius: 1,
							}}
							aria-hidden
						/>
					)}
				</Fragment>
			))}
		</>
	)
}
