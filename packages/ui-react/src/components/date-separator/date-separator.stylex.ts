import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  date: {
    textAlign: "center",
    color: t.foregroundSubtle,
    fontSize: 11,
    lineHeight: "18px",
    paddingBlock: 2,
  },
})
