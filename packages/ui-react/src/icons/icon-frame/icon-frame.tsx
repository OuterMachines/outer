import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"
import type { IconProps } from "#icons/types"
import { styles } from "#icons/icon-frame/icon-frame.stylex"
import { styles as tones } from "#internal/presentation/primitives.stylex"

export function IconFrame({
  size = 18,
  tone = "muted",
  label,
  viewBox,
  children,
}: IconProps & {
  readonly viewBox: string
  readonly children: ReactNode
}) {
  return (
    <svg
      {...stylex.props(styles.icon, tone !== "inherit" && tones[tone])}
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      role={label === undefined ? undefined : "img"}
      focusable="false"
    >
      {children}
    </svg>
  )
}
