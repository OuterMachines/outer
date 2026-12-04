import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  separator: {
    border: 0,
    height: 1,
    backgroundColor: t.borderBase,
    width: "100%",
    margin: 0,
  },
})
