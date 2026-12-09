import * as stylex from "@stylexjs/stylex"

import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  profilePopover: {
    width: 224,
    padding: 6,
    borderRadius: 12,
    transform: "none",
  },
  profileTrigger: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    flexShrink: 0,
    width: 100,
    height: 100,
    minWidth: 100,
    minHeight: 100,
    border: 0,
    padding: 0,
    borderRadius: "50%",
    backgroundColor: "transparent",
    color: t.foregroundBase,
    cursor: "pointer",
    WebkitAppRegion: "no-drag",
    outline: { default: "none", ":focus-visible": `2px solid ${t.focusRing}` },
    outlineOffset: 4,
    ":disabled": { cursor: "default", opacity: 0.5 },
  },
  profileItem: {
    minHeight: 32,
    gap: 10,
    borderRadius: 6,
    fontSize: 13,
  },
  nativeTrigger: {
    width: 24,
    height: 24,
    paddingInline: 0,
    color: t.foregroundBase,
  },
  popover: {
    minWidth: 180,
    maxWidth: 280,
  },
  menu: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  itemLabel: {
    flex: 1,
    minWidth: 0,
    color: t.foregroundBase,
  },
  confirm: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
    width: 256,
    padding: 8,
    boxSizing: "border-box",
    outline: "none",
  },
  confirmText: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  confirmTitle: {
    fontSize: 14,
    lineHeight: "20px",
    fontWeight: t.fontUiStrongWeight,
    color: t.foregroundBase,
  },
  confirmDetail: {
    fontSize: 13,
    lineHeight: "18px",
    color: t.foregroundMuted,
  },
  confirmActions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: 8,
  },
})
