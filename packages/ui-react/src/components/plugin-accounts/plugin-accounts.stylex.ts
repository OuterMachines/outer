import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  methods: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: 5,
    border: `1px solid ${t.borderBase}`,
    borderRadius: 10,
    backgroundColor: t.workspaceCanvasContent,
  },
  method: {
    width: "100%",
    display: "flex",
    flexDirection: "column",
    gap: 3,
    padding: "10px 12px",
    textAlign: "left",
    border: "none",
    borderRadius: 6,
    backgroundColor: { default: "transparent", ":hover": t.surfaceHover },
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    cursor: "default",
    outline: { default: "none", ":focus-visible": `2px solid ${t.focusRing}` },
    outlineOffset: -2,
  },
  selected: {
    backgroundColor: {
      default: t.navigationSelected,
      ":hover": t.navigationSelected,
    },
  },
  methodLabel: { fontSize: 12, lineHeight: "17px", fontWeight: 500 },
  methodText: {
    fontSize: 11,
    lineHeight: "16px",
    color: t.foregroundSubtle,
    overflowWrap: "anywhere",
  },
  commandCard: { flexShrink: 0 },
  command: {
    display: "flex",
    flexDirection: "column",
    alignSelf: "stretch",
    minWidth: 0,
  },
  inlineCode: {
    fontFamily: t.fontCodeFamily,
    fontWeight: t.fontCodeRegularWeight,
    fontSize: "0.92em",
    color: t.foregroundBase,
  },
  controls: { display: "inline-flex", alignItems: "center", gap: 8 },
})
