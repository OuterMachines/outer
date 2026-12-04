import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  scroll: {
    overflow: "auto",
    minWidth: 0,
    minHeight: 0,
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
  },
})
