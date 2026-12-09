import { styles as s0 } from "#components/detail-section/detail-section.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Text } from "#components/text/text"

export function DetailSection({
  title,
  summary,
  children,
}: {
  readonly title: string
  readonly summary?: string
  readonly children: ReactNode
}) {
  return (
    <section {...stylex.props(s0.section)} aria-label={title}>
      <header {...stylex.props(s0.sectionHeader)}>
        <Text size="label" tone="muted">
          {title}
        </Text>
        {summary === undefined ? null : (
          <Text size="micro" tone="subtle">
            {summary}
          </Text>
        )}
      </header>
      {children}
    </section>
  )
}
