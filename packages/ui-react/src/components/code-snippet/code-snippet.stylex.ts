import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  code: {
    margin: 0,
    backgroundColor: t.borderBase,
    borderRadius: 8,
    padding: 10,
    fontFamily: t.fontCodeFamily,
    fontWeight: t.fontCodeRegularWeight,
    fontSize: 11,
    lineHeight: "18px",
    color: t.foregroundMuted,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  bounded: {
    maxWidth: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    maxHeight: 240,
    overflow: "auto",
    whiteSpace: "pre",
    overflowWrap: "normal",
  },
  text: {
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: "inherit",
    lineHeight: "inherit",
  },
})
