import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const appear = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "translateY(0)" },
})

export const styles = stylex.create({
  page: {
    boxSizing: "border-box",
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 28,
    padding: 32,
    overflowY: "auto",
    backgroundColor: "transparent",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    textAlign: "center",
    animationName: appear,
    animationDuration: {
      default: "320ms",
      "@media (prefers-reduced-motion: reduce)": "1ms",
    },
    animationTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
    animationFillMode: "both",
  },
  title: {
    margin: 0,
    fontSize: 22,
    lineHeight: "30px",
    fontWeight: 600,
    letterSpacing: "-0.4px",
  },
})
