import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  message: { paddingBlock: 14, paddingInline: 14 },
  detail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: t.borderBase,
    ":last-child": { borderBottomWidth: 0 },
  },
  buttons: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  mark: { display: "inline-flex", flexShrink: 0 },
  footer: {
    display: "flex",
    gap: 8,
    paddingTop: 8,
  },
})
