import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  trigger: {
    appearance: "none",
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "100%",
    height: 32,
    minWidth: 0,
    paddingInline: 10,
    border: 0,
    borderRadius: 8,
    outline: "none",
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`,
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
      ":active": `color-mix(in srgb, ${t.foregroundBase} 15%, transparent)`,
      ":focus-visible": `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
    },
    boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${t.foregroundBase} 6%, transparent)`,
    color: {
      default: t.foregroundMuted,
      ":hover": t.foregroundBase,
      ":focus-visible": t.foregroundBase,
    },
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    lineHeight: "18px",
    fontWeight: t.fontUiRegularWeight,
    cursor: "pointer",
    WebkitAppRegion: "no-drag",
  },
  label: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textAlign: "left",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
})
