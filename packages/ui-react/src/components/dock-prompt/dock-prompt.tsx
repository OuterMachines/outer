import { styles as s0 } from "#components/dock-prompt/dock-prompt.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export function DockPrompt({
  label,
  actions,
}: {
  readonly label: string
  readonly actions: ReactNode
}) {
  return (
    <div {...stylex.props(s0.dock)} role="group" aria-label={label}>
      <Icon name="alert" tone="attention" size={16} />
      <span {...stylex.props(s1.grow)}>
        <Text tone="muted" size="caption">
          {label}
        </Text>
      </span>
      {actions}
    </div>
  )
}
