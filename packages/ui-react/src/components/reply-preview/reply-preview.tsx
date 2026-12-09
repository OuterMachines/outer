import { styles as s0 } from "#components/reply-preview/reply-preview.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"

export function ReplyPreview({
  sender,
  timestamp,
  kind = "reply",
  children,
  onPress,
  onDismiss,
}: {
  readonly sender: string
  readonly timestamp: string
  readonly kind?: "reply" | "quote"
  readonly onPress?: () => void
  readonly onDismiss?: () => void
  readonly children: ReactNode
}) {
  const attached = onDismiss === undefined
  const quote = (
    <button
      type="button"
      onClick={onPress}
      {...stylex.props(s0.quote, attached && s0.attachedQuote)}
      aria-label={
        kind === "quote"
          ? `Quoting ${sender}, ${timestamp}`
          : `Replying to ${sender}, ${timestamp}`
      }
    >
      {attached ? null : (
        <span {...stylex.props(s0.arrow)} aria-hidden="true">
          <Icon name="reply" size={14} tone="inherit" />
        </span>
      )}
      <span {...stylex.props(s0.excerpt, attached && s0.attachedExcerpt)}>
        {children}
      </span>
    </button>
  )
  if (attached) return quote
  return (
    <div {...stylex.props(s0.pending)}>
      {quote}
      <IconButton
        icon="close"
        label={
          kind === "quote"
            ? `Stop quoting ${sender}`
            : `Stop replying to ${sender}`
        }
        round
        onPress={onDismiss}
      />
    </div>
  )
}
