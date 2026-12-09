import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  bindings: {
    display: "inline-flex",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 10,
    minWidth: 0,
  },
  binding: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
  },
  unassigned: {
    paddingInline: 2,
    whiteSpace: "nowrap",
  },
  recorder: {
    width: 156,
    height: 24,
    boxSizing: "border-box",
    paddingInline: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 14%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    boxShadow: `0 0 0 3px color-mix(in srgb, ${t.foregroundBase} 6%, transparent)`,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    textAlign: "center",
    caretColor: "transparent",
    cursor: "default",
    outline: "none",
  },
  rejected: {
    borderColor: t.borderStrong,
    color: t.foregroundMuted,
  },
})
