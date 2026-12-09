import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  event: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 24,
    flexWrap: "wrap",
  },
  eventIcon: {
    width: 32,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
})
