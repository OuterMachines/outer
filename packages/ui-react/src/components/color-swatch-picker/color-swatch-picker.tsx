import * as stylex from "@stylexjs/stylex"
import { useRef, type KeyboardEvent } from "react"
import { styles as s } from "#components/color-swatch-picker/color-swatch-picker.stylex"

export function ColorSwatchPicker({
  label,
  options,
  value,
  disabled,
  onChange,
  size = "small",
}: {
  readonly label: string
  readonly options: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly value: string
  }>
  readonly value?: string
  readonly disabled?: boolean
  readonly onChange: (id: string) => void
  readonly size?: "small" | "large"
}) {
  const group = useRef<HTMLDivElement>(null)
  const selectedIndex = options.findIndex((option) => option.id === value)
  const focusIndex = selectedIndex === -1 ? 0 : selectedIndex
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const next = (index + step + options.length) % options.length
    const option = options[next]
    if (!option) return
    onChange(option.id)
    group.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus()
  }
  return (
    <div
      ref={group}
      {...stylex.props(s.group, size === "large" && s.largeGroup)}
      role="radiogroup"
      aria-label={label}
    >
      {options.map((option, index) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={option.id === value}
          aria-label={option.label}
          title={option.label}
          tabIndex={index === focusIndex ? 0 : -1}
          disabled={disabled}
          {...stylex.props(
            s.swatch(option.value),
            size === "large" && s.largeSwatch,
            s.focusable,
            option.id === value && s.selected,
          )}
          onClick={() => onChange(option.id)}
          onKeyDown={(event) => move(event, index)}
        />
      ))}
    </div>
  )
}
