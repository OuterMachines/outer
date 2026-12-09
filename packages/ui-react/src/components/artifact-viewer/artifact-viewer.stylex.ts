import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  dialog: {
    padding: 0,
    overflow: "hidden",
    maxWidth: "calc(100vw - 24px)",
  },
  root: {
    display: "flex",
    flexDirection: "column",
    height: "calc(100dvh - 64px)",
    minHeight: 0,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    padding: "14px 16px 10px 20px",
    flexShrink: 0,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: t.borderBase,
  },
  title: {
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    fontWeight: t.fontUiStrongWeight,
    margin: 0,
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: { display: "flex", alignItems: "center", gap: 6 },
  body: {
    flex: 1,
    minHeight: 0,
    display: "flex",
  },
  frame: {
    flex: 1,
    width: "100%",
    height: "100%",
    border: 0,
    display: "block",
  },
  status: {
    margin: "auto",
    padding: 24,
    fontFamily: t.fontUiFamily,
    fontSize: 13,
    color: t.foregroundSubtle,
    textAlign: "center",
  },
})
