import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useId, type ReactNode } from "react"
import { Button } from "#components/button/button"
import { IconButton } from "#components/icon-button/icon-button"
import { Stack } from "#components/stack/stack"
import { SettingsVariantContext } from "#components/settings-group/settings-variant"
import { styles as s } from "#components/plugin-folders-dialog/plugin-folders-dialog.stylex"

export function Sheet({
  title,
  description,
  open,
  onOpenChange,
  children,
  actions,
  compact = false,
}: {
  readonly title: string
  readonly description?: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly children: ReactNode
  readonly actions?: ReactNode
  readonly compact?: boolean
}) {
  const id = useId()
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      purpose="info"
      padding={0}
      width={compact ? 366 : 480}
      aria-labelledby={id}
      {...(description === undefined
        ? {}
        : { "aria-describedby": `${id}-description` })}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div
        {...stylex.props(s.content, s.pinnedContent, modalSurface.landing)}
        tabIndex={-1}
        data-autofocus=""
      >
        <header {...stylex.props(s.header, s.pinned)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={id} {...stylex.props(s.title)}>
              {title}
            </h2>
            {description === undefined ? null : (
              <p id={`${id}-description`} {...stylex.props(s.description)}>
                {description}
              </p>
            )}
          </div>
          <IconButton
            icon="close"
            label={`Close ${title}`}
            native
            size="compact"
            onPress={() => onOpenChange(false)}
          />
        </header>
        <div ref={bodyRef} {...stylex.props(s.body, scrollEdgeFade(bodyEdges))}>
          <SettingsVariantContext value="page">
            {children}
          </SettingsVariantContext>
        </div>
        <footer {...stylex.props(s.footer, s.pinned, s.footerEnd)}>
          <Stack direction="row" gap="tight" align="center">
            {actions}
            <Button
              size="settings"
              variant="native"
              onPress={() => onOpenChange(false)}
            >
              Done
            </Button>
          </Stack>
        </footer>
      </div>
    </Dialog>
  )
}
