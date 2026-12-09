import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  dock: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    minHeight: 48,
    padding: 10,
    paddingInline: 12,
    backgroundColor: t.borderBase,
    border: "0.5px solid",
    borderColor: t.borderStrong,
    borderRadius: 14,
    boxSizing: "border-box",
  },
})
