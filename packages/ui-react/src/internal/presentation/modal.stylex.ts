import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  surface: {
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
    borderRadius: 14,
    backgroundColor: `light-dark(${t.surfaceRaisedFallback}, color-mix(in srgb, ${t.surfaceRaisedFallback} 93%, ${t.foregroundBase} 7%))`,
    boxShadow:
      "inset 0 1px 0 light-dark(rgb(255 255 255 / 0%), rgb(255 255 255 / 5%)), 0 0 0 0.5px light-dark(rgb(0 0 0 / 0%), rgb(0 0 0 / 30%)), 0 24px 64px light-dark(rgb(0 0 0 / 16%), rgb(0 0 0 / 40%))",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
  },
  landing: { outline: "none" },
  fadeAbove: {
    maskImage: "linear-gradient(to bottom, transparent, black 24px)",
  },
  fadeBelow: {
    maskImage: "linear-gradient(to top, transparent, black 24px)",
  },
  fadeBoth: {
    maskImage:
      "linear-gradient(to bottom, transparent, black 24px, black calc(100% - 24px), transparent)",
  },
})
