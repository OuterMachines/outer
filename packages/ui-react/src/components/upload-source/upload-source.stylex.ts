import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  zone: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
    flexGrow: 1,
    paddingBlock: 2,
    borderRadius: 10,
    outline: "2px dashed transparent",
    outlineOffset: 4,
    transitionProperty: "outline-color",
    transitionDuration: "140ms",
    "@media (prefers-reduced-motion: reduce)": { transitionDuration: "0ms" },
  },
  dragging: { outlineColor: t.accentBase },
  summary: {
    color: t.foregroundBase,
    fontSize: 13,
    lineHeight: "18px",
    overflowWrap: "anywhere",
  },
  detail: {
    color: t.foregroundMuted,
    fontSize: 12,
    lineHeight: "16px",
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  action: {
    flexShrink: 0,
    height: 28,
    paddingInline: 12,
    border: 0,
    borderRadius: 999,
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 7%, transparent)`,
      ":hover:not(:disabled)": `color-mix(in srgb, ${t.foregroundBase} 11%, transparent)`,
      ":active:not(:disabled)": `color-mix(in srgb, ${t.foregroundBase} 14%, transparent)`,
    },
    color: {
      default: t.foregroundMuted,
      ":hover:not(:disabled)": t.foregroundBase,
    },
    fontFamily: "inherit",
    fontSize: 13,
    lineHeight: "18px",
    whiteSpace: "nowrap",
    cursor: { default: "pointer", ":disabled": "default" },
    opacity: { default: 1, ":disabled": 0.5 },
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: 2,
  },
})
