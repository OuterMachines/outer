import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  frame: { cursor: "not-allowed" },
  inert: { opacity: 0.55 },
  notice: {
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    lineHeight: 1.4,
    margin: 0,
  },
  help: { color: "inherit", textDecorationLine: "underline" },
})
