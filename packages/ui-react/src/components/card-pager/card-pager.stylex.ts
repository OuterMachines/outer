import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  pager: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    gap: 2,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontWeight: t.fontUiRegularWeight,
  },
  position: {
    minWidth: 40,
    fontSize: 12,
    lineHeight: "16px",
    textAlign: "center",
    fontVariantNumeric: "tabular-nums",
  },
  heading: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingInlineEnd: 4,
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
  },
})

export const pages = stylex.create({
  shown: { display: "contents" },
})
