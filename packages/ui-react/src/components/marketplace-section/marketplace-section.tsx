import { styles as s0 } from "#components/marketplace-section/marketplace-section.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Text } from "#components/text/text"

export function MarketplaceSection({
  label,
  onViewAll,
  children,
}: {
  readonly label: string
  readonly onViewAll?: () => void
  readonly children: ReactNode
}) {
  return (
    <section {...stylex.props(s0.section)} aria-label={label}>
      <div {...stylex.props(s0.header)}>
        <Text size="caption" strong>
          {label}
        </Text>
        {onViewAll === undefined ? null : (
          <button
            {...stylex.props(s0.viewAll)}
            type="button"
            onClick={onViewAll}
          >
            View all
          </button>
        )}
      </div>
      <div {...stylex.props(s0.grid)}>{children}</div>
    </section>
  )
}
