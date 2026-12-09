import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const NARROW = "@media (max-width: 720px)"

export const styles = stylex.create({
  strong: { fontWeight: t.fontUiStrongWeight },
  prose: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  truncateWide: {
    whiteSpace: { default: "nowrap", [NARROW]: "pre-wrap" },
    overflow: { default: "hidden", [NARROW]: "visible" },
    textOverflow: { default: "ellipsis", [NARROW]: "clip" },
    overflowWrap: { default: null, [NARROW]: "anywhere" },
    minWidth: 0,
  },
  body: { fontSize: 14, lineHeight: "22px" },
  label: { fontSize: 13, lineHeight: "18px" },
  caption: { fontSize: 12, lineHeight: "18px" },
  micro: { fontSize: 11, lineHeight: "16px" },
  tiny: { fontSize: 10, lineHeight: "14px" },
  title: {
    fontSize: 18,
    lineHeight: "26px",
    fontWeight: t.fontUiStrongWeight,
    letterSpacing: "-0.02em",
  },
})
