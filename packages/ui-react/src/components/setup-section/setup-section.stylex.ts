import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    width: "100%",
  },
  spaced: { paddingTop: 24 },
  header: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    paddingLeft: 2,
  },
  centered: { alignItems: "center" },
  label: {
    margin: 0,
    color: t.foregroundMuted,
    fontSize: 13,
    fontWeight: 500,
    lineHeight: "16px",
  },
  hint: {
    color: t.foregroundSubtle,
    fontSize: 12,
    lineHeight: "14px",
  },
  anchored: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    flexGrow: 1,
    paddingTop: 24,
  },
  note: {
    boxSizing: "border-box",
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    paddingBlock: 14,
    paddingInline: 16,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: t.borderBase,
    borderRadius: 10,
    backgroundColor: t.surfaceRaised,
    color: t.foregroundMuted,
  },
  noteText: {
    margin: 0,
    flexGrow: 1,
    flexBasis: 0,
    fontSize: 13,
    lineHeight: "19px",
  },
  progress: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingTop: 16,
  },
  track: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
    backgroundColor: t.borderStrong,
  },
  fill: (fraction: number) => ({
    height: "100%",
    width: `${Math.max(0, Math.min(1, fraction)) * 100}%`,
    borderRadius: 2,
    backgroundColor: t.accentBase,
  }),
  caption: {
    margin: 0,
    color: t.foregroundSubtle,
    fontSize: 13,
    lineHeight: "19px",
  },
})
