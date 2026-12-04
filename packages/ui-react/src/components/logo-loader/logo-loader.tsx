import * as stylex from "@stylexjs/stylex"

import { styles } from "#components/logo-loader/logo-loader.stylex"
import { OuterLogo } from "#icons/outer-logo/outer-logo"

/**
 * The default loading state: the shimmering Outer logo centred in whatever
 * region is waiting, with the reason read to assistive technology. The app
 * boots with it and Surfaces show it while their record loads.
 */
export function LogoLoader({
  label,
  size = 96,
  motion = "shimmer",
  cover = false,
  testId,
  startup = false,
}: {
  readonly label: string
  readonly size?: number
  readonly motion?: "shimmer" | "static"
  /** Fill the region by absolute placement instead of flexing within it. */
  readonly cover?: boolean
  readonly testId?: string
  readonly startup?: boolean
}) {
  return (
    <div
      {...stylex.props(
        styles.loader,
        cover && styles.cover,
        startup && styles.startupAnchor,
      )}
      data-testid={testId}
    >
      <OuterLogo size={size} shimmer={motion === "shimmer"} />
      <span {...stylex.props(styles.label)} role="status" aria-live="polite">
        {label}
      </span>
    </div>
  )
}
