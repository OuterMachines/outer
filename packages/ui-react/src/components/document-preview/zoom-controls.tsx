import * as stylex from "@stylexjs/stylex"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as s } from "#components/document-preview/document-preview.stylex"
import {
  ZOOM_BUTTON_FACTOR,
  type ZoomRange,
} from "#internal/pinch-zoom/pinch-zoom"

export function ZoomControls({
  zoom,
  range,
  onZoomBy,
  onReset,
}: {
  readonly zoom: number
  readonly range: ZoomRange
  readonly onZoomBy: (factor: number) => void
  readonly onReset: () => void
}) {
  return (
    <>
      <IconButton
        icon="minus"
        label="Zoom out"
        round
        size="compact"
        disabled={zoom <= range.min}
        onPress={() => onZoomBy(1 / ZOOM_BUTTON_FACTOR)}
      />
      <span {...stylex.props(s.mediaToolbarLabel)}>
        {`${String(Math.round(zoom * 100))}%`}
      </span>
      <IconButton
        icon="plus"
        label="Zoom in"
        round
        size="compact"
        disabled={zoom >= range.max}
        onPress={() => onZoomBy(ZOOM_BUTTON_FACTOR)}
      />
      {zoom !== 1 ? (
        <IconButton
          icon="refresh"
          label="Reset zoom"
          round
          size="compact"
          onPress={onReset}
        />
      ) : null}
    </>
  )
}
