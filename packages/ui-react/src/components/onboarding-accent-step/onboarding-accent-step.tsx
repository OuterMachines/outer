import * as stylex from "@stylexjs/stylex"
import { messageForegroundColor } from "@outer/design-contract"
import { ColorSwatchPicker } from "#components/color-swatch-picker/color-swatch-picker"
import { Markdown } from "#components/markdown/markdown"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { MessageForm } from "#components/message-form/message-form"
import { styles } from "#components/onboarding-accent-step/onboarding-accent-step.stylex"

export function OnboardingAccentStep({
  options,
  value,
  onChange,
  onBack,
  onConfirm,
  disabled = false,
  loading = false,
  confirmDisabled = false,
}: {
  readonly options: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly value: string
  }>
  readonly value: string
  readonly onChange: (id: string) => void
  readonly onBack?: () => void
  readonly onConfirm?: () => void
  readonly disabled?: boolean
  readonly loading?: boolean
  readonly confirmDisabled?: boolean
}) {
  const selected = options.find((option) => option.id === value)
  return (
    <MessageForm label="Select accent color">
      <Markdown source="Choose your accent color." />
      <div {...stylex.props(styles.preview)} aria-label="Accent color preview">
        <div
          {...stylex.props(
            styles.bubble,
            styles.color(
              selected?.value ?? "#55c2fb",
              messageForegroundColor(selected?.value),
            ),
          )}
        >
          Make yourself at home.
        </div>
      </div>
      <ColorSwatchPicker
        label="Accent color"
        options={options}
        value={value}
        onChange={onChange}
        size="large"
        disabled={disabled}
      />
      <div {...stylex.props(styles.actions)}>
        <MessageConfirmation
          onBack={onBack}
          onConfirm={onConfirm}
          disabled={disabled}
          loading={loading}
          confirmDisabled={confirmDisabled}
        />
      </div>
    </MessageForm>
  )
}
