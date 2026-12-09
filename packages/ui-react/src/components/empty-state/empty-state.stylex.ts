import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  empty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 40,
    textAlign: "center",
    minHeight: 160,
  },
})
