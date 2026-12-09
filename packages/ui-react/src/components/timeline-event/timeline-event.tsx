import { styles as s0 } from "#components/timeline-event/timeline-event.stylex"
import { styles as s1 } from "#internal/presentation/conversation.stylex"
import * as stylex from "@stylexjs/stylex"
import { type UiTone } from "#internal/presentation/types"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"

export function TimelineEvent({
  icon,
  label,
  detail,
  timestamp,
  tone = "subtle",
  onPress,
  external = false,
}: {
  readonly icon: UiIconName
  readonly label: string
  readonly detail?: string
  readonly timestamp: string
  readonly tone?: UiTone
  readonly onPress?: () => void
  readonly external?: boolean
}) {
  return (
    <div {...stylex.props(s0.event)}>
      <span {...stylex.props(s0.eventIcon)}>
        <Icon name={icon} size={16} tone={tone} />
      </span>
      <Text size="caption" tone="subtle">
        {label}
      </Text>
      {onPress === undefined ? (
        <Text size="caption" tone="muted">
          {detail}
        </Text>
      ) : (
        <button
          {...stylex.props(s1.eventButton)}
          type="button"
          onClick={onPress}
        >
          {detail}
          <Icon
            name={external ? "external" : "chevron"}
            size={12}
            tone="subtle"
          />
        </button>
      )}
      <Text size="micro" tone="subtle">
        {timestamp}
      </Text>
    </div>
  )
}
