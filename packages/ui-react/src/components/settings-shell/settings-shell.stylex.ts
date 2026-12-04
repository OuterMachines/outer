import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  root: {
    position: "relative",
    width: "100%",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    outline: "none",
  },
  close: {
    position: "absolute",
    top: 16,
    right: 16,
    zIndex: 5,
    WebkitAppRegion: "no-drag",
  },
})
