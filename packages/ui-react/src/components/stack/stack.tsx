import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/stack/stack.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export interface StackProps {
  readonly children: ReactNode
  readonly direction?: "row" | "column"
  readonly gap?: "none" | "tight" | "normal" | "relaxed" | "section"
  readonly align?: "start" | "center"
  readonly justify?: "between" | "end" | "center"
  readonly grow?: boolean
  readonly wrap?: boolean
}

export function Stack({
  children,
  direction = "column",
  gap = "normal",
  align,
  justify,
  grow,
  wrap,
}: StackProps) {
  return (
    <div
      {...stylex.props(
        s0.root,
        s0[direction],
        gap === "none" && s1.gapNone,
        gap === "tight" && s0.gapTight,
        gap === "relaxed" && s1.gapRelaxed,
        gap === "section" && s1.gapSection,
        align === "start" && s1.start,
        justify === "between" && s1.between,
        justify === "end" && s1.end,
        align === "center" && s1.alignCenter,
        justify === "center" && s1.justifyCenter,
        grow && s0.grow,
        wrap && s1.wrap,
      )}
    >
      {children}
    </div>
  )
}
