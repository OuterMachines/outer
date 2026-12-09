import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  main: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  paneHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 40,
    flexShrink: 0,
    padding: 8,
    paddingInline: 16,
  },
  paneBody: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    overflowX: "hidden",
    padding: 16,
    paddingTop: 8,
    scrollbarWidth: "thin",
    overscrollBehavior: "contain",
  },
  paneFooter: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: 16,
    flexShrink: 0,
  },
})
