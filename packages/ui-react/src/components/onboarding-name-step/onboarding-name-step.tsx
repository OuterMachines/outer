import * as stylex from "@stylexjs/stylex"
import { Markdown } from "#components/markdown/markdown"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import {
  MessageForm,
  MessageFormField,
} from "#components/message-form/message-form"
import { styles } from "#components/onboarding-name-step/onboarding-name-step.stylex"

export function OnboardingNameStep({
  name,
  onNameChange,
  nameError,
  onConfirm,
  confirmed,
}: {
  readonly name: string
  readonly onNameChange: (name: string) => void
  readonly nameError?: string
  readonly onConfirm: () => void
  readonly confirmed: boolean
}) {
  return (
    <MessageForm label="Your name" noValidate onSubmit={onConfirm}>
      <Markdown source="What should we call you?" />
      <MessageFormField
        label="Your name"
        name="personName"
        value={name}
        onChange={(event) => onNameChange(event.currentTarget.value)}
        placeholder="First name or nickname"
        maxLength={80}
        error={nameError}
        disabled={confirmed}
        autoComplete="given-name"
      />
      <div {...stylex.props(styles.actions)}>
        <MessageConfirmation
          submit
          disabled={confirmed}
          confirmLabel={confirmed ? "Confirmed" : "Confirm"}
        />
      </div>
    </MessageForm>
  )
}
