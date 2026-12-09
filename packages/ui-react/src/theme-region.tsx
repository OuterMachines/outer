import * as stylex from "@stylexjs/stylex"
import { createElement, forwardRef, type ReactNode } from "react"

import { themeRegionStyles as styles } from "#theme-region.stylex"

export type OuterThemeRegionSurface = "canvas" | "chrome" | "raised" | "sunken"

export type OuterThemeRegionElement =
  | "div"
  | "section"
  | "main"
  | "aside"
  | "header"
  | "footer"
  | "nav"

export interface OuterThemeRegionProps {
  readonly surface: OuterThemeRegionSurface
  readonly as?: OuterThemeRegionElement
  readonly children?: ReactNode
  readonly id?: string
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
  readonly "aria-describedby"?: string
  readonly "data-testid"?: string
}

export const OuterThemeRegion = forwardRef<HTMLElement, OuterThemeRegionProps>(
  function OuterThemeRegion(
    {
      surface,
      as = "div",
      children,
      id,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      "data-testid": testId,
    },
    ref,
  ) {
    return createElement(
      as,
      {
        ...stylex.props(
          styles.root,
          surface === "canvas" && styles.canvas,
          surface === "chrome" && styles.chrome,
          surface === "raised" && styles.raised,
          surface === "sunken" && styles.sunken,
        ),
        ref,
        id,
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledBy,
        "aria-describedby": ariaDescribedBy,
        "data-testid": testId,
      },
      children,
    )
  },
)
