import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
	addGesture,
	deleteGesture,
	getGestureSummary,
	type StoredPoint,
} from '../gestureStore'

const BUILT_IN_NAMES = [
	'T',
	'N',
	'D',
	'P',
	'X',
	'H',
	'I',
	'exclamation',
	'line',
	'five-point star',
	'null',
	'arrowhead',
	'pitchfork',
	'six-point star',
	'asterisk',
	'half-note',
]

function DrawingCanvas({
	pointsRef,
	onComplete,
}: {
	pointsRef: React.RefObject<HTMLCanvasElement | null>
	onComplete: (points: StoredPoint[]) => void
}) {
	const isDrawingRef = useRef(false)
	const strokeIdRef = useRef(1)
	const currentPointsRef = useRef<StoredPoint[]>([])

	const getCanvasCoords = useCallback((e: React.PointerEvent) => {
		const canvas = pointsRef.current
		if (!canvas) return null
		const rect = canvas.getBoundingClientRect()
		const scaleX = canvas.width / rect.width
		const scaleY = canvas.height / rect.height
		return {
			x: (e.clientX - rect.left) * scaleX,
			y: (e.clientY - rect.top) * scaleY,
		}
	}, [pointsRef])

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
				currentPointsRef.current.push({ x: coords.x, y: coords.y, id: strokeIdRef.current })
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
				if (last && last.id === strokeIdRef.current && (last.x !== coords.x || last.y !== coords.y)) {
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

	const submit = useCallback(() => {
		const pts = currentPointsRef.current
		if (pts.length >= 2) onComplete([...pts])
		clear()
	}, [onComplete, clear])

	return (
		<div className="Gestures-canvasWrapper">
			<canvas
				ref={pointsRef}
				width={320}
				height={200}
				className="Gestures-canvas"
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
				onPointerLeave={handlePointerUp}
			/>
			<div className="Gestures-canvasActions">
				<button type="button" onClick={clear} className="Gestures-btn">
					Clear
				</button>
				<button type="button" onClick={submit} className="Gestures-btn Gestures-btnPrimary">
					Save sample
				</button>
			</div>
		</div>
	)
}

export function Gestures() {
	const [selectedGesture, setSelectedGesture] = useState<string | null>(null)
	const [newGestureName, setNewGestureName] = useState('')
	const [gestures, setGestures] = useState(() => getGestureSummary())
	const [message, setMessage] = useState<string | null>(null)
	const canvasRef = useRef<HTMLCanvasElement | null>(null)

	const showMessage = useCallback((msg: string) => {
		setMessage(msg)
		setTimeout(() => setMessage(null), 3000)
	}, [])

	const refreshGestures = useCallback(() => {
		setGestures(getGestureSummary())
	}, [])

	const handleAddSample = useCallback(
		(points: StoredPoint[]) => {
			const name = selectedGesture ?? newGestureName.trim()
			if (!name) {
				showMessage('Enter a gesture name first')
				return
			}
			addGesture(name, points)
			refreshGestures()
			setNewGestureName('')
			setSelectedGesture(null)
			showMessage(`Added training sample for "${name}"`)
		},
		[selectedGesture, newGestureName, showMessage, refreshGestures]
	)

	const handleDeleteCustom = useCallback(
		(name: string) => {
			deleteGesture(name)
			refreshGestures()
			if (selectedGesture === name) setSelectedGesture(null)
			showMessage(`Deleted gesture "${name}"`)
		},
		[selectedGesture, showMessage, refreshGestures]
	)

	const customSummaries = gestures.filter((g) => !BUILT_IN_NAMES.includes(g.name))

	return (
		<div className="Gestures">
			<header className="Gestures-header">
				<Link to="/" className="Gestures-back">
					← Back to room
				</Link>
				<h1 className="Gestures-title">Gesture training</h1>
				<Link to="/gestures/debug" className="Gestures-debugLink">
					3 vs 5 debug
				</Link>
			</header>

			<div className="Gestures-content">
				<div className="Gestures-sidebar">
					<section className="Gestures-section">
						<h2>New gesture name</h2>
						<input
							type="text"
							placeholder="Gesture name"
							value={newGestureName}
							onChange={(e) => {
								setNewGestureName(e.target.value)
								setSelectedGesture(null)
							}}
							className="Gestures-input"
						/>
					</section>
					<section className="Gestures-section Gestures-sectionScroll">
						<h2>Built-in</h2>
						<ul className="Gestures-list">
							{BUILT_IN_NAMES.map((name) => (
								<li key={name} className="Gestures-listItem">
									<span className="Gestures-gestureName">{name}</span>
									<button
										type="button"
										className={`Gestures-selectBtn ${selectedGesture === name ? 'isSelected' : ''}`}
										onClick={() => {
											setSelectedGesture(name)
											setNewGestureName('')
										}}
									>
										Add
									</button>
								</li>
							))}
						</ul>
					</section>
					<section className="Gestures-section Gestures-sectionScroll">
						<h2>Custom</h2>
						{customSummaries.length === 0 ? (
							<p className="Gestures-empty">None yet.</p>
						) : (
							<ul className="Gestures-list">
								{customSummaries.map((g) => (
									<li key={g.name} className="Gestures-listItem">
										<span className="Gestures-gestureName">{g.name}</span>
										<span className="Gestures-count">{g.count}</span>
										<button
											type="button"
											className={`Gestures-selectBtn ${selectedGesture === g.name ? 'isSelected' : ''}`}
											onClick={() => {
												setSelectedGesture(g.name)
												setNewGestureName('')
											}}
										>
											Add
										</button>
										<button
											type="button"
											className="Gestures-deleteBtn"
											onClick={() => handleDeleteCustom(g.name)}
											aria-label={`Delete gesture ${g.name}`}
										>
											Del
										</button>
									</li>
								))}
							</ul>
						)}
					</section>
				</div>
				<section className="Gestures-drawSection">
					<p className="Gestures-drawHint">
						{selectedGesture
							? `Adding samples for "${selectedGesture}"`
							: newGestureName.trim()
								? `New gesture "${newGestureName}"`
								: 'Select a gesture or enter a name, then draw.'}
					</p>
					<DrawingCanvas pointsRef={canvasRef} onComplete={handleAddSample} />
				</section>
			</div>

			{message != null && <div className="Gestures-toast">{message}</div>}
		</div>
	)
}
