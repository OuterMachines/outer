import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  profile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 14,
    width: "100%",
    maxWidth: 320,
    marginInline: "auto",
    paddingTop: 12,
    paddingBottom: 24,
    textAlign: "center",
  },
  profileColors: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 12,
    width: "100%",
    marginTop: 10,
    paddingTop: 24,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: t.borderBase,
  },
  body: {
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  alternate: { display: "flex", justifyContent: "flex-end", flexShrink: 0 },
  status: {
    color: t.foregroundSubtle,
    fontSize: 13,
    lineHeight: "18px",
    textAlign: "center",
  },
  error: { color: t.criticalSolid },
})
