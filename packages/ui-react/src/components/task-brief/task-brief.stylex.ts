import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  message: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  spacing: (gap: number) => ({ marginTop: gap }),
  brief: {
    appearance: "none",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 4,
    width: "100%",
    boxSizing: "border-box",
    paddingInline: 14,
    paddingBlock: 8,
    borderWidth: 0,
    borderRadius: 12,
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
    },
    color: t.foregroundSubtle,
    fontFamily: t.fontUiFamily,
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    outlineOffset: -2,
  },
  label: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    fontSize: 12,
    lineHeight: "16px",
  },
  labelText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chevronOpen: { transform: "rotate(90deg)" },
  chevron: {
    display: "flex",
    flexShrink: 0,
    transitionProperty: "transform",
    transitionDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
  },
  body: {
    fontSize: 12,
    lineHeight: "17px",
    color: t.foregroundMuted,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  clamped: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
  },
})
