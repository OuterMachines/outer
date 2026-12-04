import { styles as s0 } from "#components/delegation-report/delegation-report.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export function DelegationReport({
  label,
  items,
}: {
  readonly label: string
  readonly items: ReadonlyArray<{
    readonly id: string
    readonly action: string
    readonly target: string
    readonly onOpen?: () => void
  }>
}) {
  return (
    <ul {...stylex.props(s0.list)} aria-label={label}>
      {items.map((item) => (
        <li key={item.id} {...stylex.props(s0.item)}>
          <span {...stylex.props(s0.glyph)}>
            <Icon name="branch" size={12} tone="muted" />
          </span>
          <span {...stylex.props(s0.action)}>
            <Text size="caption" tone="subtle">
              {item.action}
            </Text>
          </span>
          {item.onOpen === undefined ? (
            <span {...stylex.props(s0.target)}>{item.target}</span>
          ) : (
            <button
              {...stylex.props(s0.target, s0.openable)}
              type="button"
              aria-label={`Open ${item.target}`}
              onClick={item.onOpen}
            >
              {item.target}
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
