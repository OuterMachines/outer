import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const activityBlink = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.2 },
})

export const styles = stylex.create({
  navRow: {
    display: "flex",
    alignItems: "center",
    position: "relative",
    gap: 8,
    borderRadius: 999,
    minHeight: 32,
    paddingInline: "var(--outer-navigation-row-inline-inset, 8px)",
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
    borderWidth: 1,
    borderStyle: "solid",
    boxSizing: "border-box",
    flexShrink: 0,
    minWidth: 0,
    outline: {
      default: "none",
      ":has(> button:focus-visible)": "2px solid",
    },
    outlineColor: {
      default: "transparent",
      ":has(> button:focus-visible)": t.focusRing,
    },
    outlineOffset: -2,
  },
  previewRow: { minHeight: 50 },
  touchRow: { minHeight: 56 },
  largeRow: { minHeight: 60, paddingInline: 10 },
  hoverText: {
    color: {
      default: t.foregroundMuted,
      [stylex.when.ancestor(":hover")]: t.foregroundBase,
      [stylex.when.ancestor(":has(:focus-visible)")]: t.foregroundBase,
    },
    transitionProperty: "color",
    transitionDuration: "120ms",
  },
  largeButton: { gap: 10 },
  avatar: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
  },
  activityIndicator: {
    position: "absolute",
    right: -1,
    bottom: -1,
    display: "flex",
  },
  activityDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    color: t.accentBase,
    backgroundColor: "currentColor",
  },
  activityBlinking: {
    color: "#8e8e93",
    animationName: {
      default: activityBlink,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  activityColor: (color: string) => ({ color }),
  roundAvatar: {
    overflow: "hidden",
    borderRadius: "50%",
  },
  // The whole row is the button: the trailing slot (shortcut hint, signal,
  // timestamp) rides inside it so the entire pill is the target. Only a close
  // control, which must not nest in a button, sits beside it.
  navButton: {
    appearance: "none",
    display: "flex",
    alignItems: "center",
    gap: 8,
    flex: 1,
    alignSelf: "stretch",
    minWidth: 0,
    color: "inherit",
    backgroundColor: "transparent",
    border: 0,
    padding: 0,
    textAlign: "start",
    cursor: "pointer",
    outline: "none",
    minHeight: 30,
  },
  navText: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    lineHeight: "20px",
    fontWeight: t.fontUiRegularWeight,
  },
  title: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  trailing: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    minWidth: 20,
    flexShrink: 0,
  },
  trailingReserved: { minWidth: 0 },
  trailingAction: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
  },
  timestamp: { width: 56, textAlign: "right" },
})
