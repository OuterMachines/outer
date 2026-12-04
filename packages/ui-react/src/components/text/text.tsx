import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/text/text.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { type UiTone } from "#internal/presentation/types"

export function Text({
  children,
  tone = "base",
  size = "body",
  strong = false,
  truncate = false,
}: {
  readonly children: ReactNode
  readonly tone?: UiTone
  readonly size?: "body" | "label" | "caption" | "micro" | "tiny" | "title"
  readonly strong?: boolean
  readonly truncate?: boolean | "wide"
}) {
  return (
    <span
      {...stylex.props(
        s0.root,
        s1[size],
        s0[tone],
        strong && s1.strong,
        truncate === "wide"
          ? s1.truncateWide
          : truncate
            ? s0.truncate
            : s1.prose,
      )}
    >
      {children}
    </span>
  )
}
