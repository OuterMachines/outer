import * as stylex from "@stylexjs/stylex"

import { themeVars } from "#theme-vars.stylex"

export const themeSelectionControlStyles = stylex.create({
  fieldset: {
    borderWidth: 0,
    margin: 0,
    minWidth: 0,
    padding: 0,
  },
  legend: {
    padding: 0,
  },
  card: {
    position: "relative",
  },
  cardInteractive: {
    backgroundColor: { default: null, ":hover": themeVars.surfaceHover },
    outlineColor: { default: null, ":focus-within": themeVars.focusRing },
    outlineOffset: { default: null, ":focus-within": 2 },
    outlineStyle: { default: null, ":focus-within": "solid" },
    outlineWidth: { default: null, ":focus-within": 2 },
  },
  cardSelected: {
    backgroundColor: themeVars.selectionSurface,
    borderColor: themeVars.selectionBorder,
  },
  cardDisabled: {
    cursor: "not-allowed",
    opacity: 0.6,
  },
  label: {
    cursor: "inherit",
    display: "block",
    height: "100%",
  },
  radio: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    clipPath: "inset(50%)",
    height: 1,
    margin: -1,
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: 1,
  },
  disabledMessage: {
    marginTop: 8,
  },
})
