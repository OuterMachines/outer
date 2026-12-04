import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  loader: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: 20,
    flex: 1,
    width: "100%",
    height: "100%",
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    color: "var(--outer-foreground-base, CanvasText)",
  },
  startupAnchor: {
    justifyContent: "flex-start",
    paddingTop: "max(24px, calc(50dvh - 100px))",
  },
  // Fills the waiting region outright, for hosts that size their children by
  // absolute placement rather than flex.
  cover: {
    position: "absolute",
    inset: 0,
    width: "auto",
    height: "auto",
  },
  label: {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
})
