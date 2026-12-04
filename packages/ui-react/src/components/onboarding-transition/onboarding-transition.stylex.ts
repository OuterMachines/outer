import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  frame: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    minHeight: 0,
    flex: 1,
  },
  leaving: { display: "none" },
})
