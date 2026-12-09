import * as stylex from "@stylexjs/stylex"
import { useState, type InputHTMLAttributes } from "react"
import { styles } from "#components/secret-input/secret-input.stylex"
import { Icon } from "#components/icon/icon"

export function SecretInput({
  label,
  xstyle,
  ...input
}: Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "className" | "style"
> & {
  readonly label: string
  readonly xstyle?: stylex.StyleXStyles
}) {
  const [revealed, setRevealed] = useState(false)
  const action = revealed ? `Hide ${label}` : `Show ${label}`
  return (
    <span {...stylex.props(styles.frame)}>
      <input
        {...input}
        {...stylex.props(xstyle, styles.input)}
        type={revealed ? "text" : "password"}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={action}
        title={action}
        aria-pressed={revealed}
        {...stylex.props(styles.toggle)}
        onPointerDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault()
          setRevealed(!revealed)
        }}
      >
        <Icon name={revealed ? "eye-off" : "eye"} size={16} tone="inherit" />
      </button>
    </span>
  )
}
