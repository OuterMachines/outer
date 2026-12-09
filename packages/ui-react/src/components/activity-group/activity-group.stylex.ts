import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  group: { display: "flex", flexDirection: "column", gap: 4 },
  groupHeader: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 22,
    paddingInline: 8,
  },
})
