import { styles } from "#components/progress-bar/progress-bar.stylex"
import * as stylex from "@stylexjs/stylex"

export function ProgressBar({
  value,
  label,
  width = 120,
}: {
  readonly value: number
  readonly label: string
  readonly width?: number
}) {
  const percent = Math.min(100, Math.max(0, value))
  return (
    <div
      {...stylex.props(styles.track, styles.width(width))}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div {...stylex.props(styles.fill, styles.filled(percent))} />
    </div>
  )
}
