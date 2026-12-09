import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  invalidInput: {
    borderColor: {
      default: `color-mix(in srgb, ${t.criticalForeground} 55%, transparent)`,
      ":focus": `color-mix(in srgb, ${t.criticalForeground} 70%, transparent)`,
    },
  },
  invalidHint: {
    color: t.criticalForeground,
  },
})
