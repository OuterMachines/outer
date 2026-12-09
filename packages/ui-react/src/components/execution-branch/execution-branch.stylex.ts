import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  branch: {
    marginLeft: 16,
    paddingLeft: 16,
    borderLeft: "0.5px solid",
    borderLeftColor: t.borderBase,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
})
