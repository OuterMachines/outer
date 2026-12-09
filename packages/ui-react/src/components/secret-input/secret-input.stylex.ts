import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  frame: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
  },
  input: {
    paddingInlineEnd: 28,
  },
  toggle: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    padding: 0,
    border: 0,
    borderRadius: 6,
    backgroundColor: "transparent",
    color: { default: t.foregroundSubtle, ":hover": t.foregroundBase },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: -2,
  },
})
