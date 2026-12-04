import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import { Button } from "#components/button/button"
import { styles as s } from "#components/setup-list/setup-list.stylex"
import { RunningIcon } from "#icons/running/running"

export type SetupStatusTone = "positive" | "neutral" | "attention" | "critical"

export function SetupList({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div {...stylex.props(s.list)}>
      <ul {...stylex.props(s.rows)} aria-label={label}>
        {children}
      </ul>
    </div>
  )
}

export function SetupRow({
  leading,
  mark,
  title,
  status,
  trailing,
}: {
  readonly leading?: ReactNode
  readonly mark?: ReactNode
  readonly title: string
  readonly status: { readonly tone: SetupStatusTone; readonly text: string }
  readonly trailing?: ReactNode
}) {
  return (
    <li {...stylex.props(s.row)}>
      {leading}
      {mark}
      <div {...stylex.props(s.text)}>
        <span {...stylex.props(s.title)}>{title}</span>
        <span {...stylex.props(s.statusLine)}>
          <span
            {...stylex.props(
              s.dot,
              status.tone === "positive" && s.dotPositive,
              status.tone === "attention" && s.dotAttention,
              status.tone === "critical" && s.dotCritical,
            )}
            aria-hidden="true"
          />
          <span>{status.text}</span>
        </span>
      </div>
      <div {...stylex.props(s.trailing)}>{trailing}</div>
    </li>
  )
}

export function SetupOrderRow({
  title,
  position,
  count,
  mark,
  disabled,
  onMove,
}: {
  readonly title: string
  readonly position: number
  readonly count: number
  readonly mark?: ReactNode
  readonly disabled?: boolean
  readonly onMove: (direction: "up" | "down") => void
}) {
  return (
    <li
      {...stylex.props(s.row)}
      aria-posinset={position + 1}
      aria-setsize={count}
    >
      <span {...stylex.props(s.hint)} aria-hidden="true">
        {position + 1}
      </span>
      {mark}
      <div {...stylex.props(s.text)}>
        <span {...stylex.props(s.title)}>{title}</span>
      </div>
      <Button
        size="settings"
        label={`Move ${title} up`}
        disabled={disabled || position === 0}
        onPress={() => onMove("up")}
      >
        ↑
      </Button>
      <Button
        size="settings"
        label={`Move ${title} down`}
        disabled={disabled || position === count - 1}
        onPress={() => onMove("down")}
      >
        ↓
      </Button>
    </li>
  )
}

export function SetupCheckbox({
  label,
  checked,
  disabled,
  onChange,
  expandHitArea = false,
}: {
  readonly label: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (checked: boolean) => void
  readonly expandHitArea?: boolean
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      {...stylex.props(
        s.checkbox,
        checked && s.checkboxChecked,
        expandHitArea && s.checkboxRowHitArea,
      )}
      onClick={() => onChange(!checked)}
    >
      {checked ? (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M2.5 6.2L4.9 8.5L9.5 3.7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </button>
  )
}

export function SetupRowAction({
  children,
  variant,
  label,
  disabled,
  onPress,
}: {
  readonly children: ReactNode
  readonly variant: "selected" | "text" | "outline"
  readonly label?: string
  readonly disabled?: boolean
  readonly onPress?: () => void
}) {
  if (variant === "outline")
    return (
      <Button
        size="startup"
        label={label}
        disabled={disabled}
        onPress={onPress}
      >
        {children}
      </Button>
    )
  const style = stylex.props(
    s.action,
    variant === "selected" && s.actionSelected,
    variant === "text" && s.actionText,
  )
  if (onPress === undefined) return <span {...style}>{children}</span>
  return (
    <button
      type="button"
      {...style}
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  )
}

export function SetupListFooter({
  action,
  hint,
}: {
  readonly action?: {
    readonly label: string
    readonly onPress: () => void
    readonly icon?: "plus"
    readonly disabled?: boolean
  }
  readonly hint?: string
}) {
  return (
    <div {...stylex.props(s.listFooter)}>
      {action ? (
        <button
          type="button"
          {...stylex.props(s.footerAction)}
          disabled={action.disabled}
          onClick={action.onPress}
        >
          {action.icon === "plus" ? (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d="M7 2.5V11.5M2.5 7H11.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          ) : null}
          {action.label}
        </button>
      ) : (
        <span />
      )}
      {hint ? <span {...stylex.props(s.hint)}>{hint}</span> : null}
    </div>
  )
}

export function SetupProgressRow({
  state,
  label,
  detail,
}: {
  readonly state: "done" | "active" | "pending" | "failed"
  readonly label: string
  readonly detail?: string
}) {
  return (
    <li {...stylex.props(s.row, s.progressRow)}>
      <span
        {...stylex.props(
          s.stepIcon,
          state === "done" && s.stepDone,
          state === "active" && s.stepActive,
          state === "failed" && s.stepFailed,
        )}
        role="img"
        aria-label={
          state === "done"
            ? "Done"
            : state === "active"
              ? "In progress"
              : state === "failed"
                ? "Needs attention"
                : "Waiting"
        }
      >
        {state === "done" ? (
          <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M2.5 6.2L4.9 8.5L9.5 3.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : state === "active" ? (
          <RunningIcon size={18} tone="inherit" />
        ) : state === "failed" ? (
          "!"
        ) : null}
      </span>
      <span {...stylex.props(s.label)}>{label}</span>
      {detail ? (
        <span
          {...stylex.props(s.detail, state === "active" && s.detailProgress)}
        >
          {detail}
        </span>
      ) : null}
    </li>
  )
}

export function SetupSummaryRow({
  label,
  value,
}: {
  readonly label: string
  readonly value: string
}) {
  return (
    <li {...stylex.props(s.row, s.summaryRow)}>
      <span {...stylex.props(s.summaryLabel)}>{label}</span>
      <span {...stylex.props(s.label)}>{value}</span>
    </li>
  )
}
