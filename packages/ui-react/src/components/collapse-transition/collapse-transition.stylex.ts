import * as stylex from "@stylexjs/stylex"

const DURATION = {
  default: "220ms",
  "@media (prefers-reduced-motion: reduce)": "0s",
}
const EASING = "cubic-bezier(0.2, 0, 0, 1)"

export const styles = stylex.create({
  track: {
    display: "flex",
    width: "var(--outer-collapse-width, max-content)",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    flexShrink: 0,
  },
  opening: {
    animationName: stylex.keyframes({ from: { width: 0 } }),
    animationDuration: DURATION,
    animationTimingFunction: EASING,
    animationFillMode: "both",
  },
  closing: {
    animationName: stylex.keyframes({ to: { width: 0 } }),
    animationDuration: DURATION,
    animationTimingFunction: EASING,
    animationFillMode: "forwards",
    pointerEvents: "none",
  },
  fadingOpen: {
    animationName: stylex.keyframes({
      from: { opacity: 0 },
      to: { opacity: 1 },
    }),
    animationDuration: DURATION,
    animationTimingFunction: EASING,
    animationFillMode: "both",
  },
  fadingClosed: {
    animationName: stylex.keyframes({
      from: { opacity: 1 },
      to: { opacity: 0 },
    }),
    animationDuration: DURATION,
    animationTimingFunction: EASING,
    animationFillMode: "forwards",
    pointerEvents: "none",
  },
  cell: {
    display: "flex",
    width: "max-content",
    flexShrink: 0,
    minWidth: 0,
    minHeight: 0,
    height: "100%",
  },
  trackAnimating: { overflow: "hidden" },
  trackEnd: { justifyContent: "flex-end" },
})
