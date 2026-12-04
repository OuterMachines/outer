import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  base: {
    appearance: "none",
    display: "inline-flex",
    alignItems: "center",
    height: 24,
    paddingInline: 8,
    border: "1px solid transparent",
    borderRadius: 6,
    backgroundColor: { default: "transparent", ":hover": t.overlayHover },
    color: t.foregroundSubtle,
    fontFamily: t.fontUiFamily,
    fontSize: 11,
    lineHeight: "15px",
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${t.focusRing}` },
    outlineOffset: 2,
  },
  selected: {
    borderColor: t.borderBase,
    backgroundColor: t.borderBase,
    color: t.foregroundBase,
  },
})
