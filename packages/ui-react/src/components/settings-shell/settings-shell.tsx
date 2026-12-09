import { type ReactNode, useCallback } from "react"
import * as stylex from "@stylexjs/stylex"
import { IconButton } from "#components/icon-button/icon-button"
import { styles } from "#components/settings-shell/settings-shell.stylex"

export function SettingsShell({
  children,
  onClose,
  label = "Settings",
}: {
  readonly children: ReactNode
  readonly onClose?: () => void
  readonly label?: string
}) {
  const open = onClose !== undefined
  const focus = useCallback(
    (node: HTMLDivElement | null) => {
      if (open) node?.focus({ preventScroll: true })
    },
    [open],
  )
  return (
    <div
      {...stylex.props(styles.root)}
      ref={focus}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !onClose) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      {children}
      {onClose ? (
        <div {...stylex.props(styles.close)}>
          <IconButton
            icon="close"
            label={`Close ${label}`}
            onPress={onClose}
            round
          />
        </div>
      ) : null}
    </div>
  )
}
