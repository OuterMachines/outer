import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  row: {
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 14,
    minHeight: 68,
    paddingBlock: 12,
    paddingLeft: 18,
    paddingRight: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: t.borderBase,
  },
  text: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: 160,
    gap: 3,
    minWidth: 0,
  },
  title: {
    color: t.foregroundBase,
    fontSize: 14,
    fontWeight: 500,
    lineHeight: "18px",
  },
  description: {
    color: t.foregroundSubtle,
    fontSize: 13,
    lineHeight: "16px",
  },
  picker: {
    flexShrink: 0,
    width: 264,
    maxWidth: "100%",
  },
  trigger: {
    height: 36,
    minHeight: 36,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: t.borderStrong,
    backgroundColor: {
      default: t.surfaceCanvas,
      ":hover": t.surfaceHover,
    },
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    lineHeight: "16px",
  },
})
