import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    maxWidth: "100%",
    verticalAlign: "baseline",
    marginBlock: -2,
    paddingBlock: 1,
    paddingInlineStart: 6,
    paddingInlineEnd: 1,
    borderRadius: 7,
    backgroundColor: t.borderBase,
  },
  code: {
    fontFamily: t.fontCodeFamily,
    fontWeight: t.fontCodeRegularWeight,
    fontSize: "0.92em",
    color: t.foregroundBase,
    userSelect: "all",
    overflowWrap: "anywhere",
  },
  copy: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 20,
    height: 20,
    flexShrink: 0,
    padding: 0,
    border: 0,
    borderRadius: 5,
    color: { default: t.foregroundMuted, ":hover": t.foregroundBase },
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: 1,
  },
})
