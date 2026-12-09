import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  opaque: {
    backgroundColor:
      "var(--outer-workspace-canvas-frame-opaque, light-dark(rgb(250 250 250), rgb(13 13 13)))",
  },
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100dvh",
    minWidth: 0,
    overflow: "hidden",
    backgroundColor: t.surfaceCanvas,
    color:
      "var(--outer-foreground-base, light-dark(rgb(23 23 23), rgb(250 250 250)))",
    fontFamily:
      'var(--outer-font-ui-family, "Geist Variable", system-ui, sans-serif)',
  },
})
