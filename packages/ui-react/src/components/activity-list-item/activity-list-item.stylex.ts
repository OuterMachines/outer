import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  listRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 64,
    padding: 8,
    borderRadius: 10,
    boxSizing: "border-box",
    backgroundColor: {
      default: "transparent",
      ":hover": t.borderBase,
      ":focus-within": t.borderBase,
    },
  },
  listButton: {
    display: "flex",
    flex: 1,
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    appearance: "none",
    border: 0,
    backgroundColor: "transparent",
    color: "inherit",
    padding: 0,
    textAlign: "start",
    cursor: "pointer",
    borderRadius: 8,
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
  },
  listCopy: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
    flex: 1,
  },
  trailing: { width: 42, textAlign: "right", flexShrink: 0 },
})
