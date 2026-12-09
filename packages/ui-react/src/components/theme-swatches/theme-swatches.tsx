import { styles as s0 } from "#components/theme-swatches/theme-swatches.stylex"
import * as stylex from "@stylexjs/stylex"

/** The current theme's accent, canvas, raised surface, and foreground. */
export function ThemeSwatches() {
  return (
    <span {...stylex.props(s0.row)} aria-hidden="true">
      <span {...stylex.props(s0.swatch, s0.accent)} />
      <span {...stylex.props(s0.swatch, s0.canvas)} />
      <span {...stylex.props(s0.swatch, s0.raised)} />
      <span {...stylex.props(s0.swatch, s0.foreground)} />
    </span>
  )
}
