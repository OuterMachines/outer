import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  swipeRow: {
    display: "flex",
    overflow: "hidden",
    minWidth: 0,
    borderRadius: 12,
  },
  swipeContent: { minWidth: 0, flex: 1 },
  swipeActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingInline: 8,
    backgroundColor: t.borderBase,
  },
})
