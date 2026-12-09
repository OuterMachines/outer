import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  largeGroup: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 10,
    justifyItems: "center",
  },
  largeSwatch: { width: 32, height: 32, maxWidth: "100%", borderRadius: 999 },
  group: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  swatch: (color: string) => ({
    boxSizing: "border-box",
    width: 18,
    height: 18,
    flexShrink: 0,
    padding: 0,
    borderRadius: 9,
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: color,
    cursor: "pointer",
  }),
  selected: { borderColor: t.foregroundBase },
  focusable: {
    ":focus-visible": {
      outlineWidth: 2,
      outlineStyle: "solid",
      outlineColor: t.focusRing,
      outlineOffset: 2,
    },
    ":disabled": { cursor: "default", opacity: 0.5 },
  },
})
