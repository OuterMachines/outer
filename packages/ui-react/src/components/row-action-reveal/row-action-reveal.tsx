import { styles as s0 } from "#components/row-action-reveal/row-action-reveal.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function RowActionReveal({
  children,
  revealed,
  actions,
}: {
  readonly children: ReactNode
  readonly revealed: boolean
  readonly actions: ReactNode
}) {
  return (
    <div {...stylex.props(s0.swipeRow)}>
      <div {...stylex.props(s0.swipeContent)}>{children}</div>
      {revealed ? (
        <div {...stylex.props(s0.swipeActions)}>{actions}</div>
      ) : null}
    </div>
  )
}
