import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  scope: {
    flex: 1,
    minWidth: 0,
    height: 32,
    paddingInline: 10,
    justifyContent: "flex-start",
    gap: 6,
    borderRadius: 999,
    color: t.foregroundBase,
    fontSize: 13,
    lineHeight: "18px",
    opacity: 1,
  },
})
