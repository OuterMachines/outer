import { styles as s0 } from "#components/execution-branch/execution-branch.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function ExecutionBranch({
  children,
  label,
}: {
  readonly children: ReactNode
  readonly label: string
}) {
  return (
    <section {...stylex.props(s0.branch)} aria-label={label}>
      {children}
    </section>
  )
}
