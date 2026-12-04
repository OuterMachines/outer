import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    margin: 0,
    padding: 0,
    listStyle: "none",
    alignSelf: "stretch",
  },
  step: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  stepMark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 12,
    height: 18,
  },
  secret: {
    fontFamily: t.fontCodeFamily,
  },
})
