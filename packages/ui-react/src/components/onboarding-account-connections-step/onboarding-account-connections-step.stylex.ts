import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  accountName: {
    display: "grid",
    gridTemplateRows: "18px 16px 16px",
  },
  accountLine: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  accountList: {
    height: "min(360px, 45dvh)",
    overflowY: "auto",
    overscrollBehaviorY: "contain",
    paddingRight: 4,
    "::-webkit-scrollbar": { width: 4 },
    "::-webkit-scrollbar-track": { backgroundColor: "transparent" },
    "::-webkit-scrollbar-thumb": {
      backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 14%, transparent)`,
      borderRadius: 999,
    },
    "::-webkit-scrollbar-thumb:hover": {
      backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 24%, transparent)`,
    },
  },
  importing: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    opacity: 1,
  },
  dialog: {
    padding: 0,
    minWidth: "min(440px, calc(100vw - 32px))",
    maxWidth: "calc(100vw - 32px)",
    overflow: "hidden",
  },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: 20,
    padding: 24,
    maxHeight: "calc(100dvh - 48px)",
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
  },
  title: { margin: 0, fontSize: 18, fontWeight: 500, lineHeight: 1.4 },
  method: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 16,
    borderRadius: 16,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 4%, transparent)`,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  close: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    flexShrink: 0,
    border: 0,
    borderRadius: 8,
    color: t.foregroundSubtle,
    backgroundColor: {
      default: "transparent",
      ":hover": t.overlayHover,
      ":focus-visible": t.overlayHover,
    },
    outline: "none",
    cursor: "pointer",
  },
})
