import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  list: {
    margin: 0,
    paddingBlock: 12,
    paddingInlineStart: 34,
    paddingInlineEnd: 14,
    display: "flex",
    flexDirection: "column",
    gap: 10,
    listStyleType: "decimal",
    listStylePosition: "outside",
    color: t.foregroundBase,
    fontSize: 13,
    lineHeight: "19px",
  },
  step: { display: "list-item", paddingInlineStart: 2 },
  description: {
    margin: 0,
    paddingBlock: 12,
    paddingInline: 14,
    color: t.foregroundMuted,
    fontSize: 13,
    lineHeight: "19px",
  },
  text: { overflowWrap: "anywhere" },
  action: { display: "block", marginBlockStart: 6 },
  actionLink: { display: "inline-flex", alignItems: "center", gap: 4 },
  link: {
    color: { default: t.accentBase, ":hover": t.accentHover },
    textDecoration: "underline",
    textUnderlineOffset: 2,
    cursor: "pointer",
    backgroundColor: "transparent",
    borderWidth: 0,
    padding: 0,
    font: "inherit",
    overflowWrap: "anywhere",
  },
})
