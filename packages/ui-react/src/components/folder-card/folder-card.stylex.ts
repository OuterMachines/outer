import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  confirming: {
    backgroundColor: {
      default: t.criticalSurface,
      ":hover": t.criticalSurface,
    },
  },
})
