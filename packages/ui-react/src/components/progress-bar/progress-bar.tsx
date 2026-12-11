import { styles } from "#components/progress-bar/progress-bar.stylex"
import * as stylex from "@stylexjs/stylex"

export function ProgressBar({
  value = 0,
  label,
  width = 120,
  fullWidth = false,
  indeterminate = false,
  tone = "accent",
}: {
  readonly value?: number
  readonly label: string
  readonly width?: number
  readonly fullWidth?: boolean
  readonly indeterminate?: boolean
  readonly tone?: "accent" | "positive" | "critical"
}) {
  const percent = Math.min(100, Math.max(0, value))
  return (
    <div
      {...stylex.props(
        styles.track,
        fullWidth ? styles.fullWidth : styles.width(width),
      )}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(percent)}
    >
      <div
        {...stylex.props(
          styles.fill,
          tone === "positive" && styles.positive,
          tone === "critical" && styles.critical,
          indeterminate ? styles.indeterminate : styles.filled(percent),
        )}
      />
    </div>
  )
}
