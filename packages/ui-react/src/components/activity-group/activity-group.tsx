import { styles as s0 } from "#components/activity-group/activity-group.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Text } from "#components/text/text"

export function ActivityGroup({
  label,
  count,
  children,
}: {
  readonly label: string
  readonly count: number
  readonly children: ReactNode
}) {
  return (
    <section {...stylex.props(s0.group)} aria-label={label}>
      <header {...stylex.props(s0.groupHeader)}>
        <Text size="micro" tone="subtle">
          {label}
        </Text>
        <Text size="micro" tone="subtle">
          {count}
        </Text>
      </header>
      {children}
    </section>
  )
}
