import * as stylex from "@stylexjs/stylex"
import { useRef, useState } from "react"
import { Avatar } from "#components/avatar/avatar"
import {
  MessageForm,
  MessageFormField,
} from "#components/message-form/message-form"
import { MessageConfirmation } from "#components/message-confirmation/message-confirmation"
import { Text } from "#components/text/text"
import { styles } from "#components/onboarding-bot-step/onboarding-bot-step.stylex"

export function OnboardingBotStep({
  name,
  avatar,
  onNameChange,
  onAvatarChange,
  nameError,
  avatarError,
  onBack,
  onConfirm,
  confirmed,
}: {
  readonly name: string
  readonly avatar: string
  readonly onNameChange: (name: string) => void
  readonly onAvatarChange: (file: File) => void
  readonly nameError?: string
  readonly avatarError?: string
  readonly onBack: () => void
  readonly onConfirm: () => void
  readonly confirmed: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  return (
    <MessageForm label="Set up your bot" noValidate onSubmit={onConfirm}>
      <MessageFormField
        label="Bot name"
        name="botName"
        value={name}
        onChange={(event) => onNameChange(event.currentTarget.value)}
        placeholder="Otto"
        maxLength={80}
        error={nameError}
        disabled={confirmed}
        autoComplete="off"
      />
      <div {...stylex.props(styles.field)}>
        <Text size="micro" tone="subtle">
          Bot avatar
        </Text>
        <button
          type="button"
          aria-label="Upload bot avatar"
          disabled={confirmed}
          onClick={() => input.current?.click()}
          {...stylex.props(
            styles.dropZone,
            dragging && !confirmed && styles.dragging,
          )}
          onDragEnter={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault()
            event.stopPropagation()
            if (confirmed) return
            dragDepth.current += 1
            setDragging(true)
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = confirmed ? "none" : "copy"
          }}
          onDragLeave={(event) => {
            event.stopPropagation()
            dragDepth.current = Math.max(0, dragDepth.current - 1)
            if (dragDepth.current === 0) setDragging(false)
          }}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            dragDepth.current = 0
            setDragging(false)
            if (confirmed) return
            const file = event.dataTransfer.files[0]
            if (file) onAvatarChange(file)
          }}
        >
          <span {...stylex.props(styles.preview)}>
            <Avatar name={name.trim() || "Otto"} src={avatar} size="profile" />
          </span>
          <span {...stylex.props(styles.copy)}>
            <Text size="caption">
              {dragging && !confirmed ? "Drop photo here" : "Drop a photo here"}
            </Text>
            <Text size="micro" tone="subtle">
              or click to upload
            </Text>
          </span>
          <Text size="micro" tone="subtle">
            PNG, JPG, WebP or GIF · Up to 5 MB
          </Text>
        </button>
        <input
          ref={input}
          type="file"
          hidden
          aria-label="Bot avatar"
          accept="image/png,image/jpeg,image/webp,image/gif"
          disabled={confirmed}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file) onAvatarChange(file)
          }}
        />
        {avatarError ? (
          <span role="alert" {...stylex.props(styles.error)}>
            {avatarError}
          </span>
        ) : null}
      </div>
      <div {...stylex.props(styles.actions)}>
        <MessageConfirmation
          submit
          disabled={confirmed}
          onBack={onBack}
          confirmLabel={confirmed ? "Confirmed" : "Confirm"}
        />
      </div>
    </MessageForm>
  )
}
