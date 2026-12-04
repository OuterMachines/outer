import { styles as s0 } from "#components/inspector/inspector.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function Inspector({
  label,
  children,
  detail = false,
  compact = false,
}: {
  readonly label: string
  readonly children: ReactNode
  readonly detail?: boolean
  readonly compact?: boolean
}) {
  return (
    <aside
      {...stylex.props(
        s0.inspector,
        detail && s0.detailInspector,
        compact && s0.compact,
      )}
      aria-label={label}
    >
      {children}
    </aside>
  )
}
