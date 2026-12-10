import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  pinned: {
    appearance: "none",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    alignSelf: "center",
    gap: 8,
    width: "100%",
    boxSizing: "border-box",
    maxWidth: "100%",
    padding: 12,
    marginTop: 4,
    marginBottom: 12,
    borderWidth: 1,
    borderStyle: "solid",
    borderRadius: 14,
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
    },
    borderColor: {
      default: "transparent",
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`,
    },
    transitionProperty: "background-color, border-color",
    transitionDuration: "120ms",
    color: t.foregroundBase,
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: 2,
    flexShrink: 0,
  },
  pinnedSelected: {
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 10%, transparent)`,
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 12%, transparent)`,
    boxShadow: `inset 0 1px 0 color-mix(in srgb, ${t.foregroundBase} 4%, transparent)`,
  },
  shortcut: {
    position: "absolute",
    right: 10,
    top: "50%",
    transform: "translateY(-50%)",
  },
  avatar: { position: "relative", display: "inline-flex" },
  signal: {
    position: "absolute",
    right: 0,
    bottom: 0,
    display: "flex",
    padding: 3,
  },
  row: {
    position: "relative",
    flexShrink: 0,
  },
  rowShifting: {
    transitionProperty: "transform",
    transitionDuration: "160ms",
    transitionTimingFunction: "ease",
    userSelect: "none",
    cursor: "grabbing",
  },
  rowDragging: {
    zIndex: 1,
    transitionProperty: "none",
    opacity: 0.92,
    filter: "drop-shadow(0 8px 18px rgb(0 0 0 / 28%))",
  },
  rowOffset: (offset: number) => ({
    transform: offset === 0 ? "none" : `translateY(${offset}px)`,
  }),
  signalBadge: {
    borderRadius: 999,
    backgroundColor: t.workspaceCanvasContent,
  },
})
