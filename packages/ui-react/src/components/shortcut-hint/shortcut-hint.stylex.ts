import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  key: {
    boxSizing: "border-box",
    display: "inline-flex",
    minWidth: 18,
    height: 16,
    paddingInline: 4,
    alignItems: "center",
    justifyContent: "center",
    fontFamily: t.fontUiFamily,
    fontSize: 10,
    lineHeight: "14px",
    letterSpacing: "0.04em",
    borderRadius: 4,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`,
    color: t.foregroundMuted,
    whiteSpace: "nowrap",
  },
})
