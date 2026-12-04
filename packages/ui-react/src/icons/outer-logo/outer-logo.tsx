import * as stylex from "@stylexjs/stylex"
import logoUrl from "@outer/ui-react/outer-logo.png"

import { styles } from "#icons/outer-logo/outer-logo.stylex"

export const OUTER_LOGO_URL = logoUrl

export function OuterLogo({
  size = 96,
  label,
  shimmer = false,
  color,
}: {
  readonly size?: number | "100%"
  readonly label?: string
  readonly shimmer?: boolean
  readonly color?: string
}) {
  return (
    <span
      {...stylex.props(
        styles.mask(OUTER_LOGO_URL, size),
        color !== undefined && styles.tint(color),
      )}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      data-outer-logo=""
    >
      <span {...stylex.props(styles.fill, shimmer && styles.dimmed)} />
      {shimmer ? (
        <span {...stylex.props(styles.sweep)} data-outer-logo-shimmer="" />
      ) : null}
    </span>
  )
}
