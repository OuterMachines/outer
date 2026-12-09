import { styles as s0 } from "#components/settings-icon-tile/settings-icon-tile.stylex"
import { Icon } from "#components/icon/icon"
import { type UiIconName } from "#icons/types"
import * as stylex from "@stylexjs/stylex"

const SETTINGS_ICON_TINTS = [
  "#8e8e93",
  "#a35bf0",
  "#2f7cf6",
  "#2fb457",
  "#f2892b",
  "#ef4a4a",
  "#e8508a",
  "#2aa9c9",
] as const

export function SettingsIconTile({
  icon,
  index,
}: {
  readonly icon: UiIconName
  readonly index: number
}) {
  return (
    <span
      aria-hidden="true"
      {...stylex.props(
        s0.tile,
        s0.tint(
          SETTINGS_ICON_TINTS[index % SETTINGS_ICON_TINTS.length] ??
            SETTINGS_ICON_TINTS[0],
        ),
      )}
    >
      <Icon name={icon} size={12} tone="inherit" />
    </span>
  )
}
