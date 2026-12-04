import { styles as s0 } from "#components/detail-row/detail-row.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type UiTone } from "#internal/presentation/types"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export function DetailRow({
  title,
  description,
  metadata,
  icon,
  tone = "subtle",
  onPress,
  expanded,
  external = false,
}: {
  readonly title: string
  readonly description?: string
  readonly metadata?: string
  readonly icon: UiIconName
  readonly tone?: UiTone
  readonly onPress: () => void
  readonly expanded?: boolean
  readonly external?: boolean
}) {
  return (
    <button
      {...stylex.props(s0.row, description === undefined && s0.compact)}
      type="button"
      onClick={onPress}
      aria-expanded={expanded}
    >
      <Icon name={icon} size={16} tone={tone} />
      <span {...stylex.props(s0.copy)}>
        <Text size="label" tone="muted" truncate>
          {title}
        </Text>
        {description === undefined ? null : (
          <Text size="micro" tone="subtle">
            {description}
          </Text>
        )}
      </span>
      {metadata === undefined ? null : (
        <span {...stylex.props(s0.metadata)}>
          <Text size="micro" tone="subtle">
            {metadata}
          </Text>
        </span>
      )}
      <span {...stylex.props(expanded && s1.chevronOpen)}>
        <Icon
          name={external ? "external" : "chevron"}
          size={12}
          tone="subtle"
        />
      </span>
    </button>
  )
}
