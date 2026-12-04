import { styles as s0 } from "#components/filter-bar/filter-bar.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function FilterBar({
  leading,
  trailing,
}: {
  readonly leading: ReactNode
  readonly trailing?: ReactNode
}) {
  return (
    <div {...stylex.props(s0.toolbar)}>
      {leading}
      {trailing}
    </div>
  )
}
