import * as stylex from "@stylexjs/stylex"

const breathe = stylex.keyframes({
  "0%, 100%": { transform: "scaleY(0.45)" },
  "50%": { transform: "scaleY(1.12)" },
})

export const styles = stylex.create({
  frame: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  frameSize: (size: number, gap: number) => ({
    width: size,
    height: size,
    gap,
  }),
  bar: {
    flexShrink: 0,
    backgroundColor: "currentColor",
    willChange: "transform",
    animationName: breathe,
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationPlayState: {
      default: "running",
      "@media (prefers-reduced-motion: reduce)": "paused",
    },
  },
  barSize: (width: number, height: number, radius: string) => ({
    width,
    height,
    borderRadius: radius,
  }),
  barTiming: (duration: string, delay: string) => ({
    animationDuration: duration,
    animationDelay: delay,
  }),
})
