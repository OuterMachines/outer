import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  handle: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: -6,
    zIndex: 3,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 12,
    cursor: "col-resize",
    touchAction: "none",
    userSelect: "none",
    outline: "none",
    WebkitAppRegion: "no-drag",
  },
  grip: {
    width: 4,
    height: 56,
    borderRadius: 2,
    backgroundColor: t.foregroundMuted,
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: "120ms",
    pointerEvents: "none",
  },
  gripShown: {
    opacity: 1,
  },
})
