import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  quote: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    marginBlock: 0,
    marginInline: 0,
    minWidth: 0,
    color: {
      default: `color-mix(in srgb, ${t.foregroundMuted} 65%, transparent)`,
      ":hover": t.foregroundMuted,
      ":focus-visible": t.foregroundMuted,
    },
    width: "100%",
    padding: 0,
    border: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${t.focusRing}` },
    outlineOffset: 4,
    borderRadius: 4,
    transitionProperty: "color",
    transitionDuration: "120ms",
  },
  pending: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    paddingInline: 8,
    paddingBlock: 2,
  },
  arrow: {
    display: "flex",
    flexShrink: 0,
    transform: "rotate(180deg)",
  },
  attachedQuote: {
    color: {
      default: t.foregroundSubtle,
      ":hover": t.foregroundMuted,
      ":focus-visible": t.foregroundMuted,
    },
    outlineOffset: 1,
  },
  attachedExcerpt: {
    fontSize: 14,
    lineHeight: "20px",
  },
  excerpt: {
    display: "block",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
    minWidth: 0,
    fontSize: 12,
    lineHeight: "16px",
    color: "inherit",
    fontFamily: t.fontUiFamily,
  },
})
