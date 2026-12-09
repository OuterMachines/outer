import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  strip: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minWidth: 0,
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
    flexGrow: 1,
    flexBasis: 220,
  },
  question: {
    fontSize: 13,
    lineHeight: "18px",
    color: t.foregroundBase,
    overflowWrap: "anywhere",
  },
  detail: {
    fontSize: 12,
    lineHeight: "16px",
    color: t.foregroundMuted,
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  delete: {
    height: 28,
    paddingInline: 14,
    border: 0,
    borderRadius: 999,
    backgroundColor: t.criticalSolid,
    color: "#ffffff",
    fontFamily: "inherit",
    fontSize: 13,
    lineHeight: "18px",
    whiteSpace: "nowrap",
    cursor: { default: "pointer", ":disabled": "default" },
    opacity: { default: 1, ":hover:not(:disabled)": 0.88, ":disabled": 0.5 },
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: 2,
  },
})
