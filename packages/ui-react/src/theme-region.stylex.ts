import * as stylex from "@stylexjs/stylex"

import { themeVars } from "#theme-vars.stylex"

export const themeRegionStyles = stylex.create({
  root: {
    color: themeVars.foregroundBase,
    fontFamily: themeVars.fontUiFamily,
  },
  canvas: {
    backgroundColor: themeVars.surfaceCanvas,
  },
  chrome: {
    backgroundColor: themeVars.surfaceChrome,
  },
  raised: {
    backgroundColor: {
      default: themeVars.surfaceRaisedFallback,
      "@supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))":
        themeVars.surfaceRaised,
    },
    backdropFilter: themeVars.surfaceRaisedBackdropFilter,
    WebkitBackdropFilter: themeVars.surfaceRaisedBackdropFilter,
  },
  sunken: {
    backgroundColor: {
      default: themeVars.surfaceSunkenFallback,
      "@supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))":
        themeVars.surfaceSunken,
    },
    backdropFilter: themeVars.surfaceSunkenBackdropFilter,
    WebkitBackdropFilter: themeVars.surfaceSunkenBackdropFilter,
  },
})
