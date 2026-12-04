import { styles as s0 } from "#components/search-field/search-field.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { type UiIconName } from "#icons/types"
import type { Ref } from "react"

export type SearchFieldAction = {
  readonly icon: UiIconName
  readonly label: string
  readonly onPress?: () => void
}

export function SearchField({
  label,
  value,
  onValueChange,
  startAction,
  inputRef,
  onFocus,
  size = "regular",
  presentation = "default",
}: {
  readonly label: string
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly startAction?: SearchFieldAction
  readonly inputRef?: Ref<HTMLInputElement>
  readonly onFocus?: () => void
  readonly presentation?: "default" | "settings" | "glass"
  readonly size?: "regular" | "touch"
}) {
  return (
    <div
      {...stylex.props(
        s0.inputWrap,
        size !== "touch" && presentation !== "settings" && p0.glassField,
        size === "touch" && s0.touchInput,
        presentation === "settings" && s0.settingsInput,
        presentation === "glass" && s0.glassInput,
      )}
    >
      {startAction === undefined ? (
        <Icon name="search" size={size === "touch" ? 20 : 14} tone="muted" />
      ) : (
        <button
          {...stylex.props(s0.startAction)}
          type="button"
          aria-label={startAction.label}
          onClick={startAction.onPress}
        >
          <Icon
            name={startAction.icon}
            size={size === "touch" ? 20 : 14}
            tone="inherit"
          />
        </button>
      )}
      <input
        {...stylex.props(s0.input, size === "touch" && s0.touchText)}
        type="search"
        ref={inputRef}
        onFocus={onFocus}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
      {value === "" ? null : (
        <button
          {...stylex.props(s0.startAction)}
          type="button"
          aria-label={`Clear ${label.toLowerCase()}`}
          onClick={() => onValueChange("")}
        >
          <Icon name="close" size={size === "touch" ? 18 : 12} tone="inherit" />
        </button>
      )}
    </div>
  )
}
