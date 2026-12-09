import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"

import { styles } from "#components/window-background/window-background.stylex"

export function WindowBackground({
  label,
  children,
  testId,
  opaque = false,
}: {
  readonly label: string
  readonly children?: ReactNode
  readonly testId?: string
  readonly opaque?: boolean
}) {
  return (
    <main
      {...stylex.props(styles.root, opaque && styles.opaque)}
      aria-label={label}
      data-outer-window-background={opaque ? "opaque" : "material"}
      data-testid={testId}
    >
      {children}
    </main>
  )
}
