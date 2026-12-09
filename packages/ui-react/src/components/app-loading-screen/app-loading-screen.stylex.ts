import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  frame: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    backgroundColor: "var(--outer-loading-tint)",
  },
})
