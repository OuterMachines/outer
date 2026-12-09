import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const NARROW = "@media (max-width: 720px)"

export const styles = stylex.create({
  card: {
    display: "flex",
    alignItems: "center",
    gap: 11,
    height: { default: 56, [NARROW]: "auto" },
    minHeight: { default: null, [NARROW]: 56 },
    paddingBlock: { default: null, [NARROW]: 10 },
    boxSizing: "border-box",
    paddingInline: 12,
    borderRadius: 10,
    borderWidth: 0,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
    flexShrink: 0,
  },
  monogram: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 30,
    height: 30,
    flexShrink: 0,
    borderRadius: "50%",
    backgroundColor: `color-mix(in srgb, ${t.accentBase} 32%, transparent)`,
    color: t.foregroundBase,
    fontSize: 10,
    lineHeight: "14px",
    fontWeight: 500,
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    flex: 1,
    minWidth: 0,
  },
})
