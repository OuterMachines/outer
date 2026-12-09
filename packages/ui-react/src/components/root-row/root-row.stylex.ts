import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const pulse = stylex.keyframes({
  "0%": { opacity: 0.55 },
  "50%": { opacity: 1 },
  "100%": { opacity: 0.55 },
})

const rowHover = `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`
const rowPressed = `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`
const rowLift = `inset 0 0 0 1px color-mix(in srgb, ${t.foregroundBase} 9%, transparent), inset 0 1px 0 color-mix(in srgb, ${t.foregroundBase} 4%, transparent)`
const rowSelected = `color-mix(in srgb, ${t.foregroundBase} 8%, transparent)`
const solidSheen = "linear-gradient(rgb(255 255 255 / 12%), transparent)"
const solidLift =
  "inset 0 1px 0 rgb(255 255 255 / 16%), 0 1px 1px rgb(0 0 0 / 16%)"
const lineCenter = 19

export const styles = stylex.create({
  row: {
    appearance: "none",
    position: "relative",
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    width: "100%",
    flexShrink: 0,
    boxSizing: "border-box",
    paddingBlock: 9,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: 14,
    backgroundColor: {
      default: "transparent",
      ":hover": rowHover,
      ":active": rowPressed,
    },
    boxShadow: {
      default: "none",
      ":hover": rowLift,
    },
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "140ms",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    outlineOffset: -2,
  },
  rowWithMenu: {
    backgroundColor: {
      default: "transparent",
      [stylex.when.ancestor(":hover")]: rowHover,
      ":active": rowPressed,
    },
    boxShadow: {
      default: "none",
      [stylex.when.ancestor(":hover")]: rowLift,
    },
  },
  rowWithOpenMenu: {
    backgroundColor: rowSelected,
    boxShadow: rowLift,
  },
  menuRow: {
    position: "relative",
    width: "100%",
    flexShrink: 0,
  },
  menuTrigger: {
    position: "absolute",
    top: lineCenter,
    right: 6,
    display: "flex",
    translate: "0 -50%",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":has(:focus-visible)")]: 1,
      "@media (hover: none)": 1,
    },
    transitionProperty: "opacity",
    transitionDuration: "120ms",
  },
  menuTriggerOpen: { opacity: 1 },
  dimmed: {
    opacity: 0.45,
    filter: "grayscale(1)",
  },
  still: {
    backgroundColor: "transparent",
    boxShadow: "none",
    cursor: "default",
  },
  tile: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 30,
    height: 30,
    marginTop: 1,
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${t.foregroundBase} 6%, transparent)`,
    borderRadius: 9,
    color: t.foregroundBase,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 11%, transparent)`,
    boxShadow: "0 1px 1px rgb(0 0 0 / 14%)",
    flexShrink: 0,
    overflow: "hidden",
  },
  tileFill: (fill: string, glyph: string) => ({
    color: glyph,
    borderColor: "rgb(0 0 0 / 12%)",
    backgroundColor: fill,
    backgroundImage: solidSheen,
    boxShadow: solidLift,
  }),
  tileFailed: {
    color: t.accentOnSolid,
    borderColor: "rgb(0 0 0 / 12%)",
    backgroundColor: t.criticalSolid,
    backgroundImage: solidSheen,
    boxShadow: solidLift,
  },
  tileImage: {
    borderWidth: 0,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 7%, transparent)`,
  },
  image: {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    borderRadius: "inherit",
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
  },
  heading: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  headingBesideMenu: {
    paddingInlineEnd: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 26,
      [stylex.when.ancestor(":has(:focus-visible)")]: 26,
      "@media (hover: none)": 26,
    },
  },
  headingBesideTouchMenu: {
    paddingInlineEnd: {
      default: 0,
      "@media (hover: none)": 26,
    },
  },
  headingBesideOpenMenu: { paddingInlineEnd: 26 },
  title: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 13,
    lineHeight: "20px",
    fontWeight: 500,
    color: t.foregroundBase,
  },
  badge: {
    display: "flex",
    flexShrink: 0,
    maxWidth: "50%",
    minWidth: 0,
    fontSize: 11,
    lineHeight: "16px",
    transitionProperty: "opacity",
    transitionDuration: "120ms",
  },
  badgeUnderMenu: {
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover")]: 0,
      [stylex.when.ancestor(":has(:focus-visible)")]: 0,
      "@media (hover: none)": 1,
    },
  },
  badgeUnderOpenMenu: { opacity: 0 },
  meta: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    minWidth: 0,
    paddingInlineEnd: 4,
    fontSize: 12,
    lineHeight: "18px",
    color: t.foregroundSubtle,
  },
  detail: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  elapsed: {
    flexShrink: 0,
    fontVariantNumeric: "tabular-nums",
  },
  loading: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  placeholder: {
    animationName: pulse,
    animationDuration: "1.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: {
      default: "infinite",
      "@media (prefers-reduced-motion: reduce)": "0",
    },
  },
  bar: {
    display: "block",
    height: 12,
    borderRadius: 6,
    backgroundColor: t.borderBase,
  },
  barTitle: { width: "52%", height: 10, marginBlock: 5 },
  barDetail: { width: "78%", height: 10, marginBlock: 4 },
})
