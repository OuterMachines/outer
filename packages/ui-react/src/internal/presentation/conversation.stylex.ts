import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  eventButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    appearance: "none",
    backgroundColor: "transparent",
    border: 0,
    padding: 0,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    lineHeight: "18px",
    cursor: "pointer",
    borderRadius: 4,
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
  },
})
