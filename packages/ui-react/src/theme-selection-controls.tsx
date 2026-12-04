import type {
  ThemeAppearance,
  ThemeProfileId,
  ThemeProfileName,
  ThemeSelection,
} from "@outer/design-contract"
import { Card } from "@astryxdesign/core/Card"
import { Grid } from "@astryxdesign/core/Grid"
import { Selector, type SelectorOptionData } from "@astryxdesign/core/Selector"
import { Text } from "@astryxdesign/core/Text"
import { VStack } from "@astryxdesign/core/VStack"
import * as stylex from "@stylexjs/stylex"
import { useId } from "react"

import { themeSelectionControlStyles as styles } from "#theme-selection-controls.stylex"

export type ThemeAppearanceSelection = ThemeSelection["appearance"]

export interface ThemeAppearanceChange {
  readonly appearance: ThemeAppearanceSelection
}

export interface ThemeAppearanceCardsProps {
  readonly value: ThemeAppearanceSelection
  readonly labels: Readonly<Record<ThemeAppearanceSelection, string>>
  readonly descriptions?: Partial<
    Readonly<Record<ThemeAppearanceSelection, string>>
  >
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
  readonly onChange: (change: ThemeAppearanceChange) => void
}

const appearanceOptions = ["system", "light", "dark"] as const

export function ThemeAppearanceCards({
  value,
  labels,
  descriptions,
  isDisabled = false,
  disabledMessage,
  onChange,
}: ThemeAppearanceCardsProps) {
  const groupName = useId()
  const disabledMessageId = useId()

  return (
    <fieldset
      {...stylex.props(styles.fieldset)}
      aria-describedby={
        isDisabled && disabledMessage !== undefined
          ? disabledMessageId
          : undefined
      }
      disabled={isDisabled}
    >
      <legend {...stylex.props(styles.legend)}>
        <Text type="label">Appearance</Text>
      </legend>
      <Grid columns={{ minWidth: 160, max: 3, repeat: "fit" }} gap={3}>
        {appearanceOptions.map((appearance) => {
          const isSelected = value === appearance
          const description = descriptions?.[appearance]
          return (
            <Card
              key={appearance}
              padding={4}
              xstyle={[
                styles.card,
                !isDisabled ? styles.cardInteractive : undefined,
                isSelected ? styles.cardSelected : undefined,
                isDisabled ? styles.cardDisabled : undefined,
              ]}
            >
              <label {...stylex.props(styles.label)}>
                <input
                  {...stylex.props(styles.radio)}
                  type="radio"
                  name={groupName}
                  value={appearance}
                  checked={isSelected}
                  onChange={() => onChange({ appearance })}
                />
                <VStack gap={1}>
                  <Text type="label" display="block">
                    {labels[appearance]}
                  </Text>
                  {description === undefined ? null : (
                    <Text type="supporting" display="block">
                      {description}
                    </Text>
                  )}
                </VStack>
              </label>
            </Card>
          )
        })}
      </Grid>
      {isDisabled && disabledMessage !== undefined ? (
        <div {...stylex.props(styles.disabledMessage)} id={disabledMessageId}>
          <Text type="supporting">{disabledMessage}</Text>
        </div>
      ) : null}
    </fieldset>
  )
}

export interface ThemeProfilePickerOption<A extends ThemeAppearance> {
  readonly id: ThemeProfileId
  readonly appearance: A
  readonly name: ThemeProfileName
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
}

export interface ThemeProfileSelectionChange<A extends ThemeAppearance> {
  readonly appearance: A
  readonly profileId: ThemeProfileId
}

export interface ThemeProfilePickerProps<A extends ThemeAppearance> {
  readonly appearance: A
  readonly label: string
  readonly description?: string
  readonly value: ThemeProfileId
  readonly options: readonly ThemeProfilePickerOption<A>[]
  readonly status?: {
    readonly type: "warning" | "error"
    readonly message: string
  }
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
  readonly onChange: (change: ThemeProfileSelectionChange<A>) => void
}

export function ThemeProfilePicker<A extends ThemeAppearance>({
  appearance,
  label,
  description,
  value,
  options,
  status,
  isDisabled,
  disabledMessage,
  onChange,
}: ThemeProfilePickerProps<A>) {
  const selectorOptions: SelectorOptionData[] = options.map((option) => ({
    value: option.id,
    label: option.name,
    disabled: option.isDisabled,
  }))

  return (
    <Selector
      label={label}
      description={description}
      value={value}
      options={selectorOptions}
      status={status}
      isDisabled={isDisabled}
      disabledMessage={disabledMessage}
      renderOption={(selectorOption: SelectorOptionData) => {
        const option = options.find(
          (candidate) => candidate.id === selectorOption.value,
        )
        if (option?.disabledMessage === undefined) {
          return option?.name ?? selectorOption.label ?? selectorOption.value
        }
        return (
          <VStack gap={0.5}>
            <Text type="label" display="block">
              {option.name}
            </Text>
            <Text type="supporting" display="block">
              {option.disabledMessage}
            </Text>
          </VStack>
        )
      }}
      onChange={(nextValue: string) => {
        const selected = options.find(
          (option) =>
            option.id === nextValue && option.appearance === appearance,
        )
        if (selected === undefined || selected.isDisabled === true) return
        onChange({ appearance, profileId: selected.id })
      }}
    />
  )
}
