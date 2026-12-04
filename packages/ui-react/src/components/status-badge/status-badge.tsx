import { styles as s0 } from "#components/status-badge/status-badge.stylex"
import * as stylex from "@stylexjs/stylex"
import { Text } from "#components/text/text"
import { type UiSignal } from "#internal/presentation/types"
import { StatusIndicator } from "#components/status-indicator/status-indicator"

export function StatusBadge({
  signal,
  label,
}: {
  readonly signal: UiSignal
  readonly label: string
}) {
  return (
    <span {...stylex.props(s0.badge)}>
      <span aria-hidden="true">
        <StatusIndicator signal={signal} label={label} />
      </span>
      <Text size="caption" tone="muted">
        {label}
      </Text>
    </span>
  )
}
