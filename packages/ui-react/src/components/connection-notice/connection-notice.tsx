import { Button } from "#components/button/button"
import { styles } from "#components/connection-notice/connection-notice.stylex"
import { RunningIcon } from "#icons/running/running"
import * as stylex from "@stylexjs/stylex"

export function ConnectionNotice({
  title,
  detail,
  retryLabel = "Retry now",
  onRetry,
  testId,
}: {
  readonly title: string
  readonly detail?: string
  readonly retryLabel?: string
  readonly onRetry?: () => void
  readonly testId?: string
}) {
  return (
    <div
      {...stylex.props(styles.notice)}
      role="status"
      aria-live="polite"
      data-testid={testId}
    >
      <span {...stylex.props(styles.spinner)}>
        <RunningIcon size={14} tone="muted" />
      </span>
      <div {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.title)}>{title}</span>
        {detail === undefined ? null : (
          <span {...stylex.props(styles.detail)}>{detail}</span>
        )}
      </div>
      {onRetry === undefined ? null : (
        <Button variant="ghost" onPress={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  )
}
