import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/scope-trigger/scope-trigger.stylex"
import * as stylex from "@stylexjs/stylex"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"

export function ScopeTrigger({
  label,
  icon = "spaces",
  onPress,
  disabled,
}: {
  readonly label: string
  readonly icon?: UiIconName
  readonly onPress?: () => void
  readonly disabled?: boolean
}) {
  return (
    <button
      {...stylex.props(s0.button, s0.glass, s0.glassPressable, s1.scope)}
      type="button"
      onClick={onPress}
      disabled={disabled}
    >
      <Icon name={icon} size={14} />
      <span>{label}</span>
    </button>
  )
}
