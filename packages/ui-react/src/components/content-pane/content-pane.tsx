import { styles as s0 } from "#components/content-pane/content-pane.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export function ContentPane({
  label,
  header,
  children,
  footer,
}: {
  readonly label: string
  readonly header: ReactNode
  readonly children: ReactNode
  readonly footer?: ReactNode
}) {
  return (
    <section {...stylex.props(s0.main)} aria-label={label}>
      <header {...stylex.props(s0.paneHeader)}>{header}</header>
      <div {...stylex.props(s0.paneBody)}>{children}</div>
      {footer === undefined ? null : (
        <footer {...stylex.props(s0.paneFooter)}>{footer}</footer>
      )}
    </section>
  )
}
