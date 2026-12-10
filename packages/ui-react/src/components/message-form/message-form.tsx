import * as stylex from "@stylexjs/stylex"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import {
  useId,
  type FormEventHandler,
  type InputHTMLAttributes,
  type KeyboardEventHandler,
  type ReactNode,
} from "react"
import { styles } from "#components/message-form/message-form.stylex"
import { SecretInput } from "#components/secret-input/secret-input"

export function MessageForm({
  label,
  children,
  onSubmit,
  onInput,
  onKeyDown,
  noValidate,
  width = "regular",
  docked = false,
}: {
  readonly label: string
  readonly children: ReactNode
  readonly onSubmit?: FormEventHandler<HTMLFormElement>
  readonly onInput?: FormEventHandler<HTMLFormElement>
  readonly onKeyDown?: KeyboardEventHandler<HTMLFormElement>
  readonly noValidate?: boolean
  readonly width?: "regular" | "wide"
  /** Renders flush inside a Unified Card message footer at full card width. */
  readonly docked?: boolean
}) {
  return (
    <form
      {...stylex.props(
        styles.form,
        width === "wide" && styles.wide,
        docked && styles.docked,
      )}
      aria-label={label}
      noValidate={noValidate}
      onInput={onInput}
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit?.(event)
      }}
    >
      {children}
    </form>
  )
}

export function MessageFormField({
  label,
  error,
  type,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  readonly label: string
  readonly error?: string
}) {
  const errorId = useId()
  return (
    <label {...stylex.props(styles.field)}>
      <span {...stylex.props(styles.label)}>{label}</span>
      <Tooltip
        content={
          error ? (
            <span id={errorId} {...stylex.props(styles.error)} role="alert">
              {error}
            </span>
          ) : null
        }
        isOpen={Boolean(error)}
        focusTrigger="never"
        placement="below"
        alignment="start"
      >
        {type === "password" ? (
          <SecretInput
            {...input}
            label={label}
            xstyle={styles.input}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : input["aria-describedby"]}
          />
        ) : (
          <input
            {...input}
            {...stylex.props(styles.input)}
            type={type}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : input["aria-describedby"]}
          />
        )}
      </Tooltip>
    </label>
  )
}
