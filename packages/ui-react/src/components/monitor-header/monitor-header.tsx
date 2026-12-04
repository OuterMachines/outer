import { styles as s0 } from "#components/monitor-header/monitor-header.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Text } from "#components/text/text"

export function MonitorHeader({
  title,
  scope,
  search,
  views,
}: {
  readonly title: string
  readonly scope: ReactNode
  readonly search: ReactNode
  readonly views: ReactNode
}) {
  return (
    <div {...stylex.props(s0.headingRow)}>
      <Text strong>{title}</Text>
      {scope}
      <span {...stylex.props(s1.grow)} />
      {search}
      {views}
    </div>
  )
}
