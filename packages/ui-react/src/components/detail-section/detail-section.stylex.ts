import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingBlock: 8,
  },
  sectionHeader: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
})
