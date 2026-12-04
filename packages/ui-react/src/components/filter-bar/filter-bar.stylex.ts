import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
    minHeight: 28,
  },
})
