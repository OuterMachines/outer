import * as stylex from "@stylexjs/stylex"
import { themeVars as t } from "#theme-vars.stylex"

export const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minWidth: 0,
  },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minHeight: 0 },
  growBody: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    minHeight: 0,
  },
  identitySection: {
    gap: 14,
    paddingTop: 20,
    paddingBottom: 24,
    marginInline: 4,
    borderTopWidth: { default: 1, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: t.borderBase,
  },
  identityLabel: {
    flexDirection: "column",
    alignItems: "stretch",
    height: "auto",
    paddingInline: 0,
    paddingBottom: 0,
    gap: 4,
  },
  label: {
    display: "flex",
    alignItems: "flex-end",
    height: 28,
    boxSizing: "border-box",
    paddingInline: 8,
    paddingBottom: 5,
  },
  action: { marginInlineStart: "auto", flexShrink: 0 },
  group: {
    display: "flex",
    flexDirection: "column",
    overflow: "clip",
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: t.borderBase,
    backgroundColor: `color-mix(in srgb, ${t.borderBase} 50%, transparent)`,
  },
  // The settings page's metrics: a low label over a wider, rounder card.
  pageSection: { gap: 7 },
  pageLabel: {
    alignItems: "center",
    height: "auto",
    minHeight: 18,
    paddingInline: 10,
    paddingBottom: 0,
  },
  note: { paddingInline: 8 },
  pageNote: { paddingInline: 10 },
  pageGroup: {
    borderRadius: 10,
    borderWidth: 0,
    backgroundColor: `color-mix(in srgb, ${t.foregroundBase} 5%, transparent)`,
  },
})
