import { styles as s0 } from "#components/preview-viewport/preview-viewport.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function PreviewViewport({
  children,
  size = "desktop",
  wallpaper,
}: {
  readonly children: ReactNode
  readonly size?: "desktop" | "phone"
  readonly wallpaper?: string
}) {
  return (
    <div {...stylex.props(s0.viewport, size === "phone" && s0.phone)}>
      {wallpaper === undefined ? null : (
        <img {...stylex.props(s0.backdrop)} src={wallpaper} alt="" />
      )}
      {children}
    </div>
  )
}
