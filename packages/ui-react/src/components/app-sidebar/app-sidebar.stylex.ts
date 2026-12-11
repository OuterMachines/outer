import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const edgeFade =
  "transparent, rgb(0 0 0 / 18%) 12px, rgb(0 0 0 / 56%) 24px, rgb(0 0 0 / 88%) 36px, black 48px"

export const styles = stylex.create({
  spaces: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "100%",
    flex: 1,
    minHeight: 0,
    gap: 8,
    paddingBlock: 4,
    overflowX: "hidden",
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "none",
    scrollPaddingBlock: "min(48px, 20%)",
  },
  scrollable: {
    maskImage: `linear-gradient(to bottom, ${edgeFade}), linear-gradient(to top, ${edgeFade})`,
    maskComposite: "intersect",
    maskSize: "100% calc(100% + 48px)",
    maskPosition: "0 var(--spaces-top, 100%), 0 var(--spaces-bottom, 0%)",
    maskRepeat: "no-repeat",
    transitionProperty: "mask-position",
    transitionDuration: {
      default: "140ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
  },
  fadeAbove: { "--spaces-top": "0%" },
  fadeBelow: { "--spaces-bottom": "100%" },
  railButton: {
    appearance: "none",
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 40,
    height: 40,
    flexShrink: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: 14,
    backgroundColor: "transparent",
    color: t.foregroundBase,
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: t.focusRing,
    outlineOffset: 2,
    userSelect: "none",
  },
  tile: {
    display: "flex",
    pointerEvents: "none",
    transitionProperty: "transform, filter",
    transitionDuration: {
      default: "140ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    filter: {
      default: "none",
      [stylex.when.ancestor(":hover")]: "brightness(1.1)",
    },
    transform: {
      default: "none",
      [stylex.when.ancestor(":active")]: "scale(0.94)",
    },
  },
  railSignal: {
    position: "absolute",
    display: "flex",
    borderRadius: 999,
    backgroundColor: t.workspaceCanvasContent,
    right: -3,
    bottom: -2,
    padding: 2,
    pointerEvents: "none",
  },
  railShortcut: {
    position: "absolute",
    bottom: -3,
    right: -5,
    display: "flex",
    backgroundColor: t.workspaceCanvasContent,
    borderRadius: 4,
    pointerEvents: "none",
  },
  tooltip: { display: "inline-flex", alignItems: "center", gap: 8 },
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
})
