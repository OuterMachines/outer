import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  track: {
    position: "relative",
    flexShrink: 0,
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
    boxShadow: `inset 0 0 0 0.5px color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
  },
  fill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: t.accentBase,
    transitionProperty: "width",
    transitionDuration: {
      default: "240ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: "ease-out",
  },
  width: (width: number) => ({ width }),
  filled: (percent: number) => ({ width: `${percent}%` }),
})
