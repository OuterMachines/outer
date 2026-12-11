import { themeVars as t } from "#theme-vars.stylex"
import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  found: {
    "::highlight(outer-found)": {
      backgroundColor: `color-mix(in srgb, ${t.attentionSolid} 42%, transparent)`,
    },
    "::highlight(outer-found-current)": {
      backgroundColor: t.attentionSolid,
      color: t.attentionForeground,
    },
  },
  bar: {
    position: "fixed",
    zIndex: 40,
    display: "flex",
    alignItems: "center",
    gap: 2,
    boxSizing: "border-box",
    height: 40,
    paddingInlineStart: 14,
    paddingInlineEnd: 6,
    borderRadius: 999,
    backdropFilter: "blur(18px)",
    color: t.foregroundSubtle,
  },
  input: {
    appearance: "none",
    flex: 1,
    minWidth: 0,
    marginInlineStart: 8,
    border: 0,
    outline: 0,
    backgroundColor: "transparent",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    lineHeight: "18px",
    "::placeholder": { color: t.foregroundMuted },
    "::-webkit-search-cancel-button": { display: "none" },
  },
  count: {
    flexShrink: 0,
    paddingInline: 6,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    lineHeight: "16px",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
})
