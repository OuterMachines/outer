import * as stylex from "@stylexjs/stylex"

import { themeVars } from "#theme-vars.stylex"

export const themePreviewStyles = stylex.create({
  root: {
    backgroundColor: themeVars.surfaceCanvas,
    color: themeVars.foregroundBase,
    fontFamily: themeVars.fontUiFamily,
  },
})
