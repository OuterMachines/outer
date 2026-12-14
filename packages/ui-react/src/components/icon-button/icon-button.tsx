import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/icon-button/icon-button.stylex"
import { Tooltip as AstryxTooltip } from "@astryxdesign/core/Tooltip"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import type { UiKeyboardShortcut } from "#internal/presentation/types"
import * as stylex from "@stylexjs/stylex"
import { type UiControlSize } from "#internal/presentation/types"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"

export interface IconButtonProps {
  readonly icon: UiIconName
  readonly label: string
  readonly onPress?: () => void
  readonly disabled?: boolean
  readonly pressed?: boolean
  readonly size?: UiControlSize
  readonly material?: boolean
  /** The macOS control recipe (see Button's native variant). */
  readonly native?: boolean
  readonly round?: boolean
  /** A dark scrim under a white glyph, for controls that sit over imagery. */
  readonly scrim?: boolean
  /** A keyboard chord shown in the tooltip and exposed as aria-keyshortcuts. */
  readonly shortcut?: UiKeyboardShortcut
}

export function IconButton({
  icon,
  label,
  onPress,
  disabled,
  pressed,
  size = "regular",
  material = false,
  native = false,
  round = false,
  scrim = false,
  shortcut,
}: IconButtonProps) {
  return (
    <AstryxTooltip
      content={
        shortcut === undefined ? (
          label
        ) : (
          <span {...stylex.props(s1.tooltipContent)}>
            {label}
            <ShortcutHint keys={shortcut.label} />
          </span>
        )
      }
    >
      <button
        {...stylex.props(
          s0.button,
          s0.ghost,
          s1.iconButton,
          size === "compact" && s1.smallButton,
          size === "touch" && s1.touchButton,
          material && s0.glass,
          material && s0.glassPressable,
          material && s1.materialGlyph,
          native && s1.native,
          native && size === "compact" && s1.nativeCompact,
          round && s1.round,
          scrim && s1.scrim,
          pressed && s0.selected,
          pressed && native && s1.nativePressed,
        )}
        type="button"
        aria-label={label}
        aria-keyshortcuts={shortcut?.aria}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onPress}
      >
        <Icon
          name={icon}
          tone="inherit"
          size={size === "touch" ? 22 : size === "compact" ? 14 : 18}
        />
      </button>
    </AstryxTooltip>
  )
}
