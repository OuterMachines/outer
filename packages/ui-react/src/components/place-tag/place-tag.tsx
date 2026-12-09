import { styles as s0 } from "#components/place-tag/place-tag.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Avatar } from "#components/avatar/avatar"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"
import { type UiIconName } from "#icons/types"

export function PlaceTag({
  name,
  avatar,
  icon,
}: {
  readonly name: string
  readonly avatar?: string
  readonly icon?: UiIconName
}) {
  return (
    <span {...stylex.props(p0.glassChip, s0.tag)}>
      {icon === undefined ? (
        <Avatar name={name} src={avatar} size="small" decorative />
      ) : (
        <span {...stylex.props(s0.icon)} aria-hidden="true">
          <Icon name={icon} size={12} tone="inherit" />
        </span>
      )}
      <Text size="micro" tone="muted" truncate>
        {name}
      </Text>
    </span>
  )
}
