import { styles as s0 } from "#components/status-indicator/status-indicator.stylex"
import { styles as s1 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { type UiSignal } from "#internal/presentation/types"

export function StatusIndicator({
  signal,
  label,
}: {
  readonly signal: UiSignal
  readonly label: string
}) {
  const tone =
    signal === "unread"
      ? "accent"
      : signal === "attention"
        ? "attention"
        : signal === "error"
          ? "critical"
          : signal === "complete"
            ? "positive"
            : "muted"
  return (
    <span {...stylex.props(s0.signal, s1[tone])} role="img" aria-label={label}>
      {signal === "unread" || signal === "attention" ? (
        <span {...stylex.props(s0.dot)} />
      ) : (
        <Icon
          name={
            signal === "running"
              ? "running"
              : signal === "complete"
                ? "check"
                : "alert"
          }
          tone={tone}
          size={16}
        />
      )}
    </span>
  )
}
