import { styles as s0 } from "#components/outcome-summary/outcome-summary.stylex"
import * as stylex from "@stylexjs/stylex"
import { Text } from "#components/text/text"
import { Stack } from "#components/stack/stack"
import { type UiSignal } from "#internal/presentation/types"
import { StatusBadge } from "#components/status-badge/status-badge"

export function OutcomeSummary({
  status,
  timestamp,
  description,
  usage,
}: {
  readonly status: { readonly signal: UiSignal; readonly label: string }
  readonly timestamp: string
  readonly description: string
  readonly usage: string
}) {
  return (
    <div {...stylex.props(s0.summary)}>
      <Stack direction="row" justify="between">
        <StatusBadge signal={status.signal} label={status.label} />
        <Text size="micro" tone="subtle">
          {timestamp}
        </Text>
      </Stack>
      <Text tone="muted">{description}</Text>
      <Text size="caption" tone="subtle">
        {usage}
      </Text>
    </div>
  )
}
