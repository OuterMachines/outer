import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  mask: (url: string, size: number | "100%") => ({
    display: "inline-block",
    position: "relative",
    overflow: "hidden",
    flexShrink: 0,
    width: size,
    height: size,
    maskImage: `url(${url})`,
    maskSize: "contain",
    maskPosition: "center",
    maskRepeat: "no-repeat",
    verticalAlign: "middle",
    color: {
      default: `var(--outer-identity-accent, ${t.accentBase})`,
      "@media (forced-colors: active)": "CanvasText",
    },
  }),
  tint: (color: string) => ({
    color: {
      default: color,
      "@media (forced-colors: active)": "CanvasText",
    },
  }),
  fill: {
    position: "absolute",
    inset: 0,
    backgroundColor: "currentColor",
  },
  dimmed: {
    opacity: {
      default: 0.32,
      "@media (prefers-reduced-motion: reduce)": 0.65,
      "@media (forced-colors: active)": 1,
    },
  },
  sweep: {
    position: "absolute",
    inset: 0,
    backgroundImage:
      "linear-gradient(110deg, transparent 20%, currentColor 50%, transparent 80%)",
    opacity: 0.8,
    animationName: stylex.keyframes({
      "0%": { transform: "translateX(-140%)" },
      "15%": { transform: "translateX(-140%)" },
      "75%": { transform: "translateX(140%)" },
      "100%": { transform: "translateX(140%)" },
    }),
    animationDuration: "2.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    "@media (prefers-reduced-motion: reduce)": {
      display: "none",
      animationName: "none",
    },
    "@media (forced-colors: active)": {
      display: "none",
      animationName: "none",
    },
  },
})
