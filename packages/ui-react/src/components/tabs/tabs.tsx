import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/tabs/tabs.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useRef, type KeyboardEvent, type ReactNode } from "react"

export interface TabOption {
  readonly id: string
  readonly label: string
  readonly count?: number
  readonly disabled?: boolean
}

export function Tabs({
  label,
  options,
  value,
  onValueChange,
  children,
}: {
  readonly label: string
  readonly options: readonly TabOption[]
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly children?: ReactNode
}) {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const direction =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
    if (direction === 0 && event.key !== "Home" && event.key !== "End") return
    event.preventDefault()
    const available = options
      .map((option, optionIndex) => ({ option, optionIndex }))
      .filter(({ option }) => !option.disabled)
    const current = available.findIndex(
      ({ optionIndex }) => optionIndex === index,
    )
    const next =
      event.key === "Home"
        ? available[0]
        : event.key === "End"
          ? available.at(-1)
          : available[
              (current + direction + available.length) % available.length
            ]
    if (next === undefined) return
    onValueChange(next.option.id)
    list.current
      ?.querySelectorAll<HTMLButtonElement>("button")
      .item(next.optionIndex)
      .focus()
  }
  return (
    <div {...stylex.props(s0.column)}>
      <div
        ref={list}
        {...stylex.props(s1.tabs)}
        role="tablist"
        aria-label={label}
      >
        {options.map((option, index) => (
          <button
            key={option.id}
            {...stylex.props(
              s0.button,
              s0.ghost,
              value === option.id && s0.selected,
            )}
            id={`${id}-tab-${option.id}`}
            type="button"
            role="tab"
            aria-selected={value === option.id}
            aria-controls={children === undefined ? undefined : `${id}-panel`}
            tabIndex={value === option.id ? 0 : -1}
            disabled={option.disabled}
            onClick={() => onValueChange(option.id)}
            onKeyDown={(event) => move(event, index)}
          >
            {option.label}
            {option.count === undefined ? "" : ` ${option.count}`}
          </button>
        ))}
      </div>
      {children === undefined ? null : (
        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${value}`}
          tabIndex={0}
        >
          {children}
        </div>
      )}
    </div>
  )
}
