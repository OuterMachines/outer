import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  notice: {
    position: "fixed",
    insetInlineEnd: 16,
    top: 60,
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    gap: 10,
    boxSizing: "border-box",
    maxWidth: "calc(100vw - 32px)",
    paddingBlock: 8,
    paddingInlineStart: 12,
    paddingInlineEnd: 8,
    borderRadius: 12,
    border: "1px solid",
    borderColor: t.borderStrong,
    backgroundColor: t.popoverBackground,
    backdropFilter: "blur(4px) saturate(120%)",
    WebkitBackdropFilter: "blur(4px) saturate(120%)",
    boxShadow:
      "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 6px 18px rgba(0, 0, 0, 0.24)",
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    lineHeight: "18px",
    WebkitAppRegion: "no-drag",
  },
  spinner: {
    display: "inline-flex",
    flexShrink: 0,
  },
  text: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  title: {
    fontWeight: t.fontUiStrongWeight,
  },
  detail: {
    color: t.foregroundMuted,
  },
})
