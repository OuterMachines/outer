import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    padding: 8,
    width: "100%",
    borderRadius: 10,
    border: 0,
    appearance: "none",
    backgroundColor: { default: "transparent", ":hover": t.borderBase },
    textAlign: "start",
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    cursor: "pointer",
    boxSizing: "border-box",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
  },
  compact: { minHeight: 34 },
  copy: {
    display: "flex",
    flexDirection: "column",
    gap: 3,
    minWidth: 0,
    flex: 1,
  },
  metadata: { width: 52, textAlign: "right", flexShrink: 0 },
})
