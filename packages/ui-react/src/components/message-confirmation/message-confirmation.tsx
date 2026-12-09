import * as stylex from "@stylexjs/stylex"
import { Button } from "#components/button/button"
import { styles } from "#components/message-confirmation/message-confirmation.stylex"

export function MessageConfirmation({
  onConfirm,
  onBack,
  disabled = false,
  submit = false,
  confirmLabel = "Confirm",
  confirmDisabled = false,
  loading = false,
  loadingLabel,
}: {
  readonly onConfirm?: () => void
  readonly onBack?: () => void
  readonly disabled?: boolean
  readonly submit?: boolean
  readonly confirmLabel?: string
  readonly confirmDisabled?: boolean
  readonly loading?: boolean
  readonly loadingLabel?: string
}) {
  return (
    <div {...stylex.props(styles.actions)}>
      {onBack === undefined ? null : (
        <Button size="card" onPress={onBack} disabled={disabled || loading}>
          Back
        </Button>
      )}
      <Button
        type={submit ? "submit" : "button"}
        label={confirmLabel}
        size="card"
        variant="solid"
        onPress={onConfirm}
        disabled={disabled || confirmDisabled}
        loading={loading}
        loadingLabel={loadingLabel}
      >
        {confirmLabel}
      </Button>
    </div>
  )
}
