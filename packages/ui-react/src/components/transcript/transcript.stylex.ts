import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  transcript: { display: "flex", flexDirection: "column", gap: 20 },
  gap: (value: number) => ({ gap: value }),
  windowed: { display: "block" },
  row: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    minWidth: 0,
  },
  rowGapAbove: (value: number) => ({ paddingTop: value }),
  rowHeight: (value: number) => ({ height: value }),
})
