import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

const NARROW = "@media (max-width: 720px)"

export const styles = stylex.create({
  dialog: {
    padding: 0,
    maxWidth: "calc(100vw - 32px)",
    overflow: "hidden",
  },
  layout: {
    "--outer-workspace-sidebar-background": "transparent",
    "--outer-navigation-rail-top-inset": "initial",
    "--outer-sidebar-inline-inset": "24px",
    "--outer-navigation-row-inline-inset": "12px",
    display: "flex",
    height: "min(720px, calc(100dvh - 64px))",
    minHeight: 0,
  },
  sidebar: {
    display: { default: "contents", [NARROW]: "flex" },
    flex: { default: null, [NARROW]: 1 },
    minWidth: 0,
    "--outer-stacked-page-sidebar-width": { default: null, [NARROW]: "100%" },
  },
  narrowHidden: { display: { default: null, [NARROW]: "none" } },
  content: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  contentBody: { position: "relative", flex: 1, minHeight: 0 },
  back: {
    display: { default: "none", [NARROW]: "inline-flex" },
    alignSelf: "flex-start",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    height: 36,
    marginTop: 12,
    marginInline: 10,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: 999,
    backgroundColor: {
      default: "transparent",
      ":hover": t.borderBase,
      ":active": t.borderStrong,
    },
    color: t.foregroundBase,
    fontFamily: t.fontUiFamily,
    fontSize: 14,
    lineHeight: "20px",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": "2px solid" },
    outlineColor: { default: "transparent", ":focus-visible": t.focusRing },
    WebkitTapHighlightColor: "transparent",
  },
  close: { position: "absolute", top: 14, right: 14, zIndex: 5 },
})
