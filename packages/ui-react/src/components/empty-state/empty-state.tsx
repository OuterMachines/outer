import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/empty-state/empty-state.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export function EmptyState({
  title,
  description,
  action,
  icon = "spaces",
}: {
  readonly title: string
  readonly description: string
  readonly action?: ReactNode
  readonly icon?: UiIconName
}) {
  return (
    <div {...stylex.props(s0.root, s1.empty)}>
      <Icon name={icon} size={24} tone="subtle" />
      <Text strong>{title}</Text>
      <Text tone="subtle" size="label">
        {description}
      </Text>
      {action}
    </div>
  )
}
