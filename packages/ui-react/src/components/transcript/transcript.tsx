import { styles as s0 } from "#components/transcript/transcript.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function Transcript({
  children,
  label,
  gap = 20,
}: {
  readonly children: ReactNode
  readonly label: string
  readonly gap?: number
}) {
  return (
    <div
      {...stylex.props(s0.transcript, s0.gap(gap))}
      role="log"
      aria-label={label}
      aria-live="polite"
      aria-relevant="additions"
    >
      {children}
    </div>
  )
}
