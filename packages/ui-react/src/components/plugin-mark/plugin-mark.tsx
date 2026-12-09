import { styles as s0 } from "#components/plugin-mark/plugin-mark.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { type UiIconName } from "#icons/types"
import { OuterLogo } from "#icons/outer-logo/outer-logo"
import { useState } from "react"
import { usePluginImageSource } from "#components/plugin-image-origin/plugin-image-origin"

/**
 * A square mark on a chip in its owner's color: a plugin's monogram, or an
 * icon for things such as computers that have a glyph rather than initials.
 */
export function PluginMark({
  monogram,
  image,
  icon,
  color,
  size = 28,
}: {
  readonly monogram?: string
  readonly image?: string
  readonly icon?: UiIconName
  readonly color?: string
  readonly size?: 14 | 20 | 24 | 28 | 32 | 42 | 64
}) {
  const [failedImage, setFailedImage] = useState<string>()
  const resolvedImage = usePluginImageSource(image)
  const imageSource = resolvedImage !== failedImage ? resolvedImage : undefined
  return (
    <span
      {...stylex.props(
        s0.mark,
        s0.sized(size),
        size === 14 && s0.tiny,
        size === 20 && s0.small,
        size === 32 && s0.large,
        size === 42 && s0.catalog,
        size === 64 && s0.hero,
        monogram !== undefined && monogram.length > 1 && s0.compact,
        monogram !== undefined &&
          monogram.length > 1 &&
          size <= 20 &&
          s0.smallCompact,
        monogram !== undefined &&
          monogram.length > 1 &&
          size === 32 &&
          s0.largeCompact,
        monogram !== undefined &&
          monogram.length > 1 &&
          size === 42 &&
          s0.catalogCompact,
        monogram !== undefined &&
          monogram.length > 1 &&
          size === 64 &&
          s0.heroCompact,
        color !== undefined && s0.tinted(color),
      )}
      aria-hidden="true"
    >
      {image === "outer" ? (
        <OuterLogo size={size - 6} />
      ) : imageSource !== undefined ? (
        <img
          {...stylex.props(s0.image)}
          src={imageSource}
          alt=""
          draggable={false}
          onError={() => setFailedImage(imageSource)}
        />
      ) : icon === undefined ? (
        monogram
      ) : (
        <Icon name={icon} size={14} tone="inherit" />
      )}
    </span>
  )
}
