import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  signal: {
    display: "inline-flex",
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: "currentColor",
  },
})
