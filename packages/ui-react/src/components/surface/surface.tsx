import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/surface/surface.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function Surface({
  children,
  tone = "canvas",
  padding = "normal",
  outlined = false,
}: {
  readonly children: ReactNode
  readonly tone?: "canvas" | "raised" | "sunken"
  readonly padding?: "none" | "compact" | "normal" | "roomy"
  readonly outlined?: boolean
}) {
  return (
    <div
      {...stylex.props(
        s0.root,
        s1[tone],
        padding === "compact" && s1.padCompact,
        padding === "normal" && s1.padNormal,
        padding === "roomy" && s1.padRoomy,
        outlined && s1.outlined,
      )}
    >
      {children}
    </div>
  )
}
