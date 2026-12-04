import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  inspector: {
    display: "flex",
    flexDirection: "column",
    width: 320,
    minWidth: 0,
    minHeight: 0,
    borderLeft: "0.5px solid",
    borderLeftColor: t.borderBase,
    flexShrink: 0,
  },
  detailInspector: { width: 480 },
  compact: { width: "100%", borderLeft: 0 },
})
