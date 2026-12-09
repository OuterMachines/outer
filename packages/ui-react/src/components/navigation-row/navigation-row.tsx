import { styles as s0 } from "#components/navigation-row/navigation-row.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type UiIconName } from "#icons/types"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { Text } from "#components/text/text"
import { Avatar } from "#components/avatar/avatar"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import { type UiSignal } from "#internal/presentation/types"
import { type ReactNode } from "react"
import { StatusIndicator } from "#components/status-indicator/status-indicator"
import { followIndicatorMotion } from "#internal/indicator-motion"

export function ActivityDot({
  label,
  signal,
  color,
}: {
  readonly label: string
  readonly signal: "running" | "unread"
  readonly color?: string
}) {
  return (
    <span
      ref={signal === "running" ? followIndicatorMotion : undefined}
      {...stylex.props(
        s0.activityDot,
        signal === "running"
          ? s0.activityBlinking
          : color !== undefined && s0.activityColor(color),
      )}
      role="img"
      aria-label={label}
    />
  )
}

export interface NavigationRowProps {
  readonly label: string
  readonly avatar?: string
  readonly icon?: UiIconName
  /** A custom mark in place of the avatar or icon, such as a plugin's chip. */
  readonly leading?: ReactNode
  readonly description?: string
  readonly selected?: boolean
  readonly signal?: { readonly kind: UiSignal; readonly label: string }
  readonly runningIndicator?: "trailing" | "avatar"
  readonly activityColor?: string
  readonly timestamp?: string
  readonly shortcut?: string
  readonly showShortcut?: boolean
  readonly touch?: boolean
  readonly size?: "default" | "large"
  readonly onPress: () => void
  readonly onPreview?: () => void
  readonly onClose?: () => void
}

export function NavigationRow({
  label,
  avatar,
  leading,
  icon,
  description,
  selected,
  signal,
  runningIndicator = "trailing",
  activityColor,
  timestamp,
  shortcut,
  showShortcut,
  touch,
  size = "default",
  onPress,
  onPreview,
  onClose,
}: NavigationRowProps) {
  const avatarActivity =
    runningIndicator === "avatar" &&
    (signal?.kind === "running" || signal?.kind === "unread") &&
    leading === undefined &&
    icon === undefined
  return (
    <div
      {...stylex.props(
        stylex.defaultMarker(),
        s0.navRow,
        selected && s1.glassThumb,
        description !== undefined && s0.previewRow,
        touch && s0.touchRow,
        size === "large" && s0.largeRow,
      )}
    >
      <button
        {...stylex.props(s0.navButton, size === "large" && s0.largeButton)}
        type="button"
        onClick={onPress}
        onPointerEnter={onPreview}
        onFocus={onPreview}
        aria-current={selected ? "page" : undefined}
      >
        {leading !== undefined ? (
          leading
        ) : icon === undefined ? (
          <span {...stylex.props(s0.avatar)}>
            <span
              {...stylex.props(s0.avatar, size === "large" && s0.roundAvatar)}
            >
              <Avatar
                name={label}
                src={avatar}
                size={size === "large" ? "message" : "navigation"}
                decorative
              />
            </span>
            {avatarActivity ? (
              <span {...stylex.props(s0.activityIndicator)}>
                <ActivityDot
                  label={signal.label}
                  signal={signal.kind === "running" ? "running" : "unread"}
                  color={activityColor}
                />
              </span>
            ) : null}
          </span>
        ) : (
          <Icon name={icon} size={18} />
        )}
        <span {...stylex.props(s0.navText, selected ? s1.base : s0.hoverText)}>
          <span {...stylex.props(s0.title)}>{label}</span>
          {description === undefined ? null : (
            <Text size="caption" tone="subtle" truncate>
              {description}
            </Text>
          )}
        </span>
        <span
          {...stylex.props(
            s0.trailing,
            onClose !== undefined && s0.trailingReserved,
          )}
        >
          {onClose !== undefined ? null : showShortcut === true &&
            shortcut !== undefined ? (
            <ShortcutHint keys={shortcut} />
          ) : signal !== undefined && !avatarActivity ? (
            <StatusIndicator signal={signal.kind} label={signal.label} />
          ) : timestamp !== undefined ? (
            <span {...stylex.props(s0.timestamp)}>
              <Text size="caption" tone="subtle">
                {timestamp}
              </Text>
            </span>
          ) : null}
        </span>
      </button>
      {onClose === undefined ? null : (
        <span {...stylex.props(s0.trailingAction)}>
          <IconButton
            icon="close"
            label={`Close ${label}`}
            size="compact"
            onPress={onClose}
          />
        </span>
      )}
    </div>
  )
}
