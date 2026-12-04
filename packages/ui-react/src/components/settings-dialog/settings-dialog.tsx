import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useState } from "react"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as s } from "#components/settings-dialog/settings-dialog.stylex"

export function SettingsDialog({
  label = "Settings",
  sidebar,
  children,
  onClose,
}: {
  readonly label?: string
  readonly sidebar: ReactNode
  readonly children: ReactNode
  readonly onClose: () => void
}) {
  const [listShown, setListShown] = useState(false)
  return (
    <Dialog
      isOpen
      onOpenChange={(open: boolean) => {
        if (!open) onClose()
      }}
      purpose="info"
      padding={0}
      width={1040}
      maxHeight="calc(100dvh - 32px)"
      aria-label={label}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.layout)}>
        <div
          {...stylex.props(s.sidebar, !listShown && s.narrowHidden)}
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("[data-outer-sidebar-navigation] button")
            )
              setListShown(false)
          }}
        >
          {sidebar}
        </div>
        <div {...stylex.props(s.content, listShown && s.narrowHidden)}>
          <button
            {...stylex.props(s.back)}
            type="button"
            onClick={() => setListShown(true)}
          >
            <Icon name="back" size={16} tone="inherit" />
            {label}
          </button>
          <div {...stylex.props(s.contentBody)}>{children}</div>
        </div>
      </div>
      <div {...stylex.props(s.close)}>
        <IconButton
          icon="close"
          label={`Close ${label.toLowerCase()}`}
          round
          material
          onPress={onClose}
        />
      </div>
    </Dialog>
  )
}
