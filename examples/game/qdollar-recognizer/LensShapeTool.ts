/**
 * Lens tool: draws TLFrames that run q-recognizer on their contents.
 * Same behavior as the frame tool but marks created frames with lens meta.
 */

import { FrameShapeTool } from 'tldraw'
import type { TLShape } from '@tldraw/editor'
import { ensureJsonSerializableMeta, LENS_META } from './qdollarBridge'

export class LensShapeTool extends FrameShapeTool {
	static override id = 'lens'
	override shapeType = 'frame' as const

	override onCreate(shape: TLShape | null): void {
		if (!shape) return
		// Mark this frame as a lens (q-recognizer runs on its contents)
		this.editor.updateShape({
			id: shape.id,
			type: 'frame',
			meta: ensureJsonSerializableMeta({ ...shape.meta, [LENS_META]: true }),
		})
		super.onCreate(shape)
	}
}
