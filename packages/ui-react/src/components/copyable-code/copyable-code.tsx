import { styles as s0 } from "#components/copyable-code/copyable-code.stylex"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"
import { type UiTone } from "#internal/presentation/types"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import * as stylex from "@stylexjs/stylex"
import { Effect } from "effect"
import { useCallback, useRef, useState } from "react"

const COPIED_CONFIRMATION = "1500 millis"

export function CopyCodeButton({
  text,
  label,
  xstyle,
}: {
  readonly text: string
  readonly label: string
  readonly xstyle?: stylex.StyleXStyles
}) {
  const [copied, setCopied] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const attachButton = useCallback(
    (button: HTMLButtonElement | null) => {
      anchor.current = button
      if (button === null || !copied) return undefined
      const fiber = Effect.runFork(
        Effect.sleep(COPIED_CONFIRMATION).pipe(
          Effect.andThen(Effect.sync(() => setCopied(false))),
        ),
      )
      return () => fiber.interruptUnsafe()
    },
    [copied],
  )
  return (
    <>
      <button
        {...stylex.props(s0.copy, xstyle)}
        ref={attachButton}
        type="button"
        aria-label={label}
        onClick={() => {
          Effect.runFork(
            Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
              Effect.andThen(Effect.sync(() => setCopied(true))),
              Effect.ignore,
            ),
          )
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={12} tone="inherit" />
      </button>
      <Tooltip anchorRef={anchor} content={copied ? "Copied" : label} />
    </>
  )
}

export function CopyableCode({
  children,
  label,
}: {
  readonly children: string
  readonly label: string
}) {
  return (
    <span {...stylex.props(s0.chip)}>
      <code {...stylex.props(s0.code)}>{children}</code>
      <CopyCodeButton text={children} label={label} />
    </span>
  )
}

export function InstructionText({
  text,
  tone,
  size,
}: {
  readonly text: string
  readonly tone?: UiTone
  readonly size?: "body" | "label" | "caption" | "micro"
}) {
  return (
    <Text tone={tone} size={size}>
      {text.split("`").map((part, index) =>
        index % 2 === 1 ? (
          <CopyableCode key={index} label="Copy command">
            {part}
          </CopyableCode>
        ) : (
          part
        ),
      )}
    </Text>
  )
}
