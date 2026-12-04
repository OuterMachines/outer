import { styles } from "#components/app-loading-screen/app-loading-screen.stylex"
import { LogoLoader } from "#components/logo-loader/logo-loader"
import { WindowBackground } from "#components/window-background/window-background"
import { styles as frame } from "#components/workspace-layout/workspace-layout.stylex"
import * as stylex from "@stylexjs/stylex"

export function AppLoadingScreen({
  label = "Connecting to Gateway",
  motion = "shimmer",
  testId,
}: {
  readonly label?: string
  readonly motion?: "shimmer" | "static"
  readonly testId?: string
}) {
  return (
    <WindowBackground label="Outer" testId={testId}>
      <div {...stylex.props(styles.frame)}>
        <div
          {...stylex.props(frame.titlebarDragLayer)}
          data-outer-window-drag-layer="native-titlebar"
          aria-hidden="true"
        />
        <LogoLoader startup label={label} motion={motion} />
      </div>
    </WindowBackground>
  )
}
