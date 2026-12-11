import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const indeterminateSlide = stylex.keyframes({
  "0%": { transform: "translateX(-110%)" },
  "100%": { transform: "translateX(300%)" },
})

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
  fullWidth: {
    width: "100%",
    flexShrink: 1,
  },
  fill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: t.accentBase,
    transitionProperty: "width, background-color",
    transitionDuration: {
      default: "240ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: "ease-out",
  },
  positive: {
    backgroundColor: t.positiveSolid,
  },
  critical: {
    backgroundColor: t.criticalSolid,
  },
  indeterminate: {
    width: "38%",
    animationName: {
      default: indeterminateSlide,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.25s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  width: (width: number) => ({ width }),
  filled: (percent: number) => ({ width: `${percent}%` }),
})
