import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  actions: { paddingTop: 12 },
  preview: {
    display: "flex",
    justifyContent: "flex-end",
    paddingBlock: 16,
  },
  bubble: {
    paddingBlock: 10,
    paddingInline: 16,
    borderRadius: 20,
    fontSize: 13,
    lineHeight: "20px",
    transitionProperty: "background-color, color",
    transitionDuration: "400ms",
    transitionTimingFunction: "ease",
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0ms" },
  },
  color: (background: string, foreground: string) => ({
    backgroundColor: background,
    color: foreground,
  }),
})
