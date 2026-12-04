import { styles as s0 } from "#components/date-separator/date-separator.stylex"
import * as stylex from "@stylexjs/stylex"

export function DateSeparator({ label }: { readonly label: string }) {
  return (
    <div {...stylex.props(s0.date)} role="separator" aria-label={label}>
      {label}
    </div>
  )
}
