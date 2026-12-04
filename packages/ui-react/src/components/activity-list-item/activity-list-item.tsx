import { styles as s0 } from "#components/activity-list-item/activity-list-item.stylex"
import { styles as s1 } from "#internal/presentation/activity.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Text } from "#components/text/text"
import { type UiSignal } from "#internal/presentation/types"
import { StatusIndicator } from "#components/status-indicator/status-indicator"

export function ActivityListItem({
  title,
  description,
  status,
  timestamp,
  selected = false,
  onPress,
  actions,
}: {
  readonly title: string
  readonly description: string
  readonly status: { readonly signal: UiSignal; readonly label: string }
  readonly timestamp?: string
  readonly selected?: boolean
  readonly onPress: () => void
  readonly actions?: ReactNode
}) {
  return (
    <div {...stylex.props(s0.listRow, selected && s1.selected)}>
      <button
        {...stylex.props(s0.listButton)}
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onPress}
      >
        <StatusIndicator signal={status.signal} label={status.label} />
        <span {...stylex.props(s0.listCopy)}>
          <Text size="label" tone="muted" truncate>
            {title}
          </Text>
          <Text size="micro" tone="subtle" truncate>
            {description}
          </Text>
        </span>
        {timestamp === undefined ? null : (
          <span {...stylex.props(s0.trailing)}>
            <Text size="micro" tone="subtle">
              {timestamp}
            </Text>
          </span>
        )}
      </button>
      {actions}
    </div>
  )
}
