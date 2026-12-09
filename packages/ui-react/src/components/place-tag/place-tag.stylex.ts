import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  tag: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    maxWidth: 180,
    minWidth: 0,
    height: 24,
    boxSizing: "border-box",
    paddingInlineStart: 3,
    paddingInlineEnd: 9,
    borderRadius: 999,
    whiteSpace: "nowrap",
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    width: 18,
    height: 18,
    borderRadius: 5,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`,
    color: t.foregroundMuted,
  },
})
