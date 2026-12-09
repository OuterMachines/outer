import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  plain: {
    width: "auto",
    paddingInline: 2,
    gap: 6,
  },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: "150ms",
    transitionTimingFunction: "ease-out",
  },
  disclosure: {
    width: "100%",
    justifyContent: "flex-start",
    paddingInline: 8,
    border: 0,
    borderRadius: 8,
    height: 28,
    gap: 8,
  },
})
