import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/button/button.stylex"
import { RunningIcon } from "#icons/running/running"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export interface ButtonProps {
  readonly children: ReactNode
  readonly onPress?: () => void
  readonly disabled?: boolean
  readonly selected?: boolean
  readonly loading?: boolean
  readonly loadingLabel?: string
  readonly variant?: "outline" | "ghost" | "solid" | "native" | "muted"
  readonly tone?: "critical"
  readonly type?: "button" | "submit"
  readonly label?: string
  readonly size?: "regular" | "large" | "settings" | "startup" | "card"
}

export function Button({
  children,
  onPress,
  disabled,
  selected,
  loading = false,
  loadingLabel,
  variant = "outline",
  tone,
  type = "button",
  label,
  size = "regular",
}: ButtonProps) {
  const spinner = <RunningIcon size={14} tone="inherit" />
  return (
    <button
      {...stylex.props(
        s0.button,
        size === "large" && s1.large,
        size === "settings" && s1.settings,
        variant === "ghost" && s0.ghost,
        variant === "solid" && s1.solid,
        size === "settings" && variant === "solid" && s1.settingsPrimary,
        variant === "native" && s1.native,
        size === "startup" && s1.startup,
        size === "startup" && variant === "solid" && s1.startupPrimary,
        size === "startup" && variant === "ghost" && s1.startupText,
        variant === "muted" && s1.muted,
        size === "card" && s1.card,
        size === "card" && variant === "solid" && s1.cardPrimary,
        size === "card" && variant === "ghost" && s1.cardText,
        tone === "critical" && s1.critical,
        selected && s0.selected,
        disabled && s1.disabled,
        loading && s1.loading,
      )}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-label={label}
      aria-pressed={selected}
      onClick={onPress}
    >
      {loading && loadingLabel !== undefined ? (
        <>
          {loadingLabel}
          {spinner}
        </>
      ) : loading ? (
        <>
          <span {...stylex.props(s1.loadingLabel)}>{children}</span>
          <span {...stylex.props(s1.loadingSpinner)}>{spinner}</span>
        </>
      ) : (
        children
      )}
    </button>
  )
}
