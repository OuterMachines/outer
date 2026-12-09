import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    width: "100%",
    minWidth: 0,
    flexShrink: 0,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: 20,
    paddingInline: 4,
  },
  viewAll: {
    appearance: "none",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: { default: t.foregroundSubtle, ":hover": t.foregroundBase },
    fontFamily: t.fontUiFamily,
    fontSize: 11,
    lineHeight: "14px",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    outlineOffset: 2,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@container (max-width: 620px)": "minmax(0, 1fr)",
      "@media (max-width: 600px)": "minmax(0, 1fr)",
    },
    columnGap: 24,
    rowGap: 4,
  },
})
