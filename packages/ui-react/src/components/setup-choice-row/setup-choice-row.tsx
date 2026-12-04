import * as stylex from "@stylexjs/stylex"
import { Selector } from "@astryxdesign/core/Selector"
import type { ReactNode } from "react"
import { styles as s } from "#components/setup-choice-row/setup-choice-row.stylex"

export function SetupChoiceRow({
  title,
  description,
  value,
  choices,
  disabled,
  searchable = false,
  onValueChange,
}: {
  readonly title: string
  readonly description: string
  readonly value: string
  readonly choices: ReadonlyArray<{
    readonly value: string
    readonly label: string
    readonly icon?: ReactNode
    readonly disabled?: boolean
  }>
  readonly disabled?: boolean
  readonly searchable?: boolean
  readonly onValueChange: (value: string) => void
}) {
  const selected = choices.find((choice) => choice.value === value)
  return (
    <li {...stylex.props(s.row)}>
      <div {...stylex.props(s.text)}>
        <span {...stylex.props(s.title)}>{title}</span>
        <span {...stylex.props(s.description)}>{description}</span>
      </div>
      <div {...stylex.props(s.picker)}>
        <Selector
          label={title}
          isLabelHidden
          value={value}
          isDisabled={disabled}
          onChange={onValueChange}
          options={choices.map((choice) => ({
            value: choice.value,
            label: choice.label,
            icon: choice.icon,
            disabled: choice.disabled,
          }))}
          startIcon={selected?.icon}
          placeholder="Choose…"
          hasSearch={searchable}
          width="100%"
          variant="ghost"
          size="md"
          xstyle={s.trigger}
        />
      </div>
    </li>
  )
}
