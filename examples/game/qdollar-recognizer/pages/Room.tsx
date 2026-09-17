import { useSync } from '@tldraw/sync'
import { ReactNode, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
	DefaultToolbar,
	DefaultToolbarContent,
	Tldraw,
	TldrawOverlays,
	TldrawUiMenuToolItem,
	useIsToolSelected,
	useTools,
} from 'tldraw'
import { getBookmarkPreview } from '../getBookmarkPreview'
import { LensBoundaryOverlay } from '../LensBoundaryOverlay'
import { LensShapeTool } from '../LensShapeTool'
import {
	createRecognizer,
	createTrajectoryRecognizer,
	ensureJsonSerializableMeta,
	frameContentHash,
	getLensFrameIds,
	LENS_CLUSTER_BBOXES,
	LENS_META,
	LENS_NEXT_CHAR_BOUNDARY,
	recognizeWordInFrame,
} from '../qdollarBridge'
import { multiplayerAssetStore } from '../multiplayerAssetStore'

const POLL_MS = 100

/** Toolbar that includes default tools plus the Lens tool. */
function ToolbarWithLens(props: React.ComponentProps<typeof DefaultToolbar>) {
	const tools = useTools()
	const lensTool = tools['lens']
	const isLensSelected = useIsToolSelected(lensTool)
	return (
		<DefaultToolbar {...props}>
			<>
				<DefaultToolbarContent />
				{lensTool != null && (
					<TldrawUiMenuToolItem toolId="lens" isSelected={isLensSelected} />
				)}
			</>
		</DefaultToolbar>
	)
}

export function Room() {
	const { roomId } = useParams<{ roomId: string }>()

	// Create a store connected to multiplayer.
	const store = useSync({
		uri: `${window.location.origin}/api/connect/${roomId}`,
		assets: multiplayerAssetStore,
	})

	return (
		<RoomWrapper roomId={roomId}>
			<Tldraw
				store={store}
				deepLinks
				tools={[LensShapeTool]}
				overrides={{
					tools(editor, tools) {
						tools.lens = {
							id: 'lens',
							label: 'Lens',
							icon: 'tool-note',
							kbd: 'shift+f',
							onSelect(_source) {
								editor.setCurrentTool('lens')
								// useTools() onSelect also calls trackEvent / a11y; we're in override so keep minimal
							},
						}
						return tools
					},
				}}
				components={{
					Toolbar: ToolbarWithLens,
					// Overlays layer draws on top of shapes (OnTheCanvas is underneath strokes). Include default overlays (arrow hints) and our lens viz.
					Overlays: function LensOverlaysWithDefault() {
						return (
							<>
								<TldrawOverlays />
								<LensBoundaryOverlay />
							</>
						)
					},
				}}
				onMount={(editor) => {
					editor.registerExternalAssetHandler('url', getBookmarkPreview)

					// Mark frames created with Lens tool (click path) with lens meta
					const unlisten = editor.store.listen((entry) => {
						const { added } = entry.changes
						if (!added || editor.getCurrentToolId() !== 'lens') return
						for (const [, record] of Object.entries(added)) {
							const shape = record as { type?: string; id?: string; meta?: Record<string, unknown> }
							if (shape.type === 'frame' && shape.id) {
								editor.updateShape({
									id: shape.id as import('@tldraw/editor').TLShapeId,
									type: 'frame',
									meta: ensureJsonSerializableMeta({ ...shape.meta, [LENS_META]: true }),
								})
							}
						}
					})

					// Poll all lens frames; run both q-dollar and trajectory recognizers, pick higher confidence per char
					const qdollarRecognizer = createRecognizer()
					const trajectoryRecognizer = createTrajectoryRecognizer()
					const lastHashes = new Map<string, string>()
					const interval = setInterval(() => {
						const lensIds = getLensFrameIds(editor)
						for (const frameId of lensIds) {
							const hash = frameContentHash(editor, frameId)
							if (hash === lastHashes.get(frameId)) continue
							lastHashes.set(frameId, hash)
							const result = recognizeWordInFrame(editor, frameId, qdollarRecognizer, trajectoryRecognizer)
							const existing = (editor.getShape(frameId)?.meta ?? {}) as Record<string, unknown>
							const meta: Record<string, unknown> = { ...existing, [LENS_META]: true }
							if (result != null) {
								if (result.nextCharBoundaryFrameX != null) {
									meta[LENS_NEXT_CHAR_BOUNDARY] = result.nextCharBoundaryFrameX
								} else {
									delete meta[LENS_NEXT_CHAR_BOUNDARY]
								}
								meta[LENS_CLUSTER_BBOXES] = result.clusterBboxesFrame
								editor.updateShape({
									id: frameId,
									type: 'frame',
									props: { name: result.name },
									meta: ensureJsonSerializableMeta(meta),
								})
								console.log('q-dollar word:', result.name, result.chars, result.nextCharBoundaryFrameX)
							} else {
								// No content or no recognized chars: clear name, boundary, and cluster viz
								delete meta[LENS_NEXT_CHAR_BOUNDARY]
								delete meta[LENS_CLUSTER_BBOXES]
								editor.updateShape({
									id: frameId,
									type: 'frame',
									props: { name: '' },
									meta: ensureJsonSerializableMeta(meta),
								})
							}
						}
					}, POLL_MS)
					return () => {
						unlisten()
						clearInterval(interval)
					}
				}}
			/>
		</RoomWrapper>
	)
}

function RoomWrapper({ children, roomId }: { children: ReactNode; roomId?: string }) {
	const [didCopy, setDidCopy] = useState(false)

	useEffect(() => {
		if (!didCopy) return
		const timeout = setTimeout(() => setDidCopy(false), 3000)
		return () => clearTimeout(timeout)
	}, [didCopy])

	return (
		<div className="RoomWrapper">
			<div className="RoomWrapper-header">
				<WifiIcon />
				<div>{roomId}</div>
				<Link to="/gestures" className="RoomWrapper-gestures">
					Gestures
				</Link>
				<button
					className="RoomWrapper-copy"
					onClick={() => {
						navigator.clipboard.writeText(window.location.href)
						setDidCopy(true)
					}}
					aria-label="copy room link"
				>
					Copy link
					{didCopy && <div className="RoomWrapper-copied">Copied!</div>}
				</button>
			</div>
			<div className="RoomWrapper-content">{children}</div>
		</div>
	)
}

function WifiIcon() {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			fill="none"
			viewBox="0 0 24 24"
			strokeWidth="1.5"
			stroke="currentColor"
			width={16}
		>
			<path
				strokeLinecap="round"
				strokeLinejoin="round"
				d="M8.288 15.038a5.25 5.25 0 0 1 7.424 0M5.106 11.856c3.807-3.808 9.98-3.808 13.788 0M1.924 8.674c5.565-5.565 14.587-5.565 20.152 0M12.53 18.22l-.53.53-.53-.53a.75.75 0 0 1 1.06 0Z"
			/>
		</svg>
	)
}
