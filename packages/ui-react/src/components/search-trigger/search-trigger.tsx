import { Icon } from "#components/icon/icon"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import { styles as s0 } from "#components/search-trigger/search-trigger.stylex"
import * as stylex from "@stylexjs/stylex"

export type SearchTriggerProps = {
  readonly label?: string
  readonly shortcut?: string
  readonly onPress?: () => void
}

export function SearchTrigger({
  label = "Search",
  shortcut = "⌘K",
  onPress,
}: SearchTriggerProps) {
  return (
    <button
      {...stylex.props(s0.trigger)}
      type="button"
      aria-label={label}
      aria-keyshortcuts="Meta+K Control+K"
      onClick={onPress}
    >
      <Icon name="search" size={14} tone="inherit" />
      <span {...stylex.props(s0.label)}>{label}</span>
      <ShortcutHint keys={shortcut} />
    </button>
  )
}
