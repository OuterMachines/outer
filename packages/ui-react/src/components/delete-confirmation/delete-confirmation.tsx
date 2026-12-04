import * as stylex from "@stylexjs/stylex"
import { Button } from "#components/button/button"
import { styles } from "#components/delete-confirmation/delete-confirmation.stylex"

export interface DeleteConfirmationProps {
  readonly message: string
  readonly detail: string
  readonly confirmLabel: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function DeleteConfirmation({
  message,
  detail,
  confirmLabel,
  onConfirm,
  onCancel,
  pending = false,
}: DeleteConfirmationProps & { readonly pending?: boolean }) {
  return (
    <span {...stylex.props(styles.strip)} role="alert">
      <span {...stylex.props(styles.copy)}>
        <span {...stylex.props(styles.question)}>{message}</span>
        <span {...stylex.props(styles.detail)}>{detail}</span>
      </span>
      <span {...stylex.props(styles.actions)}>
        <Button
          variant="ghost"
          size="settings"
          disabled={pending}
          onPress={onCancel}
        >
          Cancel
        </Button>
        <button
          type="button"
          disabled={pending}
          onClick={onConfirm}
          {...stylex.props(styles.delete)}
        >
          {confirmLabel}
        </button>
      </span>
    </span>
  )
}
