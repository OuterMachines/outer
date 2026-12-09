import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  gapNone: { gap: 0 },
  gapRelaxed: { gap: 16 },
  gapSection: { gap: 24 },
  start: { alignItems: "flex-start" },
  between: { justifyContent: "space-between" },
  end: { justifyContent: "flex-end" },
  alignCenter: { alignItems: "center" },
  justifyCenter: { justifyContent: "center" },
  wrap: { flexWrap: "wrap" },
})
