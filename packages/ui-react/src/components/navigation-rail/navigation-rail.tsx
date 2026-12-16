import { styles as primitives } from "#internal/presentation/primitives.stylex"
import { scopedAccentThemeProperties } from "#internal/theme-bridge"
import type { ReactNode } from "react"
import * as stylex from "@stylexjs/stylex"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { Icon } from "#components/icon/icon"
import { RunningIcon } from "#icons/running/running"
import { styles as s0 } from "#components/navigation-rail/navigation-rail.stylex"
import type { UiIconName } from "#icons/types"
import type { UiKeyboardShortcut } from "#internal/presentation/types"

export type NavigationRailItem = {
  readonly id: string
  readonly label: string
  readonly icon: UiIconName
  readonly selected?: boolean
  readonly expanded?: boolean
  readonly shortcut?: UiKeyboardShortcut
  readonly onPress?: () => void
  readonly onPreview?: () => void
}

export type NavigationRailAction = {
  readonly icon: UiIconName
  readonly description: string
  readonly busy?: boolean
  readonly disabled?: boolean
  readonly badge?: number
  readonly onPress: () => void
}

function NavigationRailButton({ item }: { readonly item: NavigationRailItem }) {
  const button = (
    <button
      {...stylex.props(
        stylex.defaultMarker(),
        primitives.glassChip,
        s0.button,
        item.selected && s0.selected,
      )}
      type="button"
      aria-label={item.label}
      aria-current={
        item.selected && item.expanded === undefined ? "page" : undefined
      }
      aria-expanded={item.expanded}
      aria-keyshortcuts={item.shortcut?.aria}
      data-outer-sidebar-preview-trigger={
        item.onPreview === undefined ? undefined : "true"
      }
      disabled={item.onPress === undefined}
      onClick={item.onPress}
      onPointerEnter={item.onPreview}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) item.onPreview?.()
      }}
    >
      <span {...stylex.props(s0.marker, item.selected && s0.current)} />
      <Icon name={item.icon} size={18} tone="inherit" />
    </button>
  )
  return item.onPreview === undefined ? (
    <Tooltip
      placement="end"
      alignment="center"
      content={
        <span {...stylex.props(s0.tooltipContent)}>
          <span>{item.label}</span>
          {item.shortcut !== undefined && (
            <span {...stylex.props(s0.tooltipShortcut)}>
              {item.shortcut.label}
            </span>
          )}
        </span>
      }
    >
      {button}
    </Tooltip>
  ) : (
    button
  )
}

function NavigationRailActionButton({
  action,
}: {
  readonly action: NavigationRailAction
}) {
  return (
    <Tooltip
      placement="end"
      alignment="center"
      content={
        <span {...stylex.props(s0.tooltipContent)}>{action.description}</span>
      }
    >
      <button
        {...stylex.props(
          stylex.defaultMarker(),
          primitives.glassChip,
          s0.button,
          action.busy && s0.selected,
        )}
        type="button"
        aria-label={action.description}
        aria-busy={action.busy || undefined}
        disabled={action.disabled ?? action.busy}
        onClick={action.onPress}
      >
        <span {...stylex.props(s0.marker, s0.unread)} />
        {action.busy ? (
          <RunningIcon size={16} tone="inherit" />
        ) : (
          <Icon name={action.icon} size={18} tone="inherit" />
        )}
        {action.badge !== undefined && action.badge > 1 ? (
          <span aria-hidden="true" {...stylex.props(s0.actionBadge)}>
            {action.badge}
          </span>
        ) : null}
      </button>
    </Tooltip>
  )
}

export function NavigationRail({
  spaces,
  accent,
  expanded = false,
  items,
  footer,
  action,
}: {
  readonly spaces?: ReactNode
  readonly accent?: string
  readonly expanded?: boolean
  readonly items: ReadonlyArray<NavigationRailItem>
  readonly footer: ReadonlyArray<NavigationRailItem>
  readonly action?: NavigationRailAction
}) {
  const rail = stylex.props(s0.rail, expanded && s0.expanded)
  return (
    <div
      {...rail}
      style={
        accent === undefined
          ? rail.style
          : { ...rail.style, ...scopedAccentThemeProperties(accent) }
      }
    >
      {expanded ? <div {...stylex.props(s0.list)}>{spaces}</div> : spaces}
      <nav
        {...stylex.props(s0.destinations, expanded ? s0.toolbar : s0.vertical)}
        aria-label="Outer navigation"
      >
        {items.map((item) => (
          <NavigationRailButton key={item.id} item={item} />
        ))}
        {action === undefined ? null : (
          <NavigationRailActionButton action={action} />
        )}
        {footer.map((item) => (
          <NavigationRailButton key={item.id} item={item} />
        ))}
      </nav>
    </div>
  )
}
