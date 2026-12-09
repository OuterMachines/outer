import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

// The thumbnails show each appearance in its own colours regardless of the
// current theme, so they use the bundled light and dark tones directly.
const LIGHT_RAISED = "#ffffff"
const LIGHT_CHROME = "#fafafa"
const LIGHT_BORDER = "rgb(0 0 0 / 13%)"
const DARK_RAISED = "#0d0d0d"
const DARK_CHROME = "#020202"
const DARK_BORDER = "rgb(255 255 255 / 7%)"

export const styles = stylex.create({
  group: {
    display: "flex",
    gap: 8,
    width: "100%",
    boxSizing: "border-box",
    paddingBlock: 12,
    paddingInline: 14,
  },
  card: {
    appearance: "none",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
    gap: 7,
    height: 86,
    boxSizing: "border-box",
    padding: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: t.borderBase, ":hover": t.borderStrong },
    backgroundColor: {
      default: `color-mix(in srgb, ${t.foregroundBase} 4%, transparent)`,
      ":hover": `color-mix(in srgb, ${t.foregroundBase} 7%, transparent)`,
    },
    boxShadow: `inset 0 1px 0 color-mix(in srgb, ${t.foregroundBase} 3%, transparent)`,
    color: t.foregroundMuted,
    fontFamily: t.fontUiFamily,
    fontSize: 12,
    lineHeight: "16px",
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    outlineOffset: 2,
    transitionProperty: "background-color, border-color",
    transitionDuration: "120ms",
  },
  selected: {
    backgroundColor: { default: t.accentSurface, ":hover": t.accentSurface },
    borderColor: { default: t.accentBase, ":hover": t.accentBase },
    color: t.foregroundBase,
    fontWeight: 500,
  },
  thumbnail: {
    display: "flex",
    height: 48,
    boxSizing: "border-box",
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: t.borderStrong,
    overflow: "clip",
  },
  half: {
    display: "flex",
    alignItems: "flex-end",
    width: "50%",
    height: "100%",
    boxSizing: "border-box",
    padding: 5,
  },
  whole: {
    display: "flex",
    alignItems: "flex-end",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    padding: 5,
  },
  lightSurface: { backgroundColor: LIGHT_RAISED },
  darkSurface: { backgroundColor: DARK_RAISED },
  window: {
    height: 22,
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
  },
  lightWindow: { backgroundColor: LIGHT_CHROME, borderColor: LIGHT_BORDER },
  darkWindow: { backgroundColor: DARK_CHROME, borderColor: DARK_BORDER },
  systemLightWindow: {
    width: "62%",
    marginLeft: "auto",
    borderTopLeftRadius: 4,
  },
  systemDarkWindow: { width: "62%", borderTopRightRadius: 4 },
  wholeWindow: {
    width: "76%",
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
  },
})
